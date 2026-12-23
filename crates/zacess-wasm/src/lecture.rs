//! Lecture slides found from camera frames, for the lecture page.
//!
//! This is not web clipping (the `capture` functions): it watches a projector through the camera
//! and keeps one picture of each slide and each step of a slide. The page draws every frame on a
//! canvas and hands over its RGBA bytes; the core decides whether the frame is a repeat, a step or
//! a new slide, exactly as the native build does for photographs on disk.

use serde::Serialize;
use serde_json::Value;
use zacess_core::capture::slides::{SlideConfig, SlideEvent, SlideSession};

/// The longest side a frame may have, in pixels. A camera frame is 4K at most today.
pub const MAX_FRAME_SIDE: usize = 8192;

/// The most pixels a frame may have: a 4096 by 4096 frame, which takes 64 MiB as RGBA. Anything
/// bigger is refused before it is read, so a wrong size cannot exhaust the page's memory.
pub const MAX_FRAME_PIXELS: usize = 4096 * 4096;

/// The longest name a frame may carry, in bytes.
pub const MAX_NAME_BYTES: usize = 256;

/// One lecture: the slides found so far and every event in order.
#[derive(Debug, Default)]
pub struct LectureSlides {
    session: SlideSession,
    config: SlideConfig,
    events: Vec<SlideEvent>,
    finished: bool,
}

#[derive(Serialize)]
struct State<'a> {
    finished: bool,
    session: &'a SlideSession,
}

impl LectureSlides {
    /// A new lecture. An empty string takes the standard settings; otherwise the settings in their
    /// JSON form, checked before use.
    pub fn new(config_json: &str) -> crate::Result<LectureSlides> {
        let config = if config_json.trim().is_empty() {
            SlideConfig::default()
        } else {
            let given: Value = serde_json::from_str(config_json)
                .map_err(|e| format!("The lecture settings could not be read: {e}"))?;
            // serde ignores a field it does not know, so a misspelt setting would quietly keep
            // its standard value
            let known = serde_json::to_value(SlideConfig::default()).map_err(crate::text_error)?;
            if let Some(field) = unknown_field(&given, &known, "") {
                return Err(format!(
                    "The lecture settings have no setting called {field}"
                ));
            }
            let config: SlideConfig = serde_json::from_value(given)
                .map_err(|e| format!("The lecture settings could not be read: {e}"))?;
            config.validate().map_err(|e| e.to_string())?;
            check_bounds(&config)?;
            config
        };
        Ok(LectureSlides {
            config,
            ..LectureSlides::default()
        })
    }

    /// A lecture as [`LectureSlides::save`] left it. Each step then needs its look given back. A
    /// step without one is told apart by its hash alone.
    pub fn restore(config_json: &str, saved: &str) -> crate::Result<LectureSlides> {
        let session: SlideSession = serde_json::from_str(saved)
            .map_err(|e| format!("The stored lecture could not be read: {e}"))?;
        session.check().map_err(|e| e.to_string())?;
        Ok(LectureSlides {
            session,
            ..LectureSlides::new(config_json)?
        })
    }

    /// The slides so far for the page to store, without a change still being checked. The page keeps
    /// it as text and never reads it: the hashes in it are 64-bit numbers that JavaScript rounds.
    pub fn save(&self) -> crate::Result<String> {
        serde_json::to_string(&self.session.settled()).map_err(crate::text_error)
    }

    /// What a step looks like to the core, as bytes to store beside it. Empty for a step it does not
    /// have.
    pub fn look(&self, step: u32) -> Vec<u8> {
        self.session.look_of(step).unwrap_or_default()
    }

    /// Gives a step of a restored lecture its look back. Says whether it could.
    pub fn give_look(&mut self, step: u32, look: &[u8]) -> bool {
        self.session.give_look(step, look)
    }

