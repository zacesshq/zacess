# Reading profiles

A reading profile is how a person wants every document laid out. It lives in
`crates/zacess-core/src/profile.rs`.

## Rules

- **Applying a profile never alters the document.** A profile is applied as a read-only view that
  borrows the document, so the original stays exactly as imported.
- **Profiles never change silently.** Any adaptation is offered as a list of setting changes, each with
  its old and new value, for the person to accept or refuse.
- **Every contrast theme meets WCAG AAA** (7:1) for body text, links and highlighted low-confidence
  text. A unit test checks each one.

## Presets

| Preset | Font | Size | Line spacing | Letter spacing | Line length | Theme | Extras |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Low Vision | Atkinson Hyperlegible | 24 pt | 1.6 | 0.02 em | 45 characters | Yellow on black | Extra large cursor, reading ruler |
| Dyslexia-Friendly | Lexend | 16 pt | 1.75 | 0.12 em | 60 characters | Black on cream | Large cursor, two-line reading ruler |
| Reduced Visual Clutter | System | 14 pt | 1.5 | None | 65 characters | Dark on light | Decoration hidden |
| Screen Reader | System | 14 pt | 1.5 | None | 70 characters | Dark on light | Decoration hidden, no ruler |
| Gentle Warm | System | 14 pt | 1.6 | None | 65 characters | Warm Dark | No ruler |

Every preset uses one column and no motion. A preset is a starting point: it can be saved under a new
name and changed.

## Saving and exporting

Profiles are saved one JSON file per profile. Names are unique, ignoring case, spacing and punctuation.
A profile can be created, updated, renamed, deleted, exported to a standalone file and imported again.
An exported file is the JSON form below, so it can be shared or kept as a backup.

## JSON form

An example is in [`examples/profile.json`](examples/profile.json). A unit test parses that file.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema_version` | integer | The version of this JSON form, currently `1`. Versioning follows the [document model rules](document-model.md#versioning) |
| `name` | string | The profile name shown to the person |
| `font.family` | string | A font family name. Empty means the system font |
| `font.fallback` | string | `sans_serif`, `serif` or `monospace`, used when the font is not installed |
| `font_size_pt` | number | Body text size in points, 6 to 96 |
| `line_spacing` | number | Line height as a multiple of the font size, 1 to 3 |
| `paragraph_spacing` | number | Space after each paragraph in multiples of the font size, 0 to 5 |
| `character_spacing` | number | Extra space between letters in multiples of the font size, 0 to 0.5 |
| `column_width` | integer | The longest line in average character widths, 20 to 150 |
| `contrast` | string | `dark_on_light`, `light_on_dark`, `yellow_on_black`, `black_on_cream`, `high_contrast_dark`, `high_contrast_light`, `deep_contrast_dark`, `deep_contrast_light`, `warm_dark` or `warm_light` |
| `cursor_size` | string | `standard`, `large` (twice the system size) or `extra_large` (three times) |
| `reading_ruler.enabled` | boolean | Whether a band follows the line being read |
| `reading_ruler.position` | number | Where the band sits, from 0 (top of the view) to 1 (bottom) |
| `reading_ruler.lines` | integer | How many lines the band covers, 1 to 5 |
| `single_column` | boolean | One column with nothing side by side. `true` when missing |
| `reduce_motion` | boolean | No animation or moving content. `true` when missing |
| `hide_decoration` | boolean | Hide decorative images and borders that carry no meaning. `false` when missing |

## Contrast themes

| Theme | Text | Background | Contrast |
| --- | --- | --- | --- |
| `dark_on_light` | `#111111` | `#ffffff` | 18.9:1 |
| `light_on_dark` | `#f5f5f5` | `#121212` | 17.2:1 |
| `yellow_on_black` | `#ffeb3b` | `#000000` | 17.2:1 |
| `black_on_cream` | `#000000` | `#fdf6e3` | 19.5:1 |
| `high_contrast_dark` | `#ffffff` | `#000000` | 21:1 |
| `high_contrast_light` | `#000000` | `#ffffff` | 21:1 |
| `deep_contrast_dark` | `#ffffff` | `#000000` | 21:1 |
| `deep_contrast_light` | `#000000` | `#ffffff` | 21:1 |
| `warm_dark` | `#e5d5b6` | `#211b17` | 11.7:1 |
| `warm_light` | `#342410` | `#f4ead5` | 12.5:1 |

