//! Finds the projected slide in a frame.
//!
//! From the back of a lecture hall the slide is a small, slightly turned part of what a phone
//! sees. Judged whole, two such frames look alike however different their slides are. The wall and
//! the edge of the projection are the same in both. So the slide is found first and drawn upright at
//! one size. How far away it is, how it is turned and which way the phone is held then make no
//! difference to what is compared.
//!
//! A projector lights its part of the wall. The slide is therefore a compact area brighter than what
//! is round it with four straight, sharp sides. The area is found roughly on a grid of cells. Each
//! side is then measured in strips to a fraction of a pixel. An error of two pixels on a small slide
//! moves its text enough to look like other text. In a lit room the background of a dark slide is no
//! brighter than the wall and its sides cannot be seen. It is then taken to be where the slide before
//! it was.
//!
//! Bright means the brightest colour of a pixel here. To the eye a blue title bar can be as dark
//! as the wall, though the projector plainly adds light there.

use super::frame::{Frame, dilate};
use serde::{Deserialize, Serialize};

/// The longer side of the frame the slide is first looked for in, in pixels.
const LOOK_SIDE: usize = 640;

/// How many pixels of that frame make a cell, each way.
const CELL: usize = 4;

/// The longer side of the frame the sides are measured in. A larger photo is shrunk to it first.
const MEASURE_SIDE: usize = 1920;

/// The strips each side is measured in. A strip of a turned side is short enough to stay sharp.
const STRIPS: usize = 16;

/// The strips that must agree on a side for it to count.
const AGREEING: usize = 8;

/// How much brighter than the wall an area must be to count as lit, in grey levels. All of them
/// are tried and the largest slide wins. The background of a dark slide stands out by a few levels
/// only. The higher ones are for a wall that is lit too.
const LIT: [f32; 5] = [7.0, 15.0, 32.0, 64.0, 110.0];

/// How much brighter than the wall a slide must be when it runs off the frame. A wall lit from one
/// side runs off it as well, though never this bright.
const CUT_OFF: f32 = 30.0;

/// The brightest part of a frame with a slide in it is at least this much brighter than the wall.
const LEAST: f32 = 12.0;

/// The share of its box a lit area must fill to be a slide. Light text on a dark slide fills far
/// less.
const SOLID: f32 = 0.6;

/// How wide a slide must be, as a share of the frame's longer side. The text of a smaller one is
/// too small to read. A laptop in the row in front is often that small.
const NARROWEST: f32 = 0.15;

/// How much of the slide is left out at each side when it is drawn, as a share of its size. It
/// keeps the wall out when a side is measured slightly wide.
const MARGIN: f32 = 0.008;

/// The corners of a slide in a frame: top left, top right, bottom right and bottom left. Each is a
/// share of the frame's width and height and holds for the same picture at any size.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Screen {
    pub corners: [(f32, f32); 4],
}

/// Which side of the slide a line is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Side {
    Top,
    Right,
    Bottom,
    Left,
}

const SIDES: [Side; 4] = [Side::Top, Side::Right, Side::Bottom, Side::Left];

impl Side {
    /// Whether the side runs down the frame rather than across it.
    fn upright(self) -> bool {
        matches!(self, Side::Left | Side::Right)
    }

    /// Which way the slide lies from the side: 1 for right or down and -1 for left or up.
    fn inward(self) -> f32 {
        if matches!(self, Side::Top | Side::Left) {
            1.0
        } else {
            -1.0
        }
    }
}

/// A side as a line: how far across the frame it is at a point along it. Along is x for the top
/// and the bottom and y for the left and the right.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Line {
    slope: f32,
    start: f32,
}

impl Line {
    fn level(at: f32) -> Line {
        Line {
            slope: 0.0,
            start: at,
        }
    }

    fn at(self, along: f32) -> f32 {
        self.slope * along + self.start
    }
}

fn median(values: &mut [f32]) -> f32 {
    values.sort_unstable_by(f32::total_cmp);
    values.get(values.len() / 2).copied().unwrap_or(0.0)
}

/// A box in cells: left, top, right and bottom, the last two one past the end.
type CellBox = (usize, usize, usize, usize);

/// A lit part of the frame.
struct Area {
    round: CellBox,
    /// The share of the box that is lit.
    full: f32,
}

/// The frame's brightness in cells.
struct Cells {
    cols: usize,
    rows: usize,
    means: Vec<f32>,
    /// How bright the wall is, taken from the edge of the frame.
    wall: f32,
    /// How bright the brightest part is, a lamp or a glint aside.
    white: f32,
}

