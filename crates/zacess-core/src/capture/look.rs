//! What a slide looks like, small enough to keep for every slide of a lecture.
//!
//! The slide is averaged into cells. A cell that stands out from the cells next to it is a mark: a
//! part of a line of text, of a drawing or of a picture. The inside of a title bar is plain and holds
//! no marks, which keeps the template a lecturer uses for every slide from counting for much.
//!
//! Two looks are compared in small blocks. What matters is which of the earlier marks are still
//! there, since a step adds to a slide and another slide takes its place. From a distance any two
//! lines of text look alike: dark bands at the same height. A block of text is therefore compared by
//! how it varies along its lines, where the bands cancel out and the words are left. Only the cells
//! round the earlier marks are compared. What was added beside them then changes nothing.

use super::frame::Frame;
use serde::{Deserialize, Serialize};

/// How many cells wide and high a look is.
const WIDTH: usize = 160;
const HEIGHT: usize = 120;

/// The pixels of a slide that make a cell, each way.
const CELL: usize = 4;

/// The size a slide is drawn at to be looked at, in pixels.
pub const VIEW: (usize, usize) = (WIDTH * CELL, HEIGHT * CELL);

/// How many cells wide and high a block is. A block is about two lines of small text high.
const BLOCK: i64 = 8;

/// How far round a cell the cells it is held against reach.
const ROUND: usize = 2;

/// The furthest two looks are moved to line them up, in cells.
const FURTHEST: i64 = 8;

/// A block with fewer marks than this is empty.
const FEW: usize = 3;

/// How many times as strong marks may become and still be the same ones. A lecturer may grey out
/// the earlier lines of a slide.
const STRONGER: f32 = 5.0;

/// How much a block must vary along its lines to be text, in grey levels and as a share of its
/// marks. The edge of a title bar or a ruled line varies less and goes by its level. A slide seen
/// at a slight angle has small stairs in such an edge, which are elsewhere from the next seat.
const VARIES: f32 = 6.0;
const VARIES_SHARE: f32 = 0.1;

/// How far from an earlier mark a later one must be to be new, in cells. A soft focus spreads marks.
const BESIDE: i64 = 2;

/// A slide in cells, row by row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Look {
    /// How bright each cell is.
    cells: Vec<u8>,
    /// How much brighter or darker it is than the cells round it.
    marks: Vec<i8>,
    /// Whether this is a whole frame rather than a slide cut out of one.
    whole: bool,
}

/// How a later look differs from an earlier one, in marks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Difference {
    /// The earlier look's marks that are no longer there.
    pub gone: usize,
    /// The later look's marks that were not there before.
    pub added: usize,
}

impl Difference {
    pub fn changed(&self) -> usize {
        self.gone + self.added
    }
}

/// Sums for a correlation.
#[derive(Default, Clone, Copy)]
struct Sums {
    both: f32,
    a: f32,
    b: f32,
}

impl Sums {
    fn add(&mut self, p: f32, q: f32) {
        self.both += p * q;
        self.a += p * p;
        self.b += q * q;
    }

    /// From 0 to 1, where marks that became far stronger or weaker count as other ones.
    fn alike(&self) -> f32 {
        let far = STRONGER * STRONGER;
        if self.both <= 0.0 || self.a >= far * self.b || self.b >= far * self.a {
            return 0.0;
        }
        self.both / (self.a * self.b).sqrt()
    }
}

impl Look {
    /// The look of a slide drawn at [`VIEW`]. `whole` says that no slide was found and this is all
    /// of the frame, which moves whenever the phone does.
    pub fn of(view: &Frame, whole: bool) -> Look {
        assert_eq!((view.width, view.height), VIEW, "a look needs a full view");
        Look::from_cells(view.shrunk_by(CELL), whole)
    }

    fn from_cells(small: Frame, whole: bool) -> Look {
        let sums = small.integral();
        let stride = WIDTH + 1;
        let marks = (0..WIDTH * HEIGHT)
            .map(|i| {
                let (x, y) = (i % WIDTH, i / WIDTH);
                let (left, right) = (x.saturating_sub(ROUND), (x + ROUND + 1).min(WIDTH));
                let (top, bottom) = (y.saturating_sub(ROUND), (y + ROUND + 1).min(HEIGHT));
                let sum = sums[bottom * stride + right] + sums[top * stride + left]
                    - sums[top * stride + right]
                    - sums[bottom * stride + left];
                let round = sum as f32 / ((right - left) * (bottom - top)) as f32;
                (f32::from(small.at(x, y)) - round)
                    .round()
                    .clamp(-127.0, 127.0) as i8
            })
            .collect();
        Look {
            cells: small.pixels,
            marks,
            whole,
        }
    }

