//! Lecture mode: slides photographed from a projector.
//!
//! A phone watching a projector sends a frame every second or so. Most are the slide already
//! seen, shaken, relit or out of focus. This module decides, for each frame, whether it is a
//! slide already kept, a step of one (a bullet appearing, an animation moving on) or a new slide.
//! It keeps the clearest frame of every run of repeats and records when each slide was on screen,
//! so a kept slide can be placed on the lecture timeline. The camera is the app's; this module
//! takes frames as files or as decoded pixels.
//!
//! The slide is first found in the frame and drawn upright at one size (see the screen module). It is
//! then judged alike from the front row and the back. Two looks at it are compared block by block (see
//! the look module), which says how much of the earlier slide is gone and how much was added. A step
//! adds to the slide on screen and keeps what was on it. Anything else is another slide: only the
//! last step of a slide is read and what a wrong step replaced would be lost.
//!
//! A perceptual hash, a fingerprint of the pattern of light and dark, is kept with each frame. It
//! still knows a repeat when the kept picture can no longer be opened.

use super::frame::Frame;
use super::look::{Difference, Look, VIEW};
use super::screen::{self, Screen};
use super::{CaptureError, CaptureKind, title_for};
use crate::import::image::import_image;
use crate::import::ocr::OcrEngine;
use crate::model::Document;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Bumped when a stored slide session's shape changes.
pub const SLIDE_SCHEMA_VERSION: u32 = 2;

/// Slide and frame ids start here on the lecture timeline, so they never collide with the ids of
/// whiteboard captures that share it.
pub const SLIDE_ID_BASE: u32 = 1_000_000;

/// How frames are judged. The defaults are starting points to tune on a real projector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlideConfig {
    /// A kept frame that can no longer be opened has only its hash to go by. Closer than this is a
    /// repeat then and anything else is new.
    pub near_duplicate_below: f32,
    /// How much brighter or darker than its surroundings a part of the slide must be to be a mark,
    /// in grey levels.
    pub mark_above: u8,
    /// The marks of a block are still there when they correlate at least this well.
    pub same_above: f32,
    /// A change of fewer marks than this, in cells, is a repeat. A slide is 160 by 120 cells, which
    /// makes this a short word, since the cells round a letter stand out too. It keeps a mouse
    /// pointer from being a step.
    pub min_change: usize,
    /// When this many of the earlier slide's marks are gone it is a different slide rather than a
    /// step. It is about a word.
    pub gone_above: usize,
    /// A frame whose brightness varies less than this is a lens cap or a blank wall.
    pub min_contrast: f32,
    /// The most steps a slide can have. An animation that never settles would otherwise add a step
    /// for every frame. Beyond it a new step takes the place of the last one.
    pub max_steps: usize,
    /// A new slide or step is kept once this many frames in a row agree on it. Frames caught in
    /// the middle of a transition never agree with the next one and are dropped.
    pub confirm_frames: u32,
    /// A later frame replaces the kept one when it is this many times as sharp.
    pub clearer_by: f32,
}

impl Default for SlideConfig {
    fn default() -> Self {
        SlideConfig {
            near_duplicate_below: 0.05,
            mark_above: 10,
            same_above: 0.5,
            min_change: 60,
            gone_above: 60,
            min_contrast: 4.0,
            max_steps: 30,
            confirm_frames: 2,
            clearer_by: 1.05,
        }
    }
}

impl SlideConfig {
    /// Refuses settings that would make every frame a duplicate or every frame new.
    pub fn validate(&self) -> Result<(), CaptureError> {
        let unit = |name: &str, v: f32| {
            if v > 0.0 && v <= 1.0 {
                Ok(())
            } else {
                Err(CaptureError::Config(format!(
                    "{name} must be above 0 and at most 1, not {v}"
                )))
            }
        };
        unit("near_duplicate_below", self.near_duplicate_below)?;
        unit("same_above", self.same_above)?;
        // two frames with nothing in common still agree on half of their bits by chance
        if self.near_duplicate_below >= 0.5 {
            return Err(CaptureError::Config(
                "near_duplicate_below must be below 0.5".into(),
            ));
        }
        if self.min_change == 0 || self.gone_above == 0 {
            return Err(CaptureError::Config(
                "min_change and gone_above must be at least 1".into(),
            ));
        }
        if !self.min_contrast.is_finite() {
            return Err(CaptureError::Config("min_contrast must be a number".into()));
        }
        if self.max_steps == 0 || self.min_contrast < 0.0 || self.min_contrast > 128.0 {
            return Err(CaptureError::Config(
                "max_steps must be at least 1 and min_contrast 0 to 128".into(),
            ));
        }
        if self.confirm_frames == 0 || self.confirm_frames > 10 {
            return Err(CaptureError::Config(
                "confirm_frames must be 1 to 10".into(),
            ));
        }
        if self.clearer_by.is_nan() || self.clearer_by < 1.0 {
            return Err(CaptureError::Config("clearer_by must be at least 1".into()));
        }
        Ok(())
    }
}

/// A perceptual hash of a frame: 256 bits saying which way brightness falls between neighbouring
/// areas of a 16 by 16 grid. A second set of bits says where that fall is large enough to trust.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SlideHash {
    bits: [u64; 4],
    strong: [u64; 4],
}

/// Packs flags into words, 64 to a word.
fn pack(flags: &[bool]) -> [u64; 4] {
    let mut out = [0u64; 4];
    for (i, &f) in flags.iter().take(256).enumerate() {
        out[i / 64] |= u64::from(f) << (i % 64);
    }
    out
}

impl SlideHash {
    /// A bit is set where an area is brighter than its right-hand neighbour. It is strong where
    /// the difference is large against the spread of the whole grid. A change of exposure scales
    /// every difference, so it leaves the same bits strong.
    pub fn of(frame: &Frame) -> SlideHash {
        let integral = frame.integral();
        let grid = frame.grid_means(&integral, (0, 0, frame.width, frame.height), 17, 16);
        let n = grid.len() as f32;
        let mean = grid.iter().sum::<f32>() / n;
        let std = (grid.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / n).sqrt();
        let limit = 1.5f32.max(0.15 * std);
        let (mut bits, mut strong) = (Vec::with_capacity(256), Vec::with_capacity(256));
        for r in 0..16 {
            for c in 0..16 {
                let (a, b) = (grid[r * 17 + c], grid[r * 17 + c + 1]);
                bits.push(a > b);
                strong.push((a - b).abs() > limit);
            }
        }
        SlideHash {
            bits: pack(&bits),
            strong: pack(&strong),
        }
    }

    /// Of the bits either hash trusts, the share on which they disagree, 0 to 1.
    pub fn distance(&self, other: &SlideHash) -> f32 {
        let (mut differ, mut counted) = (0u32, 0u32);
        for i in 0..4 {
            let mask = self.strong[i] | other.strong[i];
            counted += mask.count_ones();
            differ += ((self.bits[i] ^ other.bits[i]) & mask).count_ones();
        }
        if counted == 0 {
            0.0
        } else {
            differ as f32 / counted as f32
        }
    }
}

/// What one frame is to another.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Match {
    /// The same slide in the same state.
    Duplicate,
    /// The same slide with part of it added or taken away: a bullet, an animation step.
    Build,
    /// A different slide.
    New,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Comparison {
    /// The share of structural hash bits that differ, 0 to 1.
    pub distance: f32,
    /// How the marks differ. None when one of the frames can no longer be opened.
    pub difference: Option<Difference>,
    pub verdict: Match,
}