impl Cells {
    fn of(frame: &Frame) -> Option<Cells> {
        let small = frame.shrunk_to(LOOK_SIDE);
        let (cols, rows) = (small.width / CELL, small.height / CELL);
        if cols < 16 || rows < 16 {
            return None;
        }
        let whole = (0, 0, small.width, small.height);
        let means = small.grid_means(&small.integral(), whole, cols, rows);
        let mut edge: Vec<f32> = (0..cols * rows)
            .filter(|i| {
                let (x, y) = (i % cols, i / cols);
                x < 2 || y < 2 || x + 2 >= cols || y + 2 >= rows
            })
            .map(|i| means[i])
            .collect();
        let wall = median(&mut edge);
        let mut sorted = means.clone();
        sorted.sort_unstable_by(f32::total_cmp);
        let white = sorted[sorted.len() * 199 / 200];
        // a frame the slide fills has no wall and a dark one has no slide
        (white - wall >= LEAST).then_some(Cells {
            cols,
            rows,
            means,
            wall,
            white,
        })
    }

    /// The large areas brighter than `level`, the largest first. Nearby parts are one area, as are
    /// lines of light text. A lamp is too small to count beside a slide.
    fn lit(&self, level: f32) -> Vec<Area> {
        let lit: Vec<bool> = self.means.iter().map(|m| *m > level).collect();
        let mut joined = dilate(&lit, self.cols, self.rows, 2);
        let mut areas: Vec<(usize, CellBox)> = Vec::new();
        for first in 0..joined.len() {
            if !joined[first] {
                continue;
            }
            let (mut size, mut found) = (0, (self.cols, self.rows, 0, 0));
            let mut next = vec![first];
            joined[first] = false;
            while let Some(i) = next.pop() {
                let (x, y) = (i % self.cols, i / self.cols);
                size += 1;
                if lit[i] {
                    found = (
                        found.0.min(x),
                        found.1.min(y),
                        found.2.max(x + 1),
                        found.3.max(y + 1),
                    );
                }
                let mut go = |to: usize| {
                    if joined[to] {
                        joined[to] = false;
                        next.push(to);
                    }
                };
                if x > 0 {
                    go(i - 1);
                }
                if x + 1 < self.cols {
                    go(i + 1);
                }
                if y > 0 {
                    go(i - self.cols);
                }
                if y + 1 < self.rows {
                    go(i + self.cols);
                }
            }
            areas.push((size, found));
        }
        areas.sort_unstable_by_key(|a| std::cmp::Reverse(a.0));
        let largest = areas.first().map_or(0, |a| a.0);
        areas
            .into_iter()
            .take_while(|a| a.0 * 4 >= largest || a.0 * 50 >= lit.len())
            .map(|(_, round)| {
                let inside = (round.1..round.3)
                    .flat_map(|y| (round.0..round.2).map(move |x| (x, y)))
                    .filter(|(x, y)| lit[y * self.cols + x])
                    .count();
                let size = (round.2 - round.0) * (round.3 - round.1);
                Area {
                    round,
                    full: inside as f32 / size as f32,
                }
            })
            .collect()
    }

    /// Whether there is light text away from `screen`. There is once the phone has moved on a dark
    /// slide, whose sides cannot show where it went.
    fn text_off(&self, screen: &Screen) -> bool {
        let (cols, rows) = (self.cols as f32, self.rows as f32);
        let xs = screen.corners.map(|c| c.0 * cols);
        let ys = screen.corners.map(|c| c.1 * rows);
        let low = |v: [f32; 4]| v.into_iter().fold(f32::MAX, f32::min) - 3.0;
        let high = |v: [f32; 4]| v.into_iter().fold(f32::MIN, f32::max) + 3.0;
        let bright = (self.wall + self.white) / 2.0;
        self.lit(bright).iter().any(|area| {
            let (left, top, right, bottom) = area.round;
            area.full < SOLID
                && ((left as f32) < low(xs)
                    || (top as f32) < low(ys)
                    || right as f32 > high(xs)
                    || bottom as f32 > high(ys))
        })
    }
}

/// What counts as finding a side. The first two say how far it is looked for either way of where it is
/// thought to be, in pixels.
struct Reach {
    outward: usize,
    inward: usize,
    /// The smallest step in brightness that is an edge.
    step: f32,
    /// How bright the slide's side of the edge must be. Only a step up to it counts then and the
    /// outermost one is taken, which keeps a title bar darker than the rest inside. With no level
    /// the step nearest to the guess is taken, up or down.
    above: Option<f32>,
}