    /// The look as bytes for an app to keep: whether it is a whole frame, then every cell.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(1 + self.cells.len());
        bytes.push(u8::from(self.whole));
        bytes.extend_from_slice(&self.cells);
        bytes
    }

    /// Reads back what [`Look::to_bytes`] gave. Gives nothing for anything else.
    pub fn from_bytes(bytes: &[u8]) -> Option<Look> {
        let (whole, cells) = bytes.split_first()?;
        if *whole > 1 || cells.len() != WIDTH * HEIGHT {
            return None;
        }
        let small = Frame::new(WIDTH, HEIGHT, cells.to_vec());
        Some(Look::from_cells(small, *whole == 1))
    }

    fn at(&self, x: i64, y: i64) -> i32 {
        if x < 0 || y < 0 || x >= WIDTH as i64 || y >= HEIGHT as i64 {
            return 0;
        }
        i32::from(self.marks[y as usize * WIDTH + x as usize])
    }

    fn bright(&self, x: i64, y: i64) -> f32 {
        let (x, y) = (
            x.clamp(0, WIDTH as i64 - 1) as usize,
            y.clamp(0, HEIGHT as i64 - 1) as usize,
        );
        f32::from(self.cells[y * WIDTH + x])
    }

    fn is_mark(&self, x: i64, y: i64, above: i32) -> bool {
        self.at(x, y).abs() > above
    }

    /// Whether there is a mark within `reach` cells.
    fn near(&self, x: i64, y: i64, above: i32, reach: i64) -> bool {
        (-reach..=reach).any(|v| (-reach..=reach).any(|u| self.is_mark(x + u, y + v, above)))
    }

    /// How many cells are marks: brighter or darker than those round them by more than `above`.
    pub fn marks(&self, above: i32) -> usize {
        self.marks
            .iter()
            .filter(|m| i32::from(**m).abs() > above)
            .count()
    }

    /// Compares this look with a later one. A cell is a mark when it differs from those round it by
    /// more than `mark` grey levels. The marks of a block are still there when they correlate at
    /// least as well as `same`, from 0 to 1. It stops once `enough` marks have changed.
    pub fn compare(&self, later: &Look, mark: i32, same: f32, enough: usize) -> Difference {
        let (sx, sy) = self.shift_to(later);
        let mut found = Difference { gone: 0, added: 0 };
        let mut round = Vec::with_capacity((BLOCK * BLOCK) as usize);
        for top in (0..HEIGHT as i64).step_by(BLOCK as usize) {
            for left in (0..WIDTH as i64).step_by(BLOCK as usize) {
                if found.changed() >= enough {
                    return found;
                }
                let block = || {
                    (top..top + BLOCK).flat_map(move |y| (left..left + BLOCK).map(move |x| (x, y)))
                };
                let before = block().filter(|(x, y)| self.is_mark(*x, *y, mark)).count();
                let after = block()
                    .filter(|(x, y)| later.is_mark(x + sx, y + sy, mark))
                    .count();
                if before < FEW && after < FEW {
                    continue;
                }
                let mut to = (sx, sy);
                if before >= FEW {
                    round.clear();
                    round.extend(block().filter(|(x, y)| self.near(*x, *y, mark, 1)));
                    let Some(place) = self.still_there(later, &round, to, same) else {
                        found.gone += before;
                        found.added += after;
                        continue;
                    };
                    to = place;
                }
                found.added += block()
                    .filter(|(x, y)| {
                        later.is_mark(x + to.0, y + to.1, mark) && !self.near(*x, *y, mark, BESIDE)
                    })
                    .count();
            }
        }
        found
    }

    /// Where the marks in these cells are in a later look. Gives nothing when they are gone. A slide
    /// measured a little wide in one of the two is a cell out at its far end.
    fn still_there(
        &self,
        later: &Look,
        cells: &[(i64, i64)],
        (sx, sy): (i64, i64),
        same: f32,
    ) -> Option<(i64, i64)> {
        let mut best = (0.0, (sx, sy));
        // the place it should be comes first, which settles most blocks at once
        let beside = (-1..=1).flat_map(|y| (-1..=1).map(move |x| (x, y)));
        for (x, y) in std::iter::once((0, 0)).chain(beside.filter(|to| *to != (0, 0))) {
            let to = (sx + x, sy + y);
            let alike = self.alike(later, cells, to);
            if alike > best.0 {
                best = (alike, to);
            }
            if alike > 0.9 {
                break;
            }
        }
        (best.0 >= same).then_some(best.1)
    }

    fn alike(&self, later: &Look, cells: &[(i64, i64)], (dx, dy): (i64, i64)) -> f32 {
        let (mut level, mut along) = (Sums::default(), Sums::default());
        for row in cells.chunk_by(|a, b| a.1 == b.1) {
            let n = row.len() as f32;
            let pair = |(x, y): (i64, i64)| (self.bright(x, y), later.bright(x + dx, y + dy));
            let (mut p, mut q) = (0.0, 0.0);
            for cell in row {
                let (a, b) = pair(*cell);
                p += a / n;
                q += b / n;
            }
            for cell in row {
                let (a, b) = pair(*cell);
                along.add(a - p, b - q);
                let (x, y) = *cell;
                level.add(self.at(x, y) as f32, later.at(x + dx, y + dy) as f32);
            }
        }
        if along.a >= (VARIES * VARIES * cells.len() as f32).max(VARIES_SHARE * level.a) {
            along.alike()
        } else {
            level.alike()
        }
    }

    /// How far `later` has moved, in cells. A slide that was cut out of its frame has not, though a
    /// whole frame has whenever the phone did.
    fn shift_to(&self, later: &Look) -> (i64, i64) {
        if !self.whole && !later.whole {
            return (0, 0);
        }
        let still = self.agreement(later, (0, 0));
        if still > 0.9 {
            return (0, 0);
        }
        // lines of text show how far down it moved, though little of how far across
        let down = best_shift(&self.rows(), &later.rows());
        let across = (-FURTHEST..=FURTHEST)
            .map(|x| ((x, down), self.agreement(later, (x, down))))
            .max_by(|a, b| a.1.total_cmp(&b.1));
        // two different slides agree a little better at some shift or other, which means nothing
        let mut best = ((0, 0), still + 0.02);
        for start in [Some(((0, 0), still)), across].into_iter().flatten() {
            let mut found = start;
            loop {
                let next = (-1..=1)
                    .flat_map(|dy| (-1..=1).map(move |dx| (dx, dy)))
                    .map(|(dx, dy)| (found.0.0 + dx, found.0.1 + dy))
                    .filter(|(x, y)| x.abs() <= FURTHEST && y.abs() <= FURTHEST)
                    .map(|to| (to, self.agreement(later, to)))
                    .max_by(|a, b| a.1.total_cmp(&b.1));
                match next {
                    Some(next) if next.1 > found.1 => found = next,
                    _ => break,
                }
            }
            if found.1 > best.1 {
                best = found;
            }
        }
        best.0
    }

    /// How well a later look agrees with this one once moved, from -1 to 1. It goes by a sixth of
    /// the cells, which is plenty to line two looks up.
    fn agreement(&self, later: &Look, (sx, sy): (i64, i64)) -> f32 {
        let (mut both, mut a, mut b) = (0i64, 0i64, 0i64);
        for y in (0..HEIGHT).step_by(2) {
            for x in ((y / 2) % 3..WIDTH).step_by(3) {
                let (p, q) = (
                    i64::from(self.marks[y * WIDTH + x]),
                    i64::from(later.at(x as i64 + sx, y as i64 + sy)),
                );
                both += p * q;
                a += p * p;
                b += q * q;
            }
        }
        if a == 0 || b == 0 {
            return 0.0;
        }
        both as f32 / (a as f32 * b as f32).sqrt()
    }

    /// How much stands in each row.
    fn rows(&self) -> Vec<i64> {
        self.marks
            .as_chunks::<WIDTH>()
            .0
            .iter()
            // one bright picture must not outweigh the lines of text
            .map(|row| row.iter().map(|c| i64::from(*c).abs().min(60)).sum())
            .collect()
    }
}