/// Compares the kept frame (`old`) with a new one. Each is its hash and, when it can still be
/// opened, its look.
pub fn compare(
    old: (&SlideHash, Option<&Look>),
    new: (&SlideHash, Option<&Look>),
    config: &SlideConfig,
) -> Comparison {
    compare_until(old, new, config, usize::MAX)
}

/// Compares them until `enough` marks have changed, which is all it takes to rule out a repeat.
fn compare_until(
    old: (&SlideHash, Option<&Look>),
    new: (&SlideHash, Option<&Look>),
    config: &SlideConfig,
    enough: usize,
) -> Comparison {
    let distance = old.0.distance(new.0);
    let done = |verdict, difference| Comparison {
        distance,
        difference,
        verdict,
    };
    let (Some(a), Some(b)) = (old.1, new.1) else {
        return done(
            if distance <= config.near_duplicate_below {
                Match::Duplicate
            } else {
                Match::New
            },
            None,
        );
    };
    let mark = i32::from(config.mark_above);
    let found = a.compare(b, mark, config.same_above, enough);
    let verdict = if found.changed() < config.min_change {
        Match::Duplicate
    // nothing is built up on a blank slide
    } else if found.gone >= config.gone_above || a.marks(mark) < config.min_change {
        Match::New
    } else {
        Match::Build
    };
    done(verdict, Some(found))
}

/// A look taken again from a file when it is needed. It is never stored. Two sessions therefore
/// count as equal whether or not their looks have been taken again.
#[derive(Debug, Clone, Default)]
struct LookCache {
    look: Option<Look>,
    /// The file could not be read to take the look again. It is not tried a second time.
    failed: bool,
}

impl PartialEq for LookCache {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

/// One kept frame of a slide: the clearest seen of a run of repeats.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlideStep {
    /// Unique across the session.
    pub id: u32,
    /// 1 for the slide as first shown, counting up for each build.
    pub number: u32,
    pub file: PathBuf,
    /// Where the slide is in the file. None when the whole frame was judged.
    #[serde(default)]
    pub screen: Option<Screen>,
    /// Unix seconds.
    pub first_seen_at: i64,
    pub last_seen_at: i64,
    /// How many frames showed this state of the slide.
    pub frames: u32,
    pub sharpness: f32,
    /// The hash of the frame that first showed this state. It stays put when a clearer frame
    /// replaces the file, so a long run of near repeats cannot drift away from the slide.
    pub hash: SlideHash,
    /// What OCR read from the kept frame; empty until [`SlideSession::read`] has run.
    #[serde(default)]
    pub lines: Vec<String>,
    #[serde(default)]
    pub document: Option<Document>,
    /// The look of the frame that first showed this state, taken again from the file when a stored
    /// session is loaded.
    #[serde(skip)]
    look: LookCache,
}

/// A slide of the lecture: its states in order and when the lecturer came back to it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Slide {
    pub id: u32,
    pub title: String,
    pub steps: Vec<SlideStep>,
    /// When the lecturer came back to this slide, in Unix seconds.
    pub revisits: Vec<i64>,
}

impl Slide {
    /// The state the slide ends in, which is the one to read and study from.
    pub fn final_step(&self) -> Option<&SlideStep> {
        self.steps.last()
    }

    /// When the slide was last on screen, counting returns to it.
    pub fn last_seen_at(&self) -> i64 {
        self.steps
            .iter()
            .map(|s| s.last_seen_at)
            .chain(self.revisits.iter().copied())
            .max()
            .unwrap_or(0)
    }
}