/// Measures one side of the slide. `span` is the part of the side to look along. Gives nothing
/// when too few strips agree.
fn measure_side(
    frame: &Frame,
    side: Side,
    guess: Line,
    span: (f32, f32),
    reach: &Reach,
) -> Option<Line> {
    let (along_end, across_end) = if side.upright() {
        (frame.height, frame.width)
    } else {
        (frame.width, frame.height)
    };
    // how far apart the two brightnesses either side of an edge are taken
    let wide = (frame.width.max(frame.height) / 400).max(2);
    let strip = (span.1 - span.0) / STRIPS as f32;
    let mut points = Vec::with_capacity(STRIPS);
    for i in 0..STRIPS {
        let from = span.0 + strip * i as f32;
        let samples = (strip as usize).clamp(1, 48);
        let mut profile = Vec::with_capacity(reach.outward + reach.inward + 1);
        for t in 0..=reach.outward + reach.inward {
            let (mut sum, mut count) = (0.0, 0);
            for s in 0..samples {
                let along = from + strip * (s as f32 + 0.5) / samples as f32;
                // a pixel's brightness stands for its middle, half a pixel in
                let across =
                    guess.at(along) + side.inward() * (t as f32 - reach.outward as f32) - 0.5;
                if along < 0.0
                    || across < 0.0
                    || along >= along_end as f32
                    || across >= (across_end - 1) as f32
                {
                    continue;
                }
                let (along, near) = (along as usize, across as usize);
                let value = |across: usize| {
                    f32::from(if side.upright() {
                        frame.at(across, along)
                    } else {
                        frame.at(along, across)
                    })
                };
                // read between two pixels. Otherwise every sample would be out by the same part of one
                let part = across - near as f32;
                sum += value(near) * (1.0 - part) + value(near + 1) * part;
                count += 1;
            }
            // a strip that runs off the frame says nothing there
            profile.push((count * 2 > samples).then_some(sum / count as f32));
        }
        if let Some(t) = edge_in(&profile, wide, reach) {
            let along = from + strip / 2.0;
            let across = guess.at(along) + side.inward() * (t - reach.outward as f32);
            points.push((along, across));
        }
    }
    fit(&points, wide as f32)
}

/// Where the edge crosses a profile, in samples from its start.
fn edge_in(profile: &[Option<f32>], wide: usize, reach: &Reach) -> Option<f32> {
    let mean = |from: usize, to: usize| -> Option<f32> {
        let part = profile.get(from..to)?;
        let sum: Option<f32> = part.iter().copied().sum();
        Some(sum? / part.len() as f32)
    };
    let steps: Vec<f32> = (0..profile.len())
        .map(|t| {
            let before = t.checked_sub(wide).and_then(|from| mean(from, t));
            match (before, mean(t, t + wide), reach.above) {
                (Some(a), Some(b), Some(level)) if b > level => b - a,
                (Some(a), Some(b), None) => (b - a).abs(),
                _ => 0.0,
            }
        })
        .collect();
    let peak = |t: usize| {
        let near = &steps[t.saturating_sub(wide)..(t + wide + 1).min(steps.len())];
        steps[t] >= reach.step && near.iter().all(|s| *s <= steps[t])
    };
    let mut peaks = (0..steps.len()).filter(|t| peak(*t));
    let t = if reach.above.is_some() {
        peaks.next()?
    } else {
        peaks.min_by_key(|t| t.abs_diff(reach.outward))?
    };
    // the edge is where the brightness is half way between the two sides of it
    let (before, after) = (mean(t - wide, t)?, mean(t, t + wide)?);
    let half = (before + after) / 2.0;
    let mut nearest: Option<f32> = None;
    for i in t - wide..(t + wide).min(profile.len() - 1) {
        let (Some(a), Some(b)) = (profile[i], profile[i + 1]) else {
            continue;
        };
        if a != b && (a - half) * (b - half) <= 0.0 {
            let at = i as f32 + (half - a) / (b - a);
            if nearest.is_none_or(|n| (at - t as f32).abs() < (n - t as f32).abs()) {
                nearest = Some(at);
            }
        }
    }
    nearest
}

/// The straight line most of the points lie on. A head in front of a corner or a picture that runs
/// to the slide's edge spoils some strips. The line is taken from the middle of all the slopes
/// between two points and only then from the points near it.
fn fit(points: &[(f32, f32)], near: f32) -> Option<Line> {
    if points.len() < AGREEING {
        return None;
    }
    let mut slopes = Vec::new();
    for (i, a) in points.iter().enumerate() {
        for b in &points[i + 1..] {
            slopes.push((b.1 - a.1) / (b.0 - a.0));
        }
    }
    let slope = median(&mut slopes);
    let mut starts: Vec<f32> = points.iter().map(|p| p.1 - slope * p.0).collect();
    let rough = Line {
        slope,
        start: median(&mut starts),
    };
    let close: Vec<(f32, f32)> = points
        .iter()
        .copied()
        .filter(|p| (p.1 - rough.at(p.0)).abs() <= near)
        .collect();
    if close.len() < AGREEING {
        return None;
    }
    let n = close.len() as f32;
    let (mx, my) = (
        close.iter().map(|p| p.0).sum::<f32>() / n,
        close.iter().map(|p| p.1).sum::<f32>() / n,
    );
    let (mut covers, mut varies) = (0.0, 0.0);
    for p in &close {
        covers += (p.0 - mx) * (p.1 - my);
        varies += (p.0 - mx) * (p.0 - mx);
    }
    let slope = covers / varies;
    slope.is_finite().then_some(Line {
        slope,
        start: my - slope * mx,
    })
}