/// The shift of `b` against `a` that lines the two profiles up best.
fn best_shift(a: &[i64], b: &[i64]) -> i64 {
    let mean = |v: &[i64]| v.iter().sum::<i64>() / v.len() as i64;
    let (ma, mb) = (mean(a), mean(b));
    (-FURTHEST..=FURTHEST)
        .max_by_key(|shift| {
            let score: i64 = a
                .iter()
                .enumerate()
                .filter_map(|(i, v)| {
                    let other = b.get(usize::try_from(i as i64 + shift).ok()?)?;
                    Some((v - ma) * (other - mb))
                })
                .sum();
            (score, -shift.abs())
        })
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::super::projector::text;
    use super::*;

    const MARK: i32 = 10;
    const SAME: f32 = 0.5;
    const ALL: usize = usize::MAX;
    /// Fewer changed marks than this are a repeat.
    const REPEAT: usize = 60;

    /// The look of a light slide. `ink` says where its marks are, from 0 to 1 each way. `light`
    /// turns the brightness of the slide at a pixel into what the camera made of it.
    fn look(ink: impl Fn(f32, f32) -> bool, light: impl Fn(f32, usize, usize) -> f32) -> Look {
        let (width, height) = VIEW;
        let pixels = (0..width * height)
            .map(|i| {
                let (x, y) = (i % width, i / width);
                let (u, v) = (x as f32 / width as f32, y as f32 / height as f32);
                let slide = if ink(u, v) { 40.0 } else { 220.0 };
                light(slide, x, y).round().clamp(0.0, 255.0) as u8
            })
            .collect();
        Look::of(&Frame::new(width, height, pixels), true)
    }

    fn plain(ink: impl Fn(f32, f32) -> bool) -> Look {
        look(ink, |slide, _, _| slide)
    }

    #[test]
    fn dimmer_light_a_shadow_and_grain_change_nothing() {
        let slide = |u: f32, v: f32| text(u, v, 1, 6);
        let kept = plain(slide);
        assert!(kept.marks(MARK) > 1000);
        let seen = look(slide, |slide, x, y| {
            let mixed = ((x + y * VIEW.0) as u32).wrapping_mul(2_654_435_761) >> 16;
            let grain = (mixed % 13) as f32 - 6.0;
            slide * (0.4 + 0.3 * x as f32 / VIEW.0 as f32) + 12.0 + grain
        });
        assert!(kept.compare(&seen, MARK, SAME, ALL).changed() < REPEAT);
        assert!(seen.compare(&kept, MARK, SAME, ALL).changed() < REPEAT);
    }

    #[test]
    fn a_line_more_leaves_every_mark_and_other_text_leaves_few() {
        let kept = plain(|u, v| text(u, v, 1, 4));
        let longer = |u: f32, v: f32| text(u, v, 1, 5);
        let built = kept.compare(&plain(longer), MARK, SAME, ALL);
        assert!(built.changed() > 5 * REPEAT, "{built:?}");
        assert!(built.gone == 0, "{built:?}");
        // some lecturers grey out the earlier lines as they go
        let greyed = look(longer, |slide, _, y| {
            if y < VIEW.1 / 2 {
                220.0 - (220.0 - slide) * 0.25
            } else {
                slide
            }
        });
        let greyed = kept.compare(&greyed, MARK, SAME, ALL);
        assert!(greyed.gone == 0, "{greyed:?}");
        // other text on the same lines has the same gaps between them and nothing else in common
        let other = kept.compare(&plain(|u, v| text(u, v, 2, 4)), MARK, SAME, ALL);
        assert!(other.gone > 5 * REPEAT, "{other:?}");
    }

    #[test]
    fn a_word_is_a_change_and_a_mouse_pointer_is_not() {
        let slide = |u: f32, v: f32| text(u, v, 1, 4);
        let kept = plain(slide);
        let with = |right: f32, bottom: f32| {
            plain(move |u, v| {
                slide(u, v) || ((0.5..right).contains(&u) && (0.8..bottom).contains(&v))
            })
        };
        let pointer = kept.compare(&with(0.515, 0.835), MARK, SAME, ALL);
        assert!(pointer.changed() < REPEAT, "{pointer:?}");
        let word = kept.compare(&with(0.6, 0.835), MARK, SAME, ALL);
        assert!(word.changed() >= REPEAT, "{word:?}");
    }

    #[test]
    fn a_look_that_moved_is_lined_up_first() {
        let slide = |u: f32, v: f32| text(u, v, 1, 6);
        let kept = plain(slide);
        let moved = |x: f32, y: f32| plain(move |u, v| slide(u - x / 160.0, v - y / 120.0));
        for (x, y) in [(1.0, 0.0), (0.0, -2.0), (6.0, -5.0), (-7.0, 7.0)] {
            let seen = kept.compare(&moved(x, y), MARK, SAME, ALL);
            assert!(seen.changed() < REPEAT, "{x}, {y}: {seen:?}");
        }
        // further than that it is not the same place any more
        let gone = kept.compare(&moved(30.0, 0.0), MARK, SAME, ALL);
        assert!(gone.changed() >= REPEAT, "{gone:?}");
    }

    #[test]
    fn a_look_kept_as_bytes_comes_back_the_same_and_other_bytes_are_refused() {
        let kept = plain(|u, v| text(u, v, 1, 6));
        let bytes = kept.to_bytes();
        assert_eq!(Look::from_bytes(&bytes), Some(kept));
        assert_eq!(Look::from_bytes(&[]), None);
        assert_eq!(Look::from_bytes(&bytes[1..]), None);
        assert_eq!(Look::from_bytes(&vec![2; bytes.len()]), None);
    }

    #[test]
    fn a_blank_slide_has_no_marks_and_equals_itself() {
        let blank = plain(|_, _| false);
        assert_eq!(blank.marks(MARK), 0);
        let same = Difference { gone: 0, added: 0 };
        assert_eq!(blank.compare(&blank, MARK, SAME, ALL), same);
        let written = blank.compare(&plain(|u, v| text(u, v, 1, 3)), MARK, SAME, ALL);
        assert!(written.changed() > REPEAT && written.gone == 0);
    }
}