/// What happened to a frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum SlideEvent {
    /// A lens cap, a blank wall or a frame with nothing to measure. Nothing was kept.
    Unusable,
    /// The same slide in the same state. `clearer` says the frame replaced the kept one.
    Duplicate {
        slide: u32,
        step: u32,
        clearer: bool,
    },
    /// The lecturer went back to a slide shown earlier.
    Revisit { slide: u32, step: u32 },
    /// A change not yet confirmed by enough frames.
    Pending { frames: u32 },
    /// A slide not seen before.
    NewSlide { slide: u32, step: u32 },
    /// The same slide with part of it changed.
    Build { slide: u32, step: u32 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
enum PendingKind {
    New,
    Build { slide: usize },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Pending {
    kind: PendingKind,
    file: PathBuf,
    #[serde(default)]
    screen: Option<Screen>,
    first_at: i64,
    last_at: i64,
    frames: u32,
    sharpness: f32,
    hash: SlideHash,
    #[serde(skip)]
    look: LookCache,
}

/// A frame loaded and measured.
struct Measured {
    screen: Option<Screen>,
    hash: SlideHash,
    look: Look,
    sharpness: f32,
    contrast: f32,
}

/// Measures the slide at `screen` or the whole frame when no slide was found in it.
fn measure(frame: &Frame, screen: Option<Screen>) -> Measured {
    let view = screen
        .unwrap_or(Screen::WHOLE)
        .upright(frame, VIEW.0, VIEW.1);
    Measured {
        screen,
        hash: SlideHash::of(&view),
        look: Look::of(&view, screen.is_none()),
        sharpness: view.sharpness(),
        contrast: view.contrast(),
    }
}

/// Where a frame belongs among the slides so far.
enum Place {
    /// A repeat of this step of this slide.
    Known(usize, usize),
    /// A further step of this slide.
    Step(usize),
    New,
}

/// The slides of one lecture, found from its frames, with any change waiting for confirmation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlideSession {
    pub schema_version: u32,
    pub slides: Vec<Slide>,
    next_slide: u32,
    next_step: u32,
    current: Option<usize>,
    pending: Option<Pending>,
    /// Where the slide was last found and the size of that frame.
    #[serde(default)]
    screen: Option<(Screen, usize, usize)>,
}

impl Default for SlideSession {
    fn default() -> Self {
        SlideSession {
            schema_version: SLIDE_SCHEMA_VERSION,
            slides: Vec::new(),
            next_slide: 0,
            next_step: 0,
            current: None,
            pending: None,
            screen: None,
        }
    }
}

impl SlideSession {
    /// An empty session.
    pub fn new() -> Self {
        SlideSession::default()
    }

    /// Refuses a stored session that does not hold together, before anything is judged by it.
    pub fn check(&self) -> Result<(), CaptureError> {
        let refuse = |why: &str| Err(CaptureError::Config(format!("the stored slides {why}")));
        if self.schema_version != SLIDE_SCHEMA_VERSION {
            return refuse("are from another version");
        }
        if self.slides.iter().any(|slide| slide.steps.is_empty()) {
            return refuse("have a slide with no picture");
        }
        let steps = || self.slides.iter().flat_map(|slide| &slide.steps);
        let ids: std::collections::HashSet<u32> = steps().map(|step| step.id).collect();
        if ids.len() != steps().count() {
            return refuse("use a number twice");
        }
        let count = self.slides.len();
        let waits_on = match self.pending.as_ref().map(|p| &p.kind) {
            Some(PendingKind::Build { slide }) => Some(*slide),
            _ => None,
        };
        if self.current.into_iter().chain(waits_on).any(|s| s >= count) {
            return refuse("point to a slide that is not there");
        }
        Ok(())
    }

    /// This session without the change still waiting for confirmation. An app that keeps no files of
    /// its own stores this with the look of each step.
    pub fn settled(&self) -> SlideSession {
        SlideSession {
            pending: None,
            ..self.clone()
        }
    }

    /// The look of a step as bytes, for an app that cannot give its picture back as a file.
    pub fn look_of(&self, step: u32) -> Option<Vec<u8>> {
        let mut steps = self.slides.iter().flat_map(|slide| &slide.steps);
        let found = steps.find(|s| s.id == step)?;
        found.look.look.as_ref().map(Look::to_bytes)
    }

    /// Gives a step of a stored session its look back. Says whether it could.
    pub fn give_look(&mut self, step: u32, bytes: &[u8]) -> bool {
        let mut steps = self.slides.iter_mut().flat_map(|slide| &mut slide.steps);
        let (Some(step), Some(look)) = (steps.find(|s| s.id == step), Look::from_bytes(bytes))
        else {
            return false;
        };
        step.look = LookCache {
            look: Some(look),
            failed: false,
        };
        true
    }

    /// Takes the looks a session read back from JSON does not carry again from the files. That
    /// includes the change waiting for confirmation.
    fn take_looks_again(&mut self) {
        let again = |file: &Path, screen: Option<Screen>, cache: &mut LookCache| {
            if cache.look.is_none() && !cache.failed {
                match Frame::load(file) {
                    Ok(frame) => cache.look = Some(measure(&frame, screen).look),
                    Err(_) => cache.failed = true,
                }
            }
        };
        for slide in &mut self.slides {
            for step in &mut slide.steps {
                again(&step.file, step.screen, &mut step.look);
            }
        }
        if let Some(pending) = &mut self.pending {
            again(&pending.file, pending.screen, &mut pending.look);
        }
    }

    /// What a frame is. The slide on screen comes first and a repeat of it settles the matter. A slide
    /// that stays up then costs the same at the end of a long lecture as at the start. After that
    /// come the states of every other slide, for a return to one.
    ///
    /// Only the slide on screen can gain a step and only on top of its last one. A slide with little
    /// but the template on it would otherwise take in every slide after it.
    fn place(&self, frame: &Measured, config: &SlideConfig) -> Place {
        let against = |step: &SlideStep, enough: usize| {
            compare_until(
                (&step.hash, step.look.look.as_ref()),
                (&frame.hash, Some(&frame.look)),
                config,
                enough,
            )
        };
        let on_screen = self.current.into_iter();
        let others = (0..self.slides.len()).filter(|s| Some(*s) != self.current);
        for s in on_screen.chain(others) {
            let mut best: Option<(usize, usize)> = None;
            for (t, step) in self.slides[s].steps.iter().enumerate().rev() {
                let c = against(step, config.min_change);
                let changed = c.difference.map_or(0, |d| d.changed());
                if c.verdict == Match::Duplicate && best.is_none_or(|(_, least)| changed < least) {
                    best = Some((t, changed));
                }
                // the last step is the likeliest and nothing beats an exact repeat
                if best.is_some_and(|(_, least)| least == 0) {
                    break;
                }
            }
            if let Some((t, _)) = best {
                return Place::Known(s, t);
            }
        }
        match self.current {
            Some(s)
                if self.slides[s]
                    .steps
                    .last()
                    .is_some_and(|last| against(last, usize::MAX).verdict == Match::Build) =>
            {
                Place::Step(s)
            }
            _ => Place::New,
        }
    }

    /// Takes in one frame. `taken_at` is Unix seconds.
    pub fn push(
        &mut self,
        path: &Path,
        taken_at: i64,
        config: &SlideConfig,
    ) -> Result<SlideEvent, CaptureError> {
        config.validate()?;
        let image = Frame::load_turned(path)?.0.to_rgba8();
        let (width, height) = (image.width() as usize, image.height() as usize);
        let frame = self.look(width, height, &image)?;
        Ok(self.judge(path, taken_at, frame, config))
    }

    /// Finds the slide in the pixels of a frame and measures it.
    fn look(&mut self, width: usize, height: usize, rgba: &[u8]) -> Result<Measured, CaptureError> {
        let grey = Frame::from_rgba(width, height, rgba)?;
        let light = Frame::light_from_rgba(width, height, rgba);
        let last = self
            .screen
            .filter(|(_, w, h)| (*w, *h) == (width, height))
            .map(|(screen, _, _)| screen);
        let found = screen::find(&light, last.as_ref());
        if let Some(found) = found {
            self.screen = Some((found, width, height));
        }
        Ok(measure(&grey, found))
    }

    /// Takes in one frame already decoded, as RGBA bytes row by row, the way a browser canvas
    /// gives them. A browser has no files, so `name` stands in for the path: it is what the kept
    /// step records as its file. The frame is judged exactly as [`SlideSession::push`] judges a
    /// file holding the same pixels.
    ///
    /// Looks are not saved. A session read back from JSON takes them again from the files its steps
    /// name, as `push` does. A step whose name is not a file has no look and is compared by its hash
    /// alone, which cannot see a build: a later step of that slide is taken as a repeat of it or as a
    /// new slide. A session fed pixels with no files behind them is therefore meant to stay in memory
    /// for the whole lecture. [`SlideSession::read`] opens the file each step names as well and cannot
    /// read such a session.
    pub fn push_rgba(
        &mut self,
        name: &str,
        width: usize,
        height: usize,
        rgba: &[u8],
        taken_at: i64,
        config: &SlideConfig,
    ) -> Result<SlideEvent, CaptureError> {
        config.validate()?;
        let frame = self.look(width, height, rgba)?;
        Ok(self.judge(Path::new(name), taken_at, frame, config))
    }

    /// keeps an explicit capture even when a board is faint or repeats a previous slide
    pub fn photo_rgba(
        &mut self,
        name: &str,
        width: usize,
        height: usize,
        rgba: &[u8],
        taken_at: i64,
        config: &SlideConfig,
    ) -> Result<SlideEvent, CaptureError> {
        config.validate()?;
        let frame = self.look(width, height, rgba)?;
        // a button press confirms this frame alone, never an earlier pending picture
        self.pending = None;
        let once = SlideConfig {
            confirm_frames: 1,
            ..config.clone()
        };
        Ok(self.consider(PendingKind::New, Path::new(name), taken_at, frame, &once))
    }

    /// Judges a measured frame, wherever it came from. Both ways in share it so a file and the
    /// same pixels are always judged alike.
    fn judge(
        &mut self,
        path: &Path,
        taken_at: i64,
        frame: Measured,
        config: &SlideConfig,
    ) -> SlideEvent {
        if frame.contrast < config.min_contrast {
            return SlideEvent::Unusable;
        }
        self.take_looks_again();
        let kind = match self.place(&frame, config) {
            Place::Known(s, t) => {
                // the change that was waiting for confirmation was a flicker, not a new state
                self.pending = None;
                return self.merge(s, t, path, taken_at, &frame, config);
            }
            Place::Step(slide) => PendingKind::Build { slide },
            Place::New => PendingKind::New,
        };
        self.consider(kind, path, taken_at, frame, config)
    }

    /// Folds a repeat into the kept step, keeping the clearer of the two frames.
    fn merge(
        &mut self,
        s: usize,
        t: usize,
        path: &Path,
        taken_at: i64,
        frame: &Measured,
        config: &SlideConfig,
    ) -> SlideEvent {
        let revisit = self.current != Some(s);
        let slide = &mut self.slides[s];
        let step = &mut slide.steps[t];
        step.frames += 1;
        step.first_seen_at = step.first_seen_at.min(taken_at);
        step.last_seen_at = step.last_seen_at.max(taken_at);
        let clearer = frame.sharpness > step.sharpness * config.clearer_by;
        if clearer {
            step.file = path.to_path_buf();
            step.screen = frame.screen;
            step.sharpness = frame.sharpness;
            // the text was read from another frame
            step.document = None;
            step.lines.clear();
        }
        let (slide_id, step_number) = (slide.id, step.number);
        if revisit {
            slide.revisits.push(taken_at);
            self.current = Some(s);
            return SlideEvent::Revisit {
                slide: slide_id,
                step: step_number,
            };
        }
        SlideEvent::Duplicate {
            slide: slide_id,
            step: step_number,
            clearer,
        }
    }

    /// Holds a change until enough frames in a row agree on it.
    fn consider(
        &mut self,
        kind: PendingKind,
        path: &Path,
        taken_at: i64,
        frame: Measured,
        config: &SlideConfig,
    ) -> SlideEvent {
        let agrees = self.pending.as_ref().is_some_and(|p| {
            compare(
                (&p.hash, p.look.look.as_ref()),
                (&frame.hash, Some(&frame.look)),
                config,
            )
            .verdict
                == Match::Duplicate
        });
        if agrees && let Some(pending) = &mut self.pending {
            pending.frames += 1;
            pending.first_at = pending.first_at.min(taken_at);
            pending.last_at = pending.last_at.max(taken_at);
            if frame.sharpness > pending.sharpness * config.clearer_by {
                pending.file = path.to_path_buf();
                pending.screen = frame.screen;
                pending.sharpness = frame.sharpness;
            }
        } else {
            self.pending = Some(Pending {
                kind,
                file: path.to_path_buf(),
                screen: frame.screen,
                first_at: taken_at,
                last_at: taken_at,
                frames: 1,
                sharpness: frame.sharpness,
                hash: frame.hash,
                look: LookCache {
                    look: Some(frame.look),
                    failed: false,
                },
            });
        }
        let frames = self.pending.as_ref().map(|p| p.frames).unwrap_or(0);
        if frames >= config.confirm_frames {
            return self.commit(config.max_steps);
        }
        SlideEvent::Pending { frames }
    }

    fn commit(&mut self, max_steps: usize) -> SlideEvent {
        let Some(pending) = self.pending.take() else {
            return SlideEvent::Unusable;
        };
        self.next_step += 1;
        let mut step = SlideStep {
            id: self.next_step,
            number: 1,
            file: pending.file,
            screen: pending.screen,
            first_seen_at: pending.first_at,
            last_seen_at: pending.last_at,
            frames: pending.frames,
            sharpness: pending.sharpness,
            hash: pending.hash,
            lines: Vec::new(),
            document: None,
            look: pending.look,
        };
        match pending.kind {
            PendingKind::Build { slide } if slide < self.slides.len() => {
                let target = &mut self.slides[slide];
                // a page written on for an hour ends with what is on it last
                while target.steps.len() >= max_steps {
                    target.steps.pop();
                }
                step.number = target.steps.len() as u32 + 1;
                let event = SlideEvent::Build {
                    slide: target.id,
                    step: step.number,
                };
                target.steps.push(step);
                self.current = Some(slide);
                event
            }
            _ => {
                self.next_slide += 1;
                let id = self.next_slide;
                self.slides.push(Slide {
                    id,
                    title: format!("Slide {id}"),
                    steps: vec![step],
                    revisits: Vec::new(),
                });
                self.current = Some(self.slides.len() - 1);
                SlideEvent::NewSlide { slide: id, step: 1 }
            }
        }
    }

    /// Ends the lecture. A change still waiting for confirmation is kept, because the last
    /// frames of a lecture may be the only ones of the last slide. The price is that a frame
    /// caught in a fade at the very end is kept too, since no later frame shows it was a fade.
    pub fn finish(&mut self) -> Vec<SlideEvent> {
        if self.pending.is_some() {
            vec![self.commit(usize::MAX)]
        } else {
            Vec::new()
        }
    }

    /// Reads the text of every kept frame that has not been read. Titles each slide from its
    /// final state. Returns how many frames were read.
    pub fn read(&mut self, ocr: &dyn OcrEngine) -> Result<usize, CaptureError> {
        let mut read = 0;
        for slide in &mut self.slides {
            for step in &mut slide.steps {
                if step.document.is_some() {
                    continue;
                }
                let document = import_upright(&step.file, ocr)?;
                step.lines = super::document_lines(&document);
                step.document = Some(document);
                read += 1;
            }
            if let Some(document) = slide.steps.last().and_then(|s| s.document.as_ref()) {
                slide.title = title_for(document, CaptureKind::Slide, slide.id);
            }
        }
        Ok(read)
    }

    /// The slide with a given id.
    pub fn slide(&self, id: u32) -> Option<&Slide> {
        self.slides.iter().find(|s| s.id == id)
    }
}

/// OCR a photo the right way up. The engine reads the file itself and ignores the orientation
/// note a phone stores, so a turned photo is written out turned first.
fn import_upright(path: &Path, ocr: &dyn OcrEngine) -> Result<Document, CaptureError> {
    let (image, turned) = Frame::load_turned(path)?;
    let mut document = if turned {
        let dir = tempfile::tempdir().map_err(|e| CaptureError::Image(e.to_string()))?;
        let upright = dir.path().join("upright.png");
        image
            .save(&upright)
            .map_err(|e| CaptureError::Image(e.to_string()))?;
        import_image(&upright, ocr)?.document
    } else {
        import_image(path, ocr)?.document
    };
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        document.source.file_name = name.to_string();
    }
    Ok(document)
}