    /// Takes one frame as RGBA bytes and returns what became of it as JSON. `taken_at` is Unix
    /// seconds. The slide is found afresh in each frame. A phone turned part way through may send
    /// frames of another size.
    pub fn push_frame(
        &mut self,
        name: &str,
        width: u32,
        height: u32,
        rgba: &[u8],
        taken_at: f64,
    ) -> crate::Result<String> {
        self.frame(name, width, height, rgba, taken_at, false)
    }

    pub fn photo(
        &mut self,
        name: &str,
        width: u32,
        height: u32,
        rgba: &[u8],
        taken_at: f64,
    ) -> crate::Result<String> {
        self.frame(name, width, height, rgba, taken_at, true)
    }

    fn frame(
        &mut self,
        name: &str,
        width: u32,
        height: u32,
        rgba: &[u8],
        taken_at: f64,
        manual: bool,
    ) -> crate::Result<String> {
        if self.finished {
            return Err("The lecture has finished and takes no more frames".into());
        }
        if name.is_empty() || name.len() > MAX_NAME_BYTES || name.chars().any(char::is_control) {
            return Err(format!(
                "A frame needs a name of 1 to {MAX_NAME_BYTES} bytes with no control characters"
            ));
        }
        let (width, height) = (width as usize, height as usize);
        if width == 0
            || height == 0
            || width > MAX_FRAME_SIDE
            || height > MAX_FRAME_SIDE
            || width * height > MAX_FRAME_PIXELS
        {
            return Err(format!(
                "A frame must be 1 to {MAX_FRAME_SIDE} pixels a side and at most {MAX_FRAME_PIXELS} pixels, not {width} by {height}"
            ));
        }
        if rgba.len() != width * height * 4 {
            return Err(format!(
                "A {width} by {height} frame needs {} bytes of RGBA, not {}",
                width * height * 4,
                rgba.len()
            ));
        }
        // a time that is not a number would order the slides wrongly, so it is refused
        if !taken_at.is_finite() || taken_at.abs() > 1e15 {
            return Err(format!("{taken_at} is not a time"));
        }
        let capture = if manual {
            SlideSession::photo_rgba
        } else {
            SlideSession::push_rgba
        };
        let event = capture(
            &mut self.session,
            name,
            width,
            height,
            rgba,
            taken_at as i64,
            &self.config,
        )
        .map_err(|e| e.to_string())?;
        self.events.push(event.clone());
        serde_json::to_string(&event).map_err(crate::text_error)
    }

    /// Ends the lecture, keeping a change still waiting for confirmation. Returns the events this
    /// produced as a JSON list. A second call returns an empty list.
    pub fn finish(&mut self) -> crate::Result<String> {
        let events = if self.finished {
            Vec::new()
        } else {
            self.finished = true;
            self.session.finish()
        };
        self.events.extend(events.iter().cloned());
        serde_json::to_string(&events).map_err(crate::text_error)
    }

    /// The slides so far and whether the lecture has finished, as JSON. The frame hashes are left
    /// out: they are 64-bit numbers that JavaScript rounds, so a page holding them would hold
    /// wrong ones. Nothing on the page needs them.
    pub fn state(&self) -> crate::Result<String> {
        let mut state = serde_json::to_value(State {
            finished: self.finished,
            session: &self.session,
        })
        .map_err(crate::text_error)?;
        let session = &mut state["session"];
        if let Some(slides) = session["slides"].as_array_mut() {
            for slide in slides {
                if let Some(steps) = slide["steps"].as_array_mut() {
                    steps.iter_mut().for_each(drop_hash);
                }
            }
        }
        drop_hash(&mut session["pending"]);
        serde_json::to_string(&state).map_err(crate::text_error)
    }

    /// Every event so far in order, as a JSON list. It grows by one event a frame, so a page
    /// should keep what `push_frame` returns rather than ask for this on every frame.
    pub fn events(&self) -> crate::Result<String> {
        serde_json::to_string(&self.events).map_err(crate::text_error)
    }
}

fn drop_hash(value: &mut Value) {
    if let Some(fields) = value.as_object_mut() {
        fields.remove("hash");
    }
}