/// Where a line across the frame meets one down it.
fn meet(across: Line, down: Line) -> (f32, f32) {
    let x = (down.slope * across.start + down.start) / (1.0 - down.slope * across.slope);
    (x, across.at(x))
}

/// The four sides of a slide in pixels, in the order of [`SIDES`].
#[derive(Debug, Clone, Copy)]
struct Outline([Line; 4]);

impl Outline {
    fn of(screen: &Screen, frame: &Frame) -> Option<Outline> {
        let c = screen
            .corners
            .map(|(x, y)| (x * frame.width as f32, y * frame.height as f32));
        let line = |a: (f32, f32), b: (f32, f32)| {
            let slope = (b.1 - a.1) / (b.0 - a.0);
            slope.is_finite().then_some(Line {
                slope,
                start: a.1 - slope * a.0,
            })
        };
        let turned = |p: (f32, f32)| (p.1, p.0);
        Some(Outline([
            line(c[0], c[1])?,
            line(turned(c[1]), turned(c[2]))?,
            line(c[3], c[2])?,
            line(turned(c[0]), turned(c[3]))?,
        ]))
    }

    fn corners(&self) -> [(f32, f32); 4] {
        let [top, right, bottom, left] = self.0;
        [
            meet(top, left),
            meet(top, right),
            meet(bottom, right),
            meet(bottom, left),
        ]
    }

    /// The part of a side between its corners, less a little at each end where the next side is.
    fn span(&self, side: Side) -> (f32, f32) {
        let c = self.corners();
        let (a, b) = match side {
            Side::Top => (c[0].0, c[1].0),
            Side::Right => (c[1].1, c[2].1),
            Side::Bottom => (c[3].0, c[2].0),
            Side::Left => (c[0].1, c[3].1),
        };
        let trim = (b - a) * 0.05;
        (a + trim, b - trim)
    }

    /// The slide these sides make. Gives nothing when they make none.
    fn screen(&self, frame: &Frame) -> Option<Screen> {
        let (width, height) = (frame.width as f32, frame.height as f32);
        let c = self.corners();
        let across = [c[1].0 - c[0].0, c[2].0 - c[3].0];
        let down = [c[3].1 - c[0].1, c[2].1 - c[1].1];
        let long = width.max(height);
        // a slide seen from the side narrows towards its far end, though never by half
        let even = |s: [f32; 2]| s[0] > 0.0 && s[1] > 0.0 && s[0] < 2.0 * s[1] && s[1] < 2.0 * s[0];
        let inside = c.iter().all(|(x, y)| {
            (-0.02 * width..=1.02 * width).contains(x)
                && (-0.02 * height..=1.02 * height).contains(y)
        });
        let shape = (across[0] + across[1]) / (down[0] + down[1]);
        (inside
            && even(across)
            && even(down)
            && across[0].min(across[1]) >= NARROWEST * long
            && down[0].min(down[1]) >= 0.5 * NARROWEST * long
            && (0.5..=4.0).contains(&shape))
        .then(|| Screen {
            corners: c.map(|(x, y)| (x / width, y / height)),
        })
    }
}