#[cfg(test)]
mod tests {
    use super::super::projector::{Phone, STRAIGHT, dark, light, text};
    use super::*;
    use crate::import::ImportError;
    use crate::import::ocr::{OcrPage, Tesseract};

    fn frame(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures/slides")
            .join(name)
    }

    #[derive(Debug, serde::Deserialize)]
    struct Sidecar {
        frames: Vec<Described>,
    }

    #[derive(Debug, serde::Deserialize)]
    struct Described {
        file: String,
    }

    fn all_frames() -> Vec<PathBuf> {
        let sidecar: Sidecar =
            serde_json::from_str(&std::fs::read_to_string(frame("frames.json")).unwrap()).unwrap();
        sidecar.frames.iter().map(|f| frame(&f.file)).collect()
    }

    fn measured(name: &str) -> Measured {
        let (width, height, rgba) = decoded(&frame(name));
        SlideSession::new().look(width, height, &rgba).unwrap()
    }

    struct NoOcr;
    impl OcrEngine for NoOcr {
        fn name(&self) -> String {
            "none".into()
        }
        fn recognise(&self, _image: &Path) -> Result<OcrPage, ImportError> {
            Ok(OcrPage {
                width: 1.0,
                height: 1.0,
                paragraphs: Vec::new(),
            })
        }
    }

