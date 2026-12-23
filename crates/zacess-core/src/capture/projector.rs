//! A pretend lecture hall for the tests: a wall, a slide on it and a phone looking at both.

/// A phone and where the slide is in its picture.
#[derive(Clone, Copy)]
pub struct Phone {
    pub width: usize,
    pub height: usize,
    /// The middle of the slide, as shares of the picture's width and height.
    pub at: (f32, f32),
    /// The slide's width as a share of the picture's.
    pub share: f32,
    /// How far the phone is turned, in degrees.
    pub turned: f32,
    /// How much nearer the right side of the slide is than the left.
    pub aside: f32,
}

/// A phone held straight in front of a slide.
pub const STRAIGHT: Phone = Phone {
    width: 640,
    height: 360,
    at: (0.5, 0.45),
    share: 0.6,
    turned: 0.0,
    aside: 0.0,
};

/// The corners of a slide in pixels, in the order the finder gives them.
pub type Corners = [(f32, f32); 4];

impl Phone {
    /// What the phone sees as RGBA bytes with where the corners of the slide are in it. `wall`
    /// gives the brightness of the wall at a point of the picture. `slide` gives the colour of the
    /// slide at a point of its own. Both go from 0 to 1 each way.
    pub fn sees(
        &self,
        wall: impl Fn(f32, f32) -> f32,
        slide: impl Fn(f32, f32) -> [f32; 3],
    ) -> (Vec<u8>, Corners) {
        let (w, h) = (self.width as f32, self.height as f32);
        let (wide, high) = (self.share * w, self.share * w * 9.0 / 16.0);
        let (sin, cos) = self.turned.to_radians().sin_cos();
        let mut noise = 0x9E37_79B9_7F4A_7C15u64;
        let mut rgba = Vec::with_capacity(self.width * self.height * 4);
        for y in 0..self.height {
            for x in 0..self.width {
                let mut sum = [0.0; 3];
                // a pixel on the edge of the slide shows a part of both
                for (sx, sy) in [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)] {
                    let (px, py) = (x as f32 + sx, y as f32 + sy);
                    let (dx, dy) = (px - self.at.0 * w, py - self.at.1 * h);
                    let u = (dx * cos + dy * sin) / wide;
                    let v = (dy * cos - dx * sin) / high;
                    let far = 1.0 + self.aside * u;
                    let (u, v) = (u / far + 0.5, v / far + 0.5);
                    let seen = if (0.0..1.0).contains(&u) && (0.0..1.0).contains(&v) {
                        slide(u, v)
                    } else {
                        [wall(px / w, py / h); 3]
                    };
                    for (sum, seen) in sum.iter_mut().zip(seen) {
                        *sum += seen / 4.0;
                    }
                }
                // the grain of a camera in a dark room, two grey levels either way
                noise ^= noise << 13;
                noise ^= noise >> 7;
                noise ^= noise << 17;
                let grain = (noise % 5) as f32 - 2.0;
                rgba.extend(sum.map(|c| (c + grain).round().clamp(0.0, 255.0) as u8));
                rgba.push(255);
            }
        }
        let corner = |u: f32, v: f32| {
            let near = 1.0 - self.aside * u;
            let (dx, dy) = (u / near * wide, v / near * high);
            (
                self.at.0 * w + dx * cos - dy * sin,
                self.at.1 * h + dx * sin + dy * cos,
            )
        };
        let corners = [
            corner(-0.5, -0.5),
            corner(0.5, -0.5),
            corner(0.5, 0.5),
            corner(-0.5, 0.5),
        ];
        (rgba, corners)
    }
}

/// Whether there is ink at a point of a slide with this many lines of text. Another `seed` gives
/// other text.
pub fn text(u: f32, v: f32, seed: u32, lines: u32) -> bool {
    let (row, line) = ((v * 40.0) as u32, (v * 10.0) as u32);
    let column = (u * 80.0) as u32;
    // each line is two rows of marks high with as much space below it
    if line < 1 || line > lines || row % 4 > 1 || !(6..74).contains(&column) {
        return false;
    }
    let mixed = (column / 2 + 97 * row + 7919 * seed).wrapping_mul(2_654_435_761);
    !(mixed >> 13).is_multiple_of(3)
}

/// A light slide with this many lines of dark text.
pub fn light(seed: u32, lines: u32) -> impl Fn(f32, f32) -> [f32; 3] {
    move |u, v| {
        if text(u, v, seed, lines) {
            [40.0; 3]
        } else {
            [240.0; 3]
        }
    }
}

/// A dark slide with this many lines of light text on a background this bright.
pub fn dark(seed: u32, lines: u32, background: f32) -> impl Fn(f32, f32) -> [f32; 3] {
    move |u, v| {
        if text(u, v, seed, lines) {
            [230.0; 3]
        } else {
            [background; 3]
        }
    }
}