/// Measures the four sides of the slide that fills an area `lit` grey levels brighter than the
/// wall.
fn measure_area(frame: &Frame, cells: &Cells, round: CellBox, lit: f32) -> Option<Screen> {
    let (left, top, right, bottom) = round;
    let (wide, high) = (right - left, bottom - top);
    // a title bar on its own is far too flat to be a slide
    if wide < 12 || high < 8 || wide > 4 * high || high > 2 * wide {
        return None;
    }
    let ends = [
        top == 0,
        right == cells.cols,
        bottom == cells.rows,
        left == 0,
    ];
    if lit < CUT_OFF && ends.contains(&true) {
        return None;
    }
    let cell = (
        frame.width as f32 / cells.cols as f32,
        frame.height as f32 / cells.rows as f32,
    );
    let mut found = Outline([
        Line::level(top as f32 * cell.1),
        Line::level(right as f32 * cell.0),
        Line::level(bottom as f32 * cell.1),
        Line::level(left as f32 * cell.0),
    ]);
    // the first look is wide enough for a turned slide, the second is close
    for close in [false, true] {
        let from = found;
        for (i, side) in SIDES.into_iter().enumerate() {
            // a slide cut off by the frame ends where the frame does
            if ends[i] {
                continue;
            }
            let span = from.span(side);
            let size = if side.upright() { cell.0 } else { cell.1 };
            let far = if close {
                2.0 * size
            } else {
                3.0 * size + 0.08 * (span.1 - span.0)
            } as usize;
            let reach = Reach {
                outward: far,
                inward: far,
                step: 0.35 * lit,
                // light falls off towards the corners of a slide and less will do at its sides
                above: Some(cells.wall + 0.6 * lit),
            };
            found.0[i] = measure_side(frame, side, from.0[i], span, &reach)?;
        }
    }
    found.screen(frame)
}

/// Looks for the slide with nothing known about where it is.
fn search(frame: &Frame, cells: &Cells) -> Option<Screen> {
    let mut found: Vec<(CellBox, Screen)> = Vec::new();
    for lit in LIT {
        let areas = cells.lit(cells.wall + lit);
        // light text beside something solid may be a dark slide and then the solid part is no slide
        if areas.iter().any(|a| a.full < SOLID) {
            continue;
        }
        for Area { round, .. } in areas {
            // a slide with sharp sides fills the same box however bright it has to be
            if found.iter().any(|(b, _)| alike(*b, round)) {
                break;
            }
            if let Some(screen) = measure_area(frame, cells, round, lit) {
                found.push((round, screen));
                break;
            }
        }
    }
    // a neighbour's laptop is lit as well, though it is smaller than the slide
    found
        .into_iter()
        .map(|(_, screen)| screen)
        .max_by(|a, b| a.size().total_cmp(&b.size()))
}

/// Whether two boxes are the same to a cell.
fn alike(a: CellBox, b: CellBox) -> bool {
    [(a.0, b.0), (a.1, b.1), (a.2, b.2), (a.3, b.3)]
        .iter()
        .all(|(a, b)| a.abs_diff(*b) <= 1)
}

/// Measures the slide again where it was. A side that no longer shows is taken to be where it was,
/// though at least three must show.
fn follow(frame: &Frame, last: &Screen) -> Option<Screen> {
    let from = Outline::of(last, frame)?;
    let far = (frame.width.max(frame.height) / 64).max(4);
    let reach = Reach {
        outward: far,
        inward: far,
        step: 4.0,
        above: None,
    };
    let (mut found, mut seen) = (from, 0);
    for (i, side) in SIDES.into_iter().enumerate() {
        if let Some(line) = measure_side(frame, side, from.0[i], from.span(side), &reach) {
            found.0[i] = line;
            seen += 1;
        }
    }
    if seen < 3 {
        return None;
    }
    found.screen(frame)
}

/// Whether `part` is a lit part of the slide at `whole` rather than a slide of its own: it lies
/// inside and two of its corners are the slide's.
fn part_of(part: &Screen, whole: &Screen) -> bool {
    let near = |a: f32, b: f32| (a - b).abs() <= 0.02;
    let shared = part
        .corners
        .iter()
        .zip(&whole.corners)
        .filter(|(a, b)| near(a.0, b.0) && near(a.1, b.1))
        .count();
    let [tl, tr, br, bl] = part.corners;
    let [wtl, wtr, wbr, wbl] = whole.corners;
    let inside = tl.0 >= wtl.0 - 0.02
        && tl.1 >= wtl.1 - 0.02
        && tr.0 <= wtr.0 + 0.02
        && tr.1 >= wtr.1 - 0.02
        && br.0 <= wbr.0 + 0.02
        && br.1 <= wbr.1 + 0.02
        && bl.0 >= wbl.0 - 0.02
        && bl.1 <= wbl.1 + 0.02;
    inside && (2..4).contains(&shared)
}

/// Finds the slide in a frame that holds the brightest colour of each pixel. `last` is where it was
/// in the frame before, when that frame had the same size. Gives nothing when the slide fills the
/// frame or cannot be told from the wall, which leaves the whole frame to judge.
pub fn find(frame: &Frame, last: Option<&Screen>) -> Option<Screen> {
    let frame = &frame.shrunk_to(MEASURE_SIDE);
    let cells = Cells::of(frame)?;
    let again = |last: &Screen| follow(frame, last).unwrap_or(*last);
    match (search(frame, &cells), last) {
        (Some(found), Some(last)) if part_of(&found, last) => Some(again(last)),
        (Some(found), _) => Some(found),
        // a dark slide shows few sides and is taken to be where the slide before it was
        (None, last) => last.filter(|l| !cells.text_off(l)).map(again),
    }
}