    fn verdict(a: &str, b: &str) -> Match {
        let config = SlideConfig::default();
        let (a, b) = (measured(a), measured(b));
        compare((&a.hash, Some(&a.look)), (&b.hash, Some(&b.look)), &config).verdict
    }

    #[test]
    fn the_hash_barely_moves_for_a_repeat_and_far_for_another_kind_of_slide() {
        let config = SlideConfig::default();
        let one = measured("a1-slide-one.jpg");
        assert_eq!(one.hash.distance(&one.hash), 0.0);
        let again = measured("a2-slide-one-again.jpg");
        assert_eq!(one.hash, again.hash, "the same photograph hashes the same");
        // a repeat stays near enough for a frame whose file is gone to be known by its hash alone
        for name in [
            "a3-slide-one-shake.jpg",
            "a4-slide-one-dim.jpg",
            "a5-slide-one-soft.jpg",
            "d2-back-to-one.jpg",
        ] {
            let d = one.hash.distance(&measured(name).hash);
            assert!(d <= config.near_duplicate_below, "{name}: {d}");
        }
        let diagram = measured("c2-diagram.jpg");
        assert!(one.hash.distance(&diagram.hash) > 5.0 * config.near_duplicate_below);
        // a lens cap has nothing to judge
        assert!(measured("d1-nothing.jpg").contrast < config.min_contrast);
    }

    #[test]
    fn frames_are_judged_the_same_a_step_or_a_new_slide() {
        for (a, b) in [
            ("a1-slide-one.jpg", "a2-slide-one-again.jpg"),
            ("a1-slide-one.jpg", "a3-slide-one-shake.jpg"),
            ("a1-slide-one.jpg", "a4-slide-one-dim.jpg"),
            ("a1-slide-one.jpg", "a5-slide-one-soft.jpg"),
            ("b1-slide-two-step1.jpg", "b2-slide-two-step1-again.jpg"),
            ("b3-slide-two-step2.jpg", "b4-slide-two-step2-again.jpg"),
            ("c2-diagram.jpg", "c3-diagram-again.jpg"),
        ] {
            assert_eq!(verdict(a, b), Match::Duplicate, "{a} against {b}");
        }
        for (a, b) in [
            ("b1-slide-two-step1.jpg", "b3-slide-two-step2.jpg"),
            ("b3-slide-two-step2.jpg", "b5-slide-two-step3.jpg"),
            ("b1-slide-two-step1.jpg", "b5-slide-two-step3.jpg"),
            (
                "b2-slide-two-step1-again.jpg",
                "b4-slide-two-step2-again.jpg",
            ),
        ] {
            assert_eq!(verdict(a, b), Match::Build, "{a} against {b}");
        }
        for (a, b) in [
            ("a1-slide-one.jpg", "b1-slide-two-step1.jpg"),
            ("a1-slide-one.jpg", "b5-slide-two-step3.jpg"),
            ("a3-slide-one-shake.jpg", "b3-slide-two-step2.jpg"),
            ("b5-slide-two-step3.jpg", "c2-diagram.jpg"),
        ] {
            assert_eq!(verdict(a, b), Match::New, "{a} against {b}");
        }
    }

    fn run(config: &SlideConfig) -> (SlideSession, Vec<SlideEvent>) {
        let mut session = SlideSession::new();
        let mut events = Vec::new();
        for (i, path) in all_frames().iter().enumerate() {
            events.push(session.push(path, 1000 + i as i64, config).unwrap());
        }
        events.extend(session.finish());
        (session, events)
    }

    /// Every fixture decoded the way a browser would hand it over: upright RGBA pixels.
    fn decoded(path: &Path) -> (usize, usize, Vec<u8>) {
        let (image, _) = Frame::load_turned(path).unwrap();
        let rgba = image.to_rgba8();
        (
            rgba.width() as usize,
            rgba.height() as usize,
            rgba.into_raw(),
        )
    }

    #[test]
    fn pixels_and_files_give_the_same_events_and_slides() {
        for config in [
            SlideConfig::default(),
            SlideConfig {
                confirm_frames: 1,
                ..SlideConfig::default()
            },
        ] {
            let (by_file, file_events) = run(&config);
            let mut by_pixels = SlideSession::new();
            let mut pixel_events = Vec::new();
            for (i, path) in all_frames().iter().enumerate() {
                let (width, height, rgba) = decoded(path);
                pixel_events.push(
                    by_pixels
                        .push_rgba(
                            path.to_str().unwrap(),
                            width,
                            height,
                            &rgba,
                            1000 + i as i64,
                            &config,
                        )
                        .unwrap(),
                );
                if i == 6 {
                    // saved and read back once slide two is kept, the session loses its masks
                    // and rebuilds them from the files its steps name, so the steps of slide two
                    // still to come are seen as steps
                    let saved = serde_json::to_string(&by_pixels).unwrap();
                    by_pixels = serde_json::from_str(&saved).unwrap();
                }
            }
            pixel_events.extend(by_pixels.finish());
            assert_eq!(pixel_events, file_events);
            assert_eq!(
                serde_json::to_string(&by_pixels).unwrap(),
                serde_json::to_string(&by_file).unwrap()
            );
        }
    }

    #[test]
    fn pixels_of_the_wrong_length_or_size_are_refused() {
        let config = SlideConfig::default();
        let mut session = SlideSession::new();
        // the last two wrap round to exactly 0 bytes if a multiplication goes unchecked: the
        // product of the sides for the first, four bytes a pixel for the second
        let half = 1usize << (usize::BITS / 2);
        for (width, height, len, says) in [
            (2, 2, 15, "needs 16 bytes"),
            (2, 2, 17, "needs 16 bytes"),
            (0, 4, 0, "at least one pixel a side"),
            (4, 0, 16, "at least one pixel a side"),
            (usize::MAX, 2, 8, "too large"),
            (half, half, 0, "too large"),
            (usize::MAX / 4 + 1, 1, 0, "too large"),
        ] {
            let err = session
                .push_rgba("x", width, height, &vec![0; len], 1, &config)
                .unwrap_err();
            assert!(
                matches!(&err, CaptureError::Image(m) if m.contains(says)),
                "{width} by {height}: {err}"
            );
        }
        // a grey frame with no content is unusable, not an error
        let blank = vec![128u8; 64 * 48 * 4];
        assert_eq!(
            session
                .push_rgba("blank", 64, 48, &blank, 1, &config)
                .unwrap(),
            SlideEvent::Unusable
        );
        assert!(session.slides.is_empty());
    }