The two high contrast themes match the High Contrast Dark and High Contrast Light
[code themes](https://zacess.com/themes/). They take the code themes' link and focus colours, use
the selection colour for the reading ruler and a deeper shade of the code themes' warning colour
behind low-confidence text. Adding them changed none of the original four ids, so a profile saved
before them loads unchanged. A unit test reads every id back.

The two deep contrast themes match the Deep Contrast Dark and Deep Contrast Light code themes,
with a yellow focus ring on the dark one and a red focus ring on the light one. Their links are a
shade lighter on the dark theme and a shade darker on the light one so they keep 7:1 on the
reading ruler and the low-confidence background as well as the page. They come after the high
contrast themes, so every earlier id keeps its meaning.

The two warm themes match the Warm Dark and Warm Light code themes, for readers who find the high and deep contrast
themes too intense. Their text sits at about 12:1, softer than 21:1 yet well above the reading floor.

The code themes promise 4.5:1. The reader therefore does not take their colours as they are. The link is a shade
lighter on the dark theme and a shade darker on the light one. The ruler and low-confidence fills are a shade further
from the text colour than the code themes' selection and find colours. Together these keep body text and links at 7:1
or more on the page, the reading ruler and the low-confidence background alike.

The focus ring is teal on the dark theme and blue on the light one. It never shares a hue with the amber or brown
links. The Gentle Warm preset reads in Warm Dark. Both themes come after the deep contrast themes. Every earlier id
keeps its meaning.

### Every colour in each theme

Contrast is measured with the WCAG 2.2 relative luminance formula (`contrast_ratio` in
`profile.rs`) and rounded down. Link and focus ring are measured against the theme's background.

| Theme | Link | Focus ring | Low-confidence background | Reading ruler |
| --- | --- | --- | --- | --- |
| `dark_on_light` | `#0b3d91`, 10.0:1 | `#0b3d91`, 10.0:1 | `#ffe99a` | `#dce8ff` |
| `light_on_dark` | `#9cc4ff`, 10.4:1 | `#9cc4ff`, 10.4:1 | `#2f2200` | `#111723` |
| `yellow_on_black` | `#8fd3ff`, 12.9:1 | `#ffffff`, 21:1 | `#291700` | `#292929` |
| `black_on_cream` | `#003a8c`, 9.8:1 | `#003a8c`, 9.8:1 | `#ffd27a` | `#efe3c0` |
| `high_contrast_dark` | `#8fd0ff`, 12.6:1 | `#f5c400`, 12.7:1 | `#2a1b00` | `#0a2551` |
| `high_contrast_light` | `#003d99`, 9.8:1 | `#003d99`, 9.8:1 | `#ffd38e` | `#fff1a0` |
| `deep_contrast_dark` | `#6bceff`, 11.8:1 | `#ffff00`, 19.5:1 | `#251d00` | `#1c1c38` |
| `deep_contrast_light` | `#0037df`, 8.0:1 | `#b5200d`, 6.6:1 | `#fff8cc` | `#f2f7ff` |
| `warm_dark` | `#f0c27e`, 10.3:1 | `#7abad3`, 7.9:1 | `#3f2802` | `#0d141b` |
| `warm_light` | `#5a2f02`, 9.5:1 | `#215779`, 6.5:1 | `#f4d390` | `#e6e8f2` |

The target is 7:1 for text and links in every state. The reading ruler is drawn over the text with
`mix-blend-mode: multiply` on a light theme and `screen` on a dark one, so both the text and what is
behind it change colour under the band. Each pair below is measured on those blended colours, both
exactly and as the 8-bit colour a browser shows. The lower of the two is given. Each cell is
text / link.

| Theme | Page | Ruler | Mark | Mark under the ruler |
| --- | --- | --- | --- | --- |
| `dark_on_light` | 18.8 / 10.0 | 15.4 / 8.6 | 15.6 / 8.3 | 12.6 / 7.0 |
| `light_on_dark` | 17.1 / 10.4 | 13.7 / 8.7 | 14.2 / 8.7 | 11.1 / 7.0 |
| `yellow_on_black` | 17.1 / 12.9 | 12.2 / 9.6 | 14.1 / 10.6 | 8.8 / 7.0 |
| `black_on_cream` | 19.4 / 9.8 | 15.3 / 9.0 | 14.7 / 7.4 | 11.9 / 7.0 |
| `high_contrast_dark` | 21 / 12.6 | 15.0 / 9.5 | 16.7 / 10.0 | 11.0 / 7.0 |
| `high_contrast_light` | 21 / 9.8 | 18.3 / 10.3 | 14.9 / 7.0 | 13.5 / 7.6 |
| `deep_contrast_dark` | 21 / 11.8 | 16.5 / 9.9 | 16.7 / 9.4 | 11.7 / 7.0 |
| `deep_contrast_light` | 21 / 8.0 | 19.5 / 7.5 | 19.5 / 7.4 | 18.1 / 7.0 |
| `warm_dark` | 11.7 / 10.3 | 9.7 / 8.6 | 9.5 / 8.3 | 7.9 / 7.0 |
| `warm_light` | 12.5 / 9.5 | 10.7 / 8.4 | 10.3 / 7.9 | 8.8 / 7.0 |

Both fills are kept faint so that text and links keep 7:1 on them. Against the page the low-confidence background is
about 1.2:1 or more and the ruler about 1.2:1 to 1.4:1, except in `high_contrast_light` (ruler about 1.14:1) and
`deep_contrast_light` (both about 1.07:1, where the link leaves no more room). So neither rests on its tint.

Low-confidence text also carries a dotted underline and a hidden "unclear:" label that a screen reader reads out. The
ruler has a 2px edge line just above and just below the band in the theme's text colour. It reaches at least 7:1
against the page, the band and a low-confidence background on either side of it in every theme.

The edges sit outside the band. When the reading view centres the band on a line they fall in the space between that
line and the lines either side. At a line spacing near 1.0 they can touch the descenders of the line above and the
ascenders of the line below. When the band is centred on an element taller than itself, such as a paragraph of several
lines, it does not line up with one line and an edge can cross one. In an exported HTML file the band stays still
while the text scrolls under it. An edge can cross any line there.

The focus ring is an outline. In the high and deep contrast themes the low-confidence background, the focus ring and
the ruler are three different colours. In the warm themes the link, the low-confidence background, the focus ring and
the ruler are four different colours. Unit tests check all of this.