impl Screen {
    /// The whole of a frame.
    pub const WHOLE: Screen = Screen {
        corners: [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
    };

    /// The slide drawn upright at the given size.
    pub fn upright(&self, frame: &Frame, width: usize, height: usize) -> Frame {
        // drawn from a frame no more than twice the size asked for, which makes every pixel of it count
        let long = |a: (f32, f32), b: (f32, f32)| {
            let (x, y) = (
                (b.0 - a.0) * frame.width as f32,
                (b.1 - a.1) * frame.height as f32,
            );
            (x * x + y * y).sqrt()
        };
        let c = &self.corners;
        let across = long(c[0], c[1]).max(long(c[3], c[2])) / width as f32;
        let down = long(c[0], c[3]).max(long(c[1], c[2])) / height as f32;
        let factor = (across.min(down) as usize).max(1);
        let source = frame.shrunk_by(factor);
        // the shrunk frame may have lost a last part row or column. The corners go by the whole one
        let [p0, p1, p2, p3] = self.corners.map(|(x, y)| {
            (
                x * frame.width as f32 / factor as f32,
                y * frame.height as f32 / factor as f32,
            )
        });
        // the projection that carries the corners of a square to the corners of the slide
        let (d1, d2) = ((p1.0 - p2.0, p1.1 - p2.1), (p3.0 - p2.0, p3.1 - p2.1));
        let d3 = (p0.0 - p1.0 + p2.0 - p3.0, p0.1 - p1.1 + p2.1 - p3.1);
        let det = d1.0 * d2.1 - d2.0 * d1.1;
        let (g, h) = if det.abs() > f32::EPSILON {
            (
                (d3.0 * d2.1 - d2.0 * d3.1) / det,
                (d1.0 * d3.1 - d3.0 * d1.1) / det,
            )
        } else {
            (0.0, 0.0)
        };
        let (a, b) = (p1.0 - p0.0 + g * p1.0, p3.0 - p0.0 + h * p3.0);
        let (d, e) = (p1.1 - p0.1 + g * p1.1, p3.1 - p0.1 + h * p3.1);
        let place =
            |i: usize, n: usize| MARGIN + (1.0 - 2.0 * MARGIN) * (i as f32 + 0.5) / n as f32;
        let (right, bottom) = ((source.width - 1) as f32, (source.height - 1) as f32);
        let mut pixels = Vec::with_capacity(width * height);
        for row in 0..height {
            let v = place(row, height);
            for col in 0..width {
                let u = place(col, width);
                let w = g * u + h * v + 1.0;
                // a pixel's brightness stands for its middle, half a pixel in
                let x = ((a * u + b * v + p0.0) / w - 0.5).clamp(0.0, right);
                let y = ((d * u + e * v + p0.1) / w - 0.5).clamp(0.0, bottom);
                let (x0, y0) = (x as usize, y as usize);
                let (x1, y1) = (
                    (x0 + 1).min(source.width - 1),
                    (y0 + 1).min(source.height - 1),
                );
                let (fx, fy) = (x - x0 as f32, y - y0 as f32);
                let at = |x: usize, y: usize| f32::from(source.at(x, y));
                let above = at(x0, y0) * (1.0 - fx) + at(x1, y0) * fx;
                let below = at(x0, y1) * (1.0 - fx) + at(x1, y1) * fx;
                pixels.push((above * (1.0 - fy) + below * fy + 0.5) as u8);
            }
        }
        Frame::new(width, height, pixels)
    }

    /// How much of the frame's width the slide takes, from 0 to 1.
    pub fn width(&self) -> f32 {
        let c = &self.corners;
        ((c[1].0 - c[0].0) + (c[2].0 - c[3].0)) / 2.0
    }

    /// How much of the frame the slide takes, from 0 to 1.
    fn size(&self) -> f32 {
        let c = &self.corners;
        self.width() * ((c[3].1 - c[0].1) + (c[2].1 - c[1].1)) / 2.0
    }
}

#[cfg(test)]
mod tests {
    use super::super::projector::{Corners, Phone, STRAIGHT, dark, light, text};
    use super::*;

    fn grey(rgba: &[u8], phone: &Phone) -> Frame {
        Frame::from_rgba(phone.width, phone.height, rgba).unwrap()
    }

    fn found(rgba: &[u8], phone: &Phone, last: Option<&Screen>) -> Option<Screen> {
        find(
            &Frame::light_from_rgba(phone.width, phone.height, rgba),
            last,
        )
    }