    #[test]
    fn a_lecture_of_frames_becomes_slides_with_steps_and_one_return() {
        let (session, events) = run(&SlideConfig::default());
        use SlideEvent::*;
        assert_eq!(
            events,
            [
                Pending { frames: 1 },          // a1
                NewSlide { slide: 1, step: 1 }, // a2 confirms it
                Duplicate {
                    slide: 1,
                    step: 1,
                    clearer: false
                }, // a3 shake
                Duplicate {
                    slide: 1,
                    step: 1,
                    clearer: false
                }, // a4 light
                Duplicate {
                    slide: 1,
                    step: 1,
                    clearer: false
                }, // a5 soft
                Pending { frames: 1 },          // b1
                NewSlide { slide: 2, step: 1 }, // b2 confirms it
                Pending { frames: 1 },          // b3
                Build { slide: 2, step: 2 },    // b4 confirms it
                Pending { frames: 1 },          // b5
                Build { slide: 2, step: 3 },    // b6 confirms it
                Pending { frames: 1 },          // c1 half way through a fade
                Pending { frames: 1 },          // c2 replaces it
                NewSlide { slide: 3, step: 1 }, // c3 confirms it
                Unusable,                       // d1 lens covered
                Revisit { slide: 1, step: 1 },  // d2
                Revisit { slide: 2, step: 1 },  // d3 back to slide two before it was built
            ],
            "{events:#?}"
        );
        assert_eq!(session.slides.len(), 3);
        assert_eq!(
            session.slides[1]
                .steps
                .iter()
                .map(|s| s.number)
                .collect::<Vec<_>>(),
            [1, 2, 3]
        );
        assert_eq!(
            session.slides[0].revisits,
            [1015],
            "the return is recorded at its time"
        );
        assert_eq!(session.slides[1].revisits, [1016]);
        assert_eq!(
            session.slides[1].steps.len(),
            3,
            "going back to step 1 added no step"
        );
        // the transition frame was dropped: no step holds it
        assert!(
            session
                .slides
                .iter()
                .flat_map(|s| &s.steps)
                .all(|s| !s.file.ends_with("c1-transition.jpg"))
        );
        // times: slide one was first seen on the first frame
        assert_eq!(session.slides[0].steps[0].first_seen_at, 1000);
        assert_eq!(session.slides[0].last_seen_at(), 1015);
    }

    #[test]
    fn without_confirmation_a_frame_caught_in_a_fade_becomes_a_step() {
        let config = SlideConfig {
            confirm_frames: 1,
            ..SlideConfig::default()
        };
        let (session, events) = run(&config);
        assert!(
            session
                .slides
                .iter()
                .flat_map(|s| &s.steps)
                .any(|s| s.file.ends_with("c1-transition.jpg")),
            "{events:#?}"
        );
    }

    #[test]
    fn the_clearest_frame_of_a_run_is_the_one_kept() {
        let config = SlideConfig::default();
        let mut session = SlideSession::new();
        // the soft frame comes first, twice, then the sharp one arrives later
        for (name, at) in [("a5-slide-one-soft.jpg", 1), ("a5-slide-one-soft.jpg", 2)] {
            session.push(&frame(name), at, &config).unwrap();
        }
        assert!(
            session.slides[0].steps[0]
                .file
                .ends_with("a5-slide-one-soft.jpg")
        );
        let event = session
            .push(&frame("a1-slide-one.jpg"), 3, &config)
            .unwrap();
        assert_eq!(
            event,
            SlideEvent::Duplicate {
                slide: 1,
                step: 1,
                clearer: true
            }
        );
        let step = session.slides[0].steps[0].clone();
        assert!(step.file.ends_with("a1-slide-one.jpg"), "{:?}", step.file);
        assert_eq!(
            (step.frames, step.first_seen_at, step.last_seen_at),
            (3, 1, 3)
        );
        // the hash stayed that of the first frame, so a run cannot drift away from the slide
        assert_eq!(step.hash, measured("a5-slide-one-soft.jpg").hash);
        // a dimmer and shakier frame later does not take its place
        let event = session
            .push(&frame("a4-slide-one-dim.jpg"), 4, &config)
            .unwrap();
        assert_eq!(
            event,
            SlideEvent::Duplicate {
                slide: 1,
                step: 1,
                clearer: false
            }
        );
        assert!(
            session.slides[0].steps[0]
                .file
                .ends_with("a1-slide-one.jpg")
        );
    }

    #[test]
    fn the_last_slide_of_a_lecture_is_kept_even_with_one_frame_and_settings_are_checked() {
        let config = SlideConfig::default();
        let mut session = SlideSession::new();
        session.push(&frame("c2-diagram.jpg"), 5, &config).unwrap();
        assert!(session.slides.is_empty());
        assert_eq!(
            session.finish(),
            [SlideEvent::NewSlide { slide: 1, step: 1 }]
        );
        assert!(session.finish().is_empty());
        for bad in [
            SlideConfig {
                near_duplicate_below: 0.0,
                ..SlideConfig::default()
            },
            SlideConfig {
                gone_above: 0,
                ..SlideConfig::default()
            },
            SlideConfig {
                same_above: 1.5,
                ..SlideConfig::default()
            },
            SlideConfig {
                confirm_frames: 0,
                ..SlideConfig::default()
            },
            SlideConfig {
                min_change: 0,
                ..SlideConfig::default()
            },
            SlideConfig {
                clearer_by: 0.5,
                ..SlideConfig::default()
            },
            SlideConfig {
                min_contrast: f32::NAN,
                ..SlideConfig::default()
            },
        ] {
            assert!(
                matches!(
                    session.push(&frame("a1-slide-one.jpg"), 0, &bad),
                    Err(CaptureError::Config(_))
                ),
                "{bad:?}"
            );
            // pixels that are fine in themselves do not get a bad setting past the check
            assert!(
                matches!(
                    session.push_rgba("x", 2, 2, &[0; 16], 0, &bad),
                    Err(CaptureError::Config(_))
                ),
                "{bad:?}"
            );
        }
        assert!(SlideConfig::default().validate().is_ok());
        assert!(
            session
                .push(Path::new("/no/such/frame.jpg"), 0, &config)
                .is_err()
        );
    }

    #[test]
    fn a_saved_session_is_reloaded_and_still_knows_its_slides() {
        let config = SlideConfig::default();
        let (session, _) = run(&config);
        let json = serde_json::to_string(&session).unwrap();
        let mut back: SlideSession = serde_json::from_str(&json).unwrap();
        assert_eq!(back, session, "a reloaded session equals the original");
        assert_eq!(back.slides.len(), 3);
        assert!(
            back.slides[0].steps[0].look.look.is_none(),
            "looks are not stored"
        );
        // a frame of slide two's last step is recognised from the files, not taken as new
        let event = back
            .push(&frame("b6-slide-two-step3-again.jpg"), 2000, &config)
            .unwrap();
        assert!(
            matches!(
                event,
                SlideEvent::Revisit { slide: 2, step: 3 }
                    | SlideEvent::Duplicate {
                        slide: 2,
                        step: 3,
                        ..
                    }
            ),
            "{event:?}"
        );
        assert!(
            back.slides
                .iter()
                .flat_map(|s| &s.steps)
                .all(|s| s.look.look.is_some())
        );
    }

    #[test]
    fn kept_slides_are_read_and_titled_from_their_final_state() {
        let Some(ocr) = Tesseract::detect() else {
            crate::test_tools::missing("tesseract", "tesseract is not installed");
            return;
        };
        let (mut session, _) = run(&SlideConfig::default());
        let read = session.read(&ocr).unwrap();
        assert_eq!(
            read, 5,
            "slide one, three steps of slide two and the diagram"
        );
        assert_eq!(session.read(&ocr).unwrap(), 0, "nothing is read twice");
        // light text on a coloured title bar is not read by Tesseract, which reads dark on light, so
        // the title falls back to the first line it did read
        assert!(
            session.slides[..2]
                .iter()
                .all(|s| !s.title.starts_with("Slide ")),
            "{:?}",
            session.slides.iter().map(|s| &s.title).collect::<Vec<_>>()
        );
        assert_eq!(
            session.slides[2].title, "Slide 3",
            "a slide with nothing readable keeps its number"
        );
        assert!(
            session.slides[0]
                .final_step()
                .unwrap()
                .lines
                .iter()
                .any(|l| l.to_lowercase().contains("harmonics"))
        );
        let last = session.slides[1].final_step().unwrap();
        assert!(
            last.lines
                .iter()
                .any(|l| l.to_lowercase().contains("zeros")),
            "{:?}",
            last.lines
        );
        let first = &session.slides[1].steps[0];
        assert!(
            !first
                .lines
                .iter()
                .any(|l| l.to_lowercase().contains("zeros")),
            "the first step lacks the later bullets"
        );
    }

