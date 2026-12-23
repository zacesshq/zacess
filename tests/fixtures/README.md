# Document quality test suite

A fixed set of documents with hand-checked answers. Every pull request is scored against them in CI
and fails if any score goes down.

## Fixtures

| Fixture | Category | What it tests |
| --- | --- | --- |
| `slides-signals.pdf` | Slides | A four-slide 16:9 deck with large headings, bullet lists and a wrapped line |
| `textbook-two-column.pdf` | Textbook | A two-column page drawn right column first, so raw draw order disagrees with reading order. Its page number is left out of the answer |
| `notes-numbers.pdf` | Numbers | Values, units, a minus sign, a degree sign, `Ω`, `π`, `×` and `±` in a text layer |
| `notes-numbers-scan.png` | Numbers | The same notes as a slightly tilted scan with no text layer, for OCR |
| `notes-technical.pdf` | Numbers | A technical page: an aligned table of components, values and tolerances (`kΩ`, `nF`, `±`), then two equations with real sub- and superscripts |
| `handout-scan.png` | Scanned | A handout scanned as an image, with headings and a list |
| `handout-scan.pdf` | Scanned | The same scan inside a PDF with no text layer, which must be handed to OCR |
| `spacing-single.pdf` | Spacing | A short write-up of a heading and three wrapped paragraphs in 12.5 pt text on 14.4 pt leading |
| `spacing-one-and-a-half.pdf` | Spacing | The same write-up at 1.5 times spacing, on 19 pt leading |
| `spacing-double.pdf` | Spacing | The same write-up at double spacing, on 25 pt leading. All three share one answer, so a paragraph split into its printed lines lowers the reading order score |
| `equations.docx`, `.pptx`, `.odt` and `.epub` | Equations | The same ten equations, two more in a sentence and one in a list item, written by pandoc. See [Equations](#equations) |
| `order.pptx` | Slides | We put the second slide first in the presentation and leave the files in their original order |
| `outline.odt` and `titles.odp` | Documents | We check a subsection in a text document and distinguish a slide title from its subtitle |
| `lesson.docx` | QR | We check the code in a Word handout after the introductory text |
| `room.docx` | Barcode | We check the code in a Word handout after the introductory text |
| `photo/sum.png` and `photo/line.png` | Photo | We score the symbols and structure of two printed equations after optical character recognition |
| `outline.rtf` | Documents | RTF saved by LibreOffice with heading styles, a nested bulleted list, a numbered list and a table. See [Structured RTF](#structured-rtf) |
| `volts.odt`, `signal.odp`, `course.rtf` and `chapter.epub` | Documents | OpenDocument text with a heading, a one-slide OpenDocument deck, flat RTF with no headings and a book whose two chapters are stored in reverse filename order. See [Other readers](#other-readers) |
| `lesson.pptx`, `.png` and `.pdf` | QR | A QR code for a web address: in a deck with two slide titles, as a picture on its own and below a line of text in a PDF. See [Other readers](#other-readers) |
| `room.pptx`, `.png` and `.pdf` | Barcode | A Code 128 barcode for a room code in the same three forms |
| `modules.xlsx`, `.xls`, `.ods`, `.csv` and `.tsv` | Sheets | The same two-column module list in five spreadsheet formats, read as one table with a header row |
| `visits.pptx`, `.docx`, `.xlsx`, `.odt`, `.odp` and `.ods` | Charts | One chart of weekly visits in six formats, read as a captioned table. See [Chart data](#chart-data) |
| `diagram.pptx` and `diagram.docx` | Diagrams | A SmartArt diagram of two levels after a heading and a sentence. See [SmartArt diagrams](#smartart-diagrams) |
| `moodle.mbz` and `cartridge.imscc` | Courses | A Moodle backup and an IMS Common Cartridge read as a course outline. See [Course exports](#course-exports) |

Each fixture has a `<name>.expected.json` answer listing its blocks in reading order, with the page,
type, heading level and text of each. A block that holds equations also lists them as LaTeX. `manifest.json` lists every fixture.
`crates/zacess-quality/tests/readme.rs` fails when a fixture in the manifest has no row in the table above
or a row names a file the manifest does not score.

## Where the material comes from

Every document was written for this repository and is covered by its licence, so all of it may be
stored in a public repository. Nothing is copied from a textbook, a lecture or any other published
source. The only outside material is the DejaVu font, whose licence allows embedding.

`generate.py` builds every fixture and its answer from one copy of the content, so an answer can never
drift from its document. The output is deterministic. Each answer was then checked by hand against
the rendered page and the PDF text layer, including every number and symbol, before it was committed.

To regenerate, from the repository root:

```sh
python3 -m venv .venv && .venv/bin/pip install reportlab pillow
.venv/bin/python tests/fixtures/generate.py
```

## Scores

The scorer is the `zacess-quality` crate.

| Measure | How it is worked out |
| --- | --- |
| Character accuracy | One minus the edit distance between expected and actual text, divided by the expected length. Whitespace runs count as one space |
| Number and symbol accuracy | The share of expected tokens holding a digit or a maths symbol that appear exactly in the output. A unit written as letters, such as `mA`, counts only straight after a number, so a sentence that starts with the article "A" holds no unit. A hyphen read in place of a minus sign counts as wrong |
| Reading order | The share of neighbouring expected blocks that come out in the same order |
| Heading detection | The F1 score of detected headings against expected headings |
| Equation structure | How much of each expected equation comes out with every sign in its place. Each sign is compared together with the way down to it, such as the top of a fraction and then a power, so a fraction flattened to one line scores low even when every letter survives. A missing equation counts as zero and so does one that was made up |

Scores are reported for every fixture, every category and overall, rounded to four decimal places.

```sh
cargo run -p zacess-quality -- score
cargo run -p zacess-quality -- check --baseline tests/fixtures/baseline.json
```

The scanned fixtures need `tesseract-ocr` and `poppler-utils` installed, which CI does. Without them
those fixtures score zero and `check` reports the drop. The QR and barcode PDFs need `poppler-utils`
too, since their code is only found by rendering the page. Without it they lose the code and `check`
reports that drop as well.

## When a score changes

- **A score goes up:** run `cargo run -p zacess-quality -- score --out tests/fixtures/baseline.json`
  and commit the new baseline with the change, so the gain is protected from then on.
- **A score goes down:** CI fails. It compares against both the pull request's own baseline and the
  base branch's baseline, so lowering the baseline file does not get a drop through.
- **A new fixture:** add its content to `generate.py`, regenerate, check the answer by hand and update
  the baseline.

## Equations

`equations.md` holds ten equations on lines of their own and three inside text. `generate_equations.py`
turns it into `equations.docx`, `equations.pptx`, `equations.odt`, `equations.epub` and
`clip/equations.html` with [pandoc](https://pandoc.org), so no file was shaped by our own code. The
tests expect the same equations from all five. The quality suite scores the four office and book files. The web
page goes through the capture code, which has tests of its own.

## Audio

`audio/lecture-sample.wav` is synthetic speech made with eSpeak NG (the `en-gb` voice at 150 words
a minute) from four sentences written for this repository, spoken as three utterances with
silences inserted between them. It is 22,050 Hz mono 16-bit, so the speech code has to resample
it. `audio/lecture-sample.json` records what each utterance says and exactly when it starts and
ends, which the voice activity and caption tests check against. Nothing in it was recorded from a
person or a lecture.

## Whiteboard captures

`whiteboard/` holds a board photographed through a lecture and a page of notes, all drawn with
Pillow by `generate.py` from text written for this repository: an off-white board with a lighting
gradient and noise, marker text in DejaVu Sans with a slight wobble and blur, plus lined paper for
the notes page. The boards are saved as JPEG at quality 85, as a phone camera would save them. The
notes page is saved as PNG. `whiteboard/captures.json` says which board each file belongs to, whether it
is new, a repeat (the same writing in different light with a small shift) or a change (a line added,
a line rubbed out and rewritten, a wiped board with the next topic) and what is written on it.
Nothing was photographed.

## Printed equations

We keep the expected LaTeX for two printed equations in `photo/baseline.json`. The PNGs show
`1 + 2 = 3` and `y = 2x + 1` in 42 pixel Times with 10 pixels of white space on every side.
The variables are upright. We check the exact tokens apart from spaces in both browsers and
require a reading that can be accepted as MathML. The browser check also reads the first photo
again offline. From the repository root run `npm run build` then `node apps/web/scripts/check-photo.mjs`.
The browser runs the model, so these checks run separately from the native importer scores.

## Slide frames

`slides/` holds the frames of a short lecture as a phone would take them, drawn with Pillow by
`generate.py` from text written for this repository: two light slides and one dark one with a
diagram, photographed by a simulated camera that adds a wall around the projection, vignetting,
noise, shake, exposure changes and blur. The second slide is built in three steps. The frames come
in the order they arrive: the same photograph twice, a shaken one, a dim one, an out of focus one,
the three steps of the build each twice, a frame half way through a fade, the diagram twice, a
frame with the lens covered and a return to the first slide. `slides/frames.json` says what each
frame is. Nothing was photographed.

## Web pages

`clip/` holds three web pages written by hand for this repository for the
[universal capture](../../docs/universal-capture.md) tests. `article.html` is an article page
surrounded by a cookie notice, a site header and menu, a share bar, an advertisement, a side panel,
a newsletter box and a footer, with links, images, a quotation, code and hidden text inside the
article. `table-list.html` has a data table with header cells and nested lists inside `main`.
`no-main.html` has no `main` or `article` element, so its content has to be found by its text. The
tests check what each page keeps and what it leaves out. Nothing in them was copied from a real site.

## Other readers

The reader fixtures use synthetic material. The PowerPoint decks contain the same two titles
with either a QR code or a Code 128 barcode. The PNG originals and PDF handouts exercise the
same payloads independently. Each PDF handout draws its code below the words "Lecture notes" in
12 pt type, so the answer reads that line as a paragraph and then the code. The book puts its
two chapters in reverse filename order. The OpenDocument and RTF samples cover slides, headings
and paragraphs. The five versions of the module list share two columns. The browser checks the
actual column header markup as well as the text scored here.

## Chart data

The six visits fixtures use the same synthetic chart with North at 24 and South at 37.
Word and PowerPoint store cached points. Excel and OpenDocument spreadsheets refer to
worksheet cells. OpenDocument text and slides hold a local table. Each chart must appear
once even when its values also appear on a sheet. The browser checks spoken order,
column headers and captions.

Run `python tests/fixtures/generate_charts.py` with python-pptx, python-docx and openpyxl
installed to recreate the chart samples and their expected answers.

## Structured RTF

`outline.rtf` is a short set of notes with two heading levels, a bulleted list with a nested item,
a numbered list and a table just before a heading. A table row has no paragraph end of its own, so
the table checks that its rows stay apart from the heading. `generate_rich.py` writes it from
Markdown held in the script: pandoc makes a Word file and LibreOffice saves that as RTF, so the
stylesheet, the heading style names, the list numbering groups and the table are the ones a word
processor writes. The save time, the author and the program version are fixed afterwards so the
file is the same on every run. The answer comes from the same Markdown with each table row as one
line. The quality suite scores its headings. `course.rtf` stays a flat sample with no headings,
which the import tests use to check the title an untitled file gets.

```sh
python3 tests/fixtures/generate_rich.py
```

It needs `pandoc` and LibreOffice's `soffice` on the path.

## SmartArt diagrams

`diagram.pptx` and `diagram.docx` each hold a heading, a sentence and one two level SmartArt
diagram with the alternative text "Course structure". `generate_diagrams.py` has pandoc write the
slide and the page, then adds the diagram the way PowerPoint and Word store one: a data model of
points and connections in `diagrams/data1.xml`, reached through the slide's or the document's
relationships, with the layout, style and colour parts it names. Only the data model holds text and
it is what the reader uses, so no drawing part is written. The diagram reads as a nested list in
the place it stands, captioned with its frame's alternative text. A frame without one gives no
caption.

```sh
python3 tests/fixtures/generate_diagrams.py
```

## Course exports

`moodle.mbz` is a Moodle backup packed as a gzipped tar and `cartridge.imscc` is an IMS Common
Cartridge zip, both written by `generate_courses.py` with Python's standard library in the layout
the platforms use. The backup has three sections, one with no name of its own, holding a label,
two pages, a file resource and a web link. One section lists its activities in a different order
from the backup, so the reader has to follow the section. The cartridge has two weeks holding a web
page, a PDF, a discussion topic and a web link. Its web page carries a title of its own that must
not become the course title. The attached PDFs are a single line of text and are only named.

```sh
python3 tests/fixtures/generate_courses.py
```