    /// How far the furthest corner is from where it should be, in pixels.
    fn error(screen: &Screen, corners: &Corners, phone: &Phone) -> f32 {
        screen
            .corners
            .iter()
            .zip(corners)
            .map(|(a, b)| {
                let (dx, dy) = (
                    a.0 * phone.width as f32 - b.0,
                    a.1 * phone.height as f32 - b.1,
                );
                dx.abs().max(dy.abs())
            })
            .fold(0.0, f32::max)
    }

    const PHONES: [(&str, Phone); 6] = [
        ("straight", STRAIGHT),
        (
            "far away",
            Phone {
                share: 0.25,
                at: (0.4, 0.35),
                ..STRAIGHT
            },
        ),
        (
            "turned",
            Phone {
                turned: 5.0,
                ..STRAIGHT
            },
        ),
        (
            "from the side",
            Phone {
                aside: 0.35,
                turned: -2.0,
                share: 0.5,
                ..STRAIGHT
            },
        ),
        (
            "upright",
            Phone {
                width: 360,
                height: 640,
                share: 0.9,
                ..STRAIGHT
            },
        ),
        (
            "close",
            Phone {
                share: 0.9,
                at: (0.5, 0.48),
                ..STRAIGHT
            },
        ),
    ];

    #[test]
    fn a_slide_is_found_to_about_a_pixel_however_the_phone_is_held() {
        for (name, phone) in PHONES {
            for (kind, (rgba, corners)) in [
                ("light", phone.sees(|_, _| 40.0, light(1, 5))),
                ("dark", phone.sees(|_, _| 38.0, dark(1, 5, 52.0))),
            ] {
                let screen = found(&rgba, &phone, None)
                    .unwrap_or_else(|| panic!("no {kind} slide found {name}"));
                let off = error(&screen, &corners, &phone);
                assert!(off < 1.2, "{kind} {name}: {off} pixels out");
            }
        }
    }

    #[test]
    fn a_slide_drawn_upright_looks_the_same_from_every_seat() {
        let whole = Phone {
            width: 320,
            height: 180,
            share: 1.0,
            at: (0.5, 0.5),
            ..STRAIGHT
        };
        // a line of text is wide enough here to be seen from the back
        let slide = |u: f32, v: f32| {
            if (0.3..0.4).contains(&v) && (0.1..0.7).contains(&u) || (u - 0.8).hypot(v - 0.7) < 0.1
            {
                [40.0; 3]
            } else {
                [240.0; 3]
            }
        };
        let expected = grey(&whole.sees(|_, _| 0.0, slide).0, &whole);
        for (name, phone) in PHONES {
            let (rgba, _) = phone.sees(|_, _| 40.0, slide);
            let screen = found(&rgba, &phone, None).unwrap();
            let view = screen.upright(&grey(&rgba, &phone), 320, 180);
            let off = view
                .pixels
                .iter()
                .zip(&expected.pixels)
                .filter(|(a, b)| a.abs_diff(**b) > 60)
                .count();
            // the edges of the shapes are softer from further away and nothing else differs
            assert!(off < 320 * 180 / 50, "{name}: {off} pixels differ");
        }
    }

    #[test]
    fn a_blue_title_bar_is_part_of_the_slide_though_it_is_as_dark_as_the_wall() {
        let slide = |u: f32, v: f32| match v {
            v if v < 0.15 => [40.0, 75.0, 150.0],
            _ => light(2, 6)(u, v),
        };
        let (rgba, corners) = STRAIGHT.sees(|_, _| 73.0, slide);
        let bar = grey(&rgba, &STRAIGHT).at(320, 70);
        assert!(
            bar.abs_diff(73) < 6,
            "{bar}: the bar is as dark as the wall"
        );
        let screen = found(&rgba, &STRAIGHT, None).unwrap();
        assert!(error(&screen, &corners, &STRAIGHT) < 1.2);
    }

    #[test]
    fn a_dark_slide_in_a_lit_room_is_taken_to_be_where_the_last_slide_was() {
        let wall = |_: f32, _: f32| 90.0;
        let (rgba, corners) = STRAIGHT.sees(wall, light(1, 4));
        let last = found(&rgba, &STRAIGHT, None).unwrap();
        assert!(error(&last, &corners, &STRAIGHT) < 1.2);
        // the room is as bright as the background of the slide and only its text shows
        let (rgba, _) = STRAIGHT.sees(wall, dark(3, 5, 90.0));
        assert_eq!(found(&rgba, &STRAIGHT, None), None);
        assert_eq!(found(&rgba, &STRAIGHT, Some(&last)), Some(last));
        // once the phone has moved, the text is somewhere the slide was not
        let moved = Phone {
            at: (0.75, 0.7),
            share: 0.4,
            ..STRAIGHT
        };
        let (rgba, _) = moved.sees(wall, dark(3, 5, 90.0));
        assert_eq!(found(&rgba, &moved, Some(&last)), None);
    }