    #[test]
    fn slides_are_placed_on_the_lecture_timeline_with_their_steps_and_returns() {
        use crate::timeline::{Recording, Timeline};
        let (mut session, _) = run(&SlideConfig::default());
        session.read(&NoOcr).unwrap();
        let mut timeline = Timeline::new("Signals", Recording::new("lecture.wav", 990, 60.0));
        timeline.set_slides(&session);
        let marks: Vec<(u32, u32, f32)> = timeline
            .captures
            .iter()
            .map(|c| (c.board - SLIDE_ID_BASE, c.version, c.at))
            .collect();
        assert_eq!(
            marks,
            [
                (1, 1, 10.0),
                (2, 1, 15.0),
                (2, 2, 17.0),
                (2, 3, 19.0),
                (3, 1, 22.0)
            ],
            "{marks:?}"
        );
        assert!(
            timeline
                .captures
                .iter()
                .all(|c| c.kind == CaptureKind::Slide && c.capture > SLIDE_ID_BASE)
        );
        let first = &timeline.captures[0];
        assert_eq!(
            first.last_seen_at, 25.0,
            "slide one was last on screen when the lecturer came back"
        );
        assert_eq!(
            timeline
                .position(18.0)
                .capture
                .map(|c| (c.board - SLIDE_ID_BASE, c.version)),
            Some((2, 2))
        );
        // setting slides again replaces them and setting boards keeps them
        timeline.set_slides(&session);
        assert_eq!(timeline.captures.len(), 5);
        timeline.set_captures(&crate::capture::CaptureSession::new());
        assert_eq!(timeline.captures.len(), 5);
        // each new slide is a chapter signal, so a long lecture gets chapters from its slides
        let mut long = Timeline::new("Long", Recording::new("l.wav", 990, 1200.0));
        long.set_slides(&session);
        assert_eq!(long.captures.iter().filter(|c| c.version == 1).count(), 3);
    }

    #[test]
    fn a_return_to_any_state_of_a_built_slide_is_a_return() {
        let config = SlideConfig::default();
        let (mut session, _) = run(&config);
        let before = session.slides[1].steps.len();
        for (name, step) in [("b3-slide-two-step2.jpg", 2), ("b1-slide-two-step1.jpg", 1)] {
            // go to another slide first so slide two is not the one on screen
            session
                .push(&frame("c3-diagram-again.jpg"), 3000, &config)
                .unwrap();
            let event = session.push(&frame(name), 3001, &config).unwrap();
            assert_eq!(event, SlideEvent::Revisit { slide: 2, step }, "{name}");
        }
        assert_eq!(session.slides[1].steps.len(), before);
    }

    #[test]
    fn a_slide_that_never_settles_keeps_its_latest_state_at_the_step_cap() {
        let config = SlideConfig {
            max_steps: 2,
            ..SlideConfig::default()
        };
        let mut session = SlideSession::new();
        let mut events = Vec::new();
        for (i, name) in [
            "b1-slide-two-step1.jpg",
            "b2-slide-two-step1-again.jpg",
            "b3-slide-two-step2.jpg",
            "b4-slide-two-step2-again.jpg",
            "b5-slide-two-step3.jpg",
            "b6-slide-two-step3-again.jpg",
        ]
        .iter()
        .enumerate()
        {
            events.push(session.push(&frame(name), i as i64, &config).unwrap());
        }
        assert_eq!(session.slides.len(), 1);
        assert_eq!(session.slides[0].steps.len(), 2, "{events:#?}");
        assert_eq!(events[5], SlideEvent::Build { slide: 1, step: 2 });
        let last = &session.slides[0].steps[1];
        assert!(
            last.file.ends_with("b5-slide-two-step3.jpg")
                || last.file.ends_with("b6-slide-two-step3-again.jpg")
        );
        assert_ne!(last.id, session.slides[0].steps[0].id);
    }

    /// What a phone at the back of the hall makes of a fixture slide: a small part of the picture,
    /// turned a little and seen from one side.
    fn from_the_back(name: &str, phone: &Phone) -> (usize, usize, Vec<u8>) {
        let (width, _, rgba) = decoded(&frame(name));
        // the slide itself, without the strip of wall round it in the fixture
        let slide = |u: f32, v: f32| {
            let (x, y) = (41 + (u * 958.0) as usize, 41 + (v * 538.0) as usize);
            let at = (y * width + x) * 4;
            [rgba[at], rgba[at + 1], rgba[at + 2]].map(f32::from)
        };
        let (seen, _) = phone.sees(|x, y| 60.0 + 20.0 * x - 15.0 * y, slide);
        (phone.width, phone.height, seen)
    }

    #[test]
    fn slides_that_fill_a_third_of_the_picture_are_told_apart() {
        use SlideEvent::*;
        let config = SlideConfig::default();
        let far = Phone {
            width: 960,
            height: 540,
            share: 0.35,
            at: (0.45, 0.4),
            turned: 2.0,
            aside: 0.2,
        };
        // the phone is picked up and put down again a little further along
        let moved = Phone {
            at: (0.6, 0.35),
            turned: -1.0,
            share: 0.38,
            ..far
        };
        // and then stood on its end
        let upright = Phone {
            width: 540,
            height: 960,
            share: 0.65,
            at: (0.5, 0.4),
            ..far
        };
        let mut session = SlideSession::new();
        let mut events = Vec::new();
        for (i, (name, phone)) in [
            ("a1-slide-one.jpg", &far),
            ("a1-slide-one.jpg", &far),
            ("b1-slide-two-step1.jpg", &far),
            ("b1-slide-two-step1.jpg", &moved),
            ("b3-slide-two-step2.jpg", &moved),
            ("b3-slide-two-step2.jpg", &upright),
            ("c2-diagram.jpg", &upright),
            ("c2-diagram.jpg", &upright),
            ("a1-slide-one.jpg", &upright),
        ]
        .into_iter()
        .enumerate()
        {
            let (width, height, rgba) = from_the_back(name, phone);
            events.push(
                session
                    .push_rgba(name, width, height, &rgba, i as i64, &config)
                    .unwrap(),
            );
        }
        assert_eq!(
            events,
            [
                Pending { frames: 1 },
                NewSlide { slide: 1, step: 1 },
                Pending { frames: 1 },
                NewSlide { slide: 2, step: 1 },
                Pending { frames: 1 },
                Build { slide: 2, step: 2 },
                Pending { frames: 1 },
                NewSlide { slide: 3, step: 1 },
                Revisit { slide: 1, step: 1 },
            ],
            "{events:#?}"
        );
        // each kept step says where the slide is in its picture
        let screen = session.slides[2].steps[0].screen.unwrap();
        assert!((0.6..0.7).contains(&screen.width()), "{screen:?}");
    }