/// The first field in `given` that `known` does not have, as a dotted path.
fn unknown_field(given: &Value, known: &Value, prefix: &str) -> Option<String> {
    let (Value::Object(given), Value::Object(known)) = (given, known) else {
        return None;
    };
    given.iter().find_map(|(key, value)| {
        let path = format!("{prefix}{key}");
        match known.get(key) {
            None => Some(path),
            Some(inner) => unknown_field(value, inner, &format!("{path}.")),
        }
    })
}

/// Limits the core's own check leaves open, which only a page's settings can reach.
fn check_bounds(config: &SlideConfig) -> crate::Result<()> {
    // a value too big for the core's numbers becomes infinite and no frame is ever clearer
    if !config.clearer_by.is_finite() {
        return Err("clearer_by must be a finite number".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::LectureSlides;
    use serde_json::Value;
    use std::path::Path;
    use zacess_core::capture::slides::SlideConfig;

    /// The slide fixtures in order, each as a canvas would give it: RGBA bytes, upright.
    fn frames(count: usize) -> Vec<(u32, u32, Vec<u8>)> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/slides");
        let sidecar: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("frames.json")).unwrap())
                .unwrap();
        sidecar["frames"].as_array().unwrap()[..count]
            .iter()
            .map(|f| {
                let path = dir.join(f["file"].as_str().unwrap());
                let (image, _) = zacess_core::capture::frame::Frame::load_turned(&path).unwrap();
                let rgba = image.to_rgba8();
                (rgba.width(), rgba.height(), rgba.into_raw())
            })
            .collect()
    }

    fn json(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn a_manual_photo_keeps_a_blank_frame_once_per_press() {
        let mut lecture = LectureSlides::new("").unwrap();
        let blank = vec![255; 160 * 90 * 4];
        for n in 1..=2 {
            let result = lecture.photo("board", 160, 90, &blank, 0.0).unwrap();
            assert_eq!(json(&result)["slide"], n);
        }
        assert!(lecture.photo("board", 160, 90, &blank[..2], 0.0).is_err());
        let restored = LectureSlides::restore("", &lecture.save().unwrap()).unwrap();
        assert_eq!(
            json(&restored.state().unwrap())["session"]["slides"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn a_lecture_that_stops_on_a_new_slide_keeps_it_and_its_times() {
        let mut lecture = LectureSlides::new("").unwrap();
        // slide one five times, then the first sight of slide two, which waits for a second frame
        let times: Vec<f64> = (0..6).map(|i| 1_700_000_000.0 + 7.0 * i as f64).collect();
        for (i, (width, height, rgba)) in frames(6).iter().enumerate() {
            lecture
                .push_frame(&format!("frame-{i}"), *width, *height, rgba, times[i])
                .unwrap();
        }
        assert_eq!(json(&lecture.events().unwrap())[5]["outcome"], "pending");
        let waiting = json(&lecture.state().unwrap())["session"]["pending"].clone();
        assert!(
            waiting.is_object() && waiting.get("hash").is_none(),
            "{waiting}"
        );

        let last = json(&lecture.finish().unwrap());
        let kept = last.as_array().unwrap();
        assert_eq!(kept.len(), 1, "{last}");
        assert_eq!(kept[0]["outcome"], "new_slide");
        let events = json(&lecture.events().unwrap());
        let events = events.as_array().unwrap();
        assert_eq!(events.len(), 7);
        assert_eq!(&events[6..], kept.as_slice());

        let state = json(&lecture.state().unwrap());
        let slides = state["session"]["slides"].as_array().unwrap();
        assert_eq!(slides.len(), 2);
        let first = &slides[0]["steps"][0];
        assert_eq!(first["first_seen_at"], times[0] as i64);
        assert_eq!(first["last_seen_at"], times[4] as i64);
        assert_eq!(slides[1]["steps"][0]["first_seen_at"], times[5] as i64);
        // a hash above 2^53 would come back rounded in JavaScript, so none is handed over
        assert!(
            slides
                .iter()
                .flat_map(|s| s["steps"].as_array().unwrap())
                .all(|step| step.get("hash").is_none() && step.get("file").is_some()),
            "{state}"
        );
    }

    #[test]
    fn a_stored_lecture_carries_on_and_a_spoilt_one_is_refused() {
        let shots = frames(7);
        let mut lecture = LectureSlides::new("").unwrap();
        for (i, (width, height, rgba)) in shots[..2].iter().enumerate() {
            lecture
                .push_frame("f", *width, *height, rgba, i as f64)
                .unwrap();
        }
        let saved = lecture.save().unwrap();
        let mut back = LectureSlides::restore("", &saved).unwrap();
        assert_eq!(back.save().unwrap(), saved);
        let step = back.session.slides[0].steps[0].id;
        assert!(back.give_look(step, &lecture.look(step)));
        assert!(!back.give_look(step, &lecture.look(99)));
        let (width, height, rgba) = &shots[1];
        let event = back.push_frame("f", *width, *height, rgba, 9.0).unwrap();
        assert_eq!(json(&event)["outcome"], "duplicate");
        for spoilt in [
            "",
            "{}",
            "[]",
            &saved.replace("\"current\":0", "\"current\":7"),
        ] {
            assert!(LectureSlides::restore("", spoilt).is_err(), "{spoilt}");
        }
    }

    /// A frame as the same phone gives it once it stands on its end: taller, with more wall.
    fn on_end(width: u32, height: u32, rgba: &[u8]) -> (u32, u32, Vec<u8>) {
        let wall = &rgba[..width as usize * 4];
        let above = 300;
        let mut out = wall.repeat(above);
        out.extend_from_slice(rgba);
        let below = 1500 - above - height as usize;
        out.extend(wall.repeat(below));
        (width, 1500, out)
    }

    #[test]
    fn a_phone_turned_part_way_through_carries_on_with_the_same_slides() {
        let mut lecture = LectureSlides::new("").unwrap();
        let shots = frames(7);
        let mut outcomes = Vec::new();
        for (i, turned) in [(0, false), (1, false), (0, true), (5, true), (6, false)] {
            let (width, height, rgba) = &shots[i];
            let (width, height, rgba) = if turned {
                on_end(*width, *height, rgba)
            } else {
                (*width, *height, rgba.clone())
            };
            let at = outcomes.len() as f64;
            let event = lecture.push_frame("f", width, height, &rgba, at).unwrap();
            outcomes.push(json(&event)["outcome"].as_str().unwrap().to_owned());
        }
        assert_eq!(
            outcomes,
            ["pending", "new_slide", "duplicate", "pending", "new_slide"]
        );
    }

    #[test]
    fn settings_out_of_bounds_or_misspelt_are_refused() {
        let standard = serde_json::to_value(SlideConfig::default()).unwrap();
        let with = |change: &dyn Fn(&mut Value)| {
            let mut config = standard.clone();
            change(&mut config);
            LectureSlides::new(&config.to_string())
        };
        assert!(with(&|_| {}).is_ok());
        assert!(with(&|c| c["min_change"] = 90.into()).is_ok());
        for (change, says) in [
            (
                &(|c: &mut Value| c["same_above"] = 1.5.into()) as &dyn Fn(&mut Value),
                "same_above",
            ),
            (&|c| c["mark_above"] = 256.into(), "256"),
            (&|c| c["mark_above"] = (-1).into(), "-1"),
            (&|c| c["clearer_by"] = 1e300.into(), "clearer_by"),
            (&|c| c["same_abvoe"] = 0.5.into(), "same_abvoe"),
            (&|c| c["max_side"] = 640.into(), "max_side"),
        ] {
            let err = with(change).unwrap_err();
            assert!(err.contains(says), "{err}");
        }
        // every setting is needed, so a partial object is refused rather than half applied
        let err = LectureSlides::new("{\"same_above\":0.7}").unwrap_err();
        assert!(err.contains("missing field"), "{err}");
    }
}