    #[test]
    fn a_picture_on_a_dark_slide_is_not_a_slide_of_its_own() {
        let wall = |_: f32, _: f32| 90.0;
        let (rgba, corners) = STRAIGHT.sees(wall, light(1, 4));
        let last = found(&rgba, &STRAIGHT, None).unwrap();
        // a white picture fills the left half and the rest is as dark as the wall
        let half = |u: f32, _: f32| if u < 0.5 { [240.0; 3] } else { [90.0; 3] };
        let (rgba, _) = STRAIGHT.sees(wall, half);
        let alone = found(&rgba, &STRAIGHT, None).unwrap();
        assert!(alone.width() < 0.35, "on its own it could be a slide");
        let screen = found(&rgba, &STRAIGHT, Some(&last)).unwrap();
        assert!(error(&screen, &corners, &STRAIGHT) < 1.5);
    }

    #[test]
    fn a_slide_that_runs_off_the_picture_ends_where_the_picture_does() {
        let phone = Phone {
            share: 1.0,
            at: (0.6, 0.6),
            ..STRAIGHT
        };
        let (rgba, corners) = phone.sees(|_, _| 40.0, light(1, 6));
        let screen = found(&rgba, &phone, None).unwrap();
        let [left, top] = [corners[0].0 / 640.0, corners[0].1 / 360.0];
        let expected = [(left, top), (1.0, top), (1.0, 1.0), (left, 1.0)];
        for (a, b) in screen.corners.iter().zip(&expected) {
            assert!(
                (a.0 - b.0).abs() < 0.004 && (a.1 - b.1).abs() < 0.004,
                "{:?} is not {expected:?}",
                screen.corners
            );
        }
    }

    #[test]
    fn a_wall_lit_from_one_side_does_not_stretch_a_dark_slide_to_the_edge_of_the_picture() {
        let lit = |x: f32, y: f32| x > 0.75 || (y > 0.7 && x > 0.5);
        let wall = |x: f32, y: f32| if lit(x, y) { 46.0 } else { 36.0 };
        let (rgba, corners) = STRAIGHT.sees(wall, dark(1, 5, 52.0));
        if let Some(screen) = found(&rgba, &STRAIGHT, None) {
            let off = error(&screen, &corners, &STRAIGHT);
            assert!(off < 1.2, "{off} pixels out");
        }
    }

    #[test]
    fn what_is_no_slide_is_not_taken_for_one() {
        let room = |thing: &dyn Fn(f32, f32) -> Option<f32>| {
            let phone = Phone {
                share: 0.0001,
                ..STRAIGHT
            };
            let wall = |x: f32, y: f32| thing(x, y).unwrap_or(40.0);
            found(&phone.sees(wall, |_, _| [40.0; 3]).0, &phone, None)
        };
        let within =
            |x: f32, y: f32, l: f32, t: f32, r: f32, b: f32| x > l && x < r && y > t && y < b;
        assert_eq!(room(&|_, _| None), None, "a bare wall");
        assert_eq!(
            room(&|x, _| Some(30.0 + 60.0 * x)),
            None,
            "a wall lit from one side"
        );
        assert_eq!(
            room(&|x, y| within(x, y, 0.1, 0.7, 0.22, 0.85).then_some(220.0)),
            None,
            "a laptop in the row in front"
        );
        assert_eq!(
            room(&|x, y| within(x, y, 0.02, 0.05, 0.12, 0.7).then_some(230.0)),
            None,
            "a tall window"
        );
        assert_eq!(
            room(&|x, y| text(x, y, 1, 6).then_some(230.0)),
            None,
            "text with no slide round it"
        );
        // a slide that fills the picture has no wall round it to be found against
        let filled = Phone {
            share: 1.2,
            at: (0.5, 0.5),
            ..STRAIGHT
        };
        let (rgba, _) = filled.sees(|_, _| 40.0, light(1, 6));
        assert_eq!(found(&rgba, &filled, None), None);
    }

    #[test]
    fn a_laptop_beside_the_slide_does_not_take_its_place() {
        let wall = |x: f32, y: f32| {
            if x < 0.17 && y > 0.8 { 235.0 } else { 40.0 }
        };
        for slide in [light(1, 5)(0.0, 0.0), dark(1, 5, 52.0)(0.0, 0.0)] {
            let (rgba, corners) = STRAIGHT.sees(wall, |_, _| slide);
            let screen = found(&rgba, &STRAIGHT, None).unwrap();
            assert!(error(&screen, &corners, &STRAIGHT) < 1.2);
        }
    }
}