    /// A slide in a template: a title bar, a strip down the side and a ruled line at the foot, with
    /// a few lines of its own text.
    fn in_a_template(seed: u32, lines: u32) -> impl Fn(f32, f32) -> [f32; 3] {
        let own = light(seed, lines);
        move |u, v| {
            if v < 0.1 {
                // the course's name is in the bar of every slide
                let name = text(u, v + 0.1, 900, 1) && u < 0.5;
                if name {
                    [240.0; 3]
                } else {
                    [30.0, 60.0, 140.0]
                }
            } else if u < 0.06 || (0.93..0.94).contains(&v) {
                [30.0, 60.0, 140.0]
            } else {
                own(u, v)
            }
        }
    }

    #[test]
    fn slides_that_share_a_template_are_kept_apart() {
        use SlideEvent::*;
        let config = SlideConfig::default();
        let phone = Phone {
            width: 960,
            height: 540,
            ..STRAIGHT
        };
        let mut session = SlideSession::new();
        let mut push = |seed, lines, at| {
            let rgba = phone.sees(|_, _| 50.0, in_a_template(seed, lines)).0;
            session
                .push_rgba("x", phone.width, phone.height, &rgba, at, &config)
                .unwrap()
        };
        for slide in 1..=6u32 {
            let at = i64::from(slide) * 10;
            assert_eq!(push(slide, 3, at), Pending { frames: 1 }, "{slide}");
            assert_eq!(push(slide, 3, at + 1), NewSlide { slide, step: 1 });
        }
        // a line more on the last one is still a step
        assert_eq!(push(6, 4, 70), Pending { frames: 1 });
        assert_eq!(push(6, 4, 71), Build { slide: 6, step: 2 });
    }

    #[test]
    fn a_session_stored_without_files_carries_on_from_its_looks() {
        use SlideEvent::*;
        let config = SlideConfig::default();
        let see = |seed, lines| STRAIGHT.sees(|_, _| 50.0, in_a_template(seed, lines)).0;
        let mut session = SlideSession::new();
        for (at, (seed, lines)) in [(1, 3), (1, 3), (2, 3), (2, 3), (3, 3)]
            .into_iter()
            .enumerate()
        {
            let rgba = see(seed, lines);
            session
                .push_rgba("gone", 640, 360, &rgba, at as i64, &config)
                .unwrap();
        }
        let json = serde_json::to_string(&session.settled()).unwrap();
        let mut back: SlideSession = serde_json::from_str(&json).unwrap();
        back.check().unwrap();
        for step in session.slides.iter().flat_map(|slide| &slide.steps) {
            assert!(back.give_look(step.id, &session.look_of(step.id).unwrap()));
        }
        assert!(!back.give_look(99, &session.look_of(1).unwrap()));
        assert!(!back.give_look(1, b"other"));
        let mut push = |seed, lines, at| {
            let rgba = see(seed, lines);
            back.push_rgba("x", 640, 360, &rgba, at, &config).unwrap()
        };
        // a step on the slide that was up, a return to the first one and a slide not seen before
        assert_eq!(push(2, 4, 10), Pending { frames: 1 });
        assert_eq!(push(2, 4, 11), Build { slide: 2, step: 2 });
        assert_eq!(push(1, 3, 12), Revisit { slide: 1, step: 1 });
        assert_eq!(push(3, 3, 13), Pending { frames: 1 });
        assert_eq!(push(3, 3, 14), NewSlide { slide: 3, step: 1 });
    }

    #[test]
    fn a_stored_session_that_does_not_hold_together_is_refused() {
        let config = SlideConfig::default();
        let rgba = STRAIGHT.sees(|_, _| 50.0, light(1, 3)).0;
        let mut session = SlideSession::new();
        for at in 0..2 {
            session
                .push_rgba("x", 640, 360, &rgba, at, &config)
                .unwrap();
        }
        session.check().unwrap();
        let spoilt = |spoil: &dyn Fn(&mut SlideSession)| {
            let mut session = session.clone();
            spoil(&mut session);
            session.check().unwrap_err().to_string()
        };
        assert!(spoilt(&|s| s.schema_version = 1).contains("another version"));
        assert!(spoilt(&|s| s.slides[0].steps.clear()).contains("no picture"));
        assert!(spoilt(&|s| s.current = Some(1)).contains("not there"));
        let twice = |s: &mut SlideSession| s.slides.push(s.slides[0].clone());
        assert!(spoilt(&twice).contains("twice"));
    }

    #[test]
    fn a_dark_slide_in_a_lit_room_is_judged_where_the_light_one_before_it_was() {
        use SlideEvent::*;
        let config = SlideConfig::default();
        let room = |_: f32, _: f32| 90.0;
        let first = STRAIGHT.sees(room, light(1, 5)).0;
        let mut session = SlideSession::new();
        let mut push = |rgba: &[u8], at| {
            let event = session.push_rgba("x", 640, 360, rgba, at, &config);
            (event.unwrap(), session.screen.map(|(s, _, _)| s))
        };
        let (_, place) = push(&first, 0);
        assert_eq!(push(&first, 1).0, NewSlide { slide: 1, step: 1 });
        for (seed, lines, at, event) in [
            (2, 3, 2, NewSlide { slide: 2, step: 1 }),
            (2, 4, 4, Build { slide: 2, step: 2 }),
            (3, 4, 6, NewSlide { slide: 3, step: 1 }),
        ] {
            let slide = STRAIGHT.sees(room, dark(seed, lines, 90.0)).0;
            assert_eq!(push(&slide, at).0, Pending { frames: 1 });
            assert_eq!(push(&slide, at + 1), (event, place));
        }
        assert_eq!(push(&first, 8).0, Revisit { slide: 1, step: 1 });
    }

    #[test]
    fn a_step_kept_before_slides_were_found_is_still_read() {
        let config = SlideConfig::default();
        let (session, _) = run(&config);
        let mut saved = serde_json::to_value(&session).unwrap();
        saved["screen"].take();
        for slide in saved["slides"].as_array_mut().unwrap() {
            for step in slide["steps"].as_array_mut().unwrap() {
                step.as_object_mut().unwrap().remove("screen");
            }
        }
        let back: SlideSession = serde_json::from_value(saved).unwrap();
        assert!(back.slides[0].steps[0].screen.is_none());
        assert_eq!(back.slides.len(), session.slides.len());
    }

    #[test]
    fn a_kept_frame_that_can_no_longer_be_opened_goes_by_its_hash() {
        let config = SlideConfig::default();
        let one = measured("b1-slide-two-step1.jpg");
        let built = measured("b3-slide-two-step2.jpg");
        assert!(one.hash.distance(&built.hash) > config.near_duplicate_below);
        let verdict = |a: &Measured, b: &Measured| {
            compare((&a.hash, None), (&b.hash, Some(&b.look)), &config)
        };
        assert_eq!(verdict(&one, &one).verdict, Match::Duplicate);
        // the hash cannot tell a step from a slide and nothing may be folded into the wrong one
        assert_eq!(verdict(&one, &built).verdict, Match::New);
        assert_eq!(verdict(&one, &built).difference, None);
    }
}
