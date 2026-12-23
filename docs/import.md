# Import

How a file becomes a [document](document-model.md). The code lives in `crates/zacess-core/src/import`.

```mermaid
flowchart LR
    PDF["PDF with a text layer"] --> Frag["Positioned text fragments"]
    Frag --> Layout["Layout analysis"]
    Layout --> Doc["Document"]
    Scan["Page with no text layer"] --> OCR["Handed to OCR"]
```

## Documents, tables and codes

The native importer and the browser share `crates/zacess-readers`. PPTX uses slide order. ODT and ODP use the text in
the package. ODT keeps its heading levels and the title of an ODP slide becomes a heading. Plain EPUB follows the
spine. RTF opens as text.

We read XLS, XLSX, ODS, CSV and TSV as tables with the first row as column headers. We read DOCX headings, paragraphs,
equations and charts in the native importer. A heading is found by its outline level, since Word translates the names
of its styles.

The browser keeps Word formatting through Mammoth. It also accepts HTML, plain text, Markdown and pasted content.

### Equations in Markdown

In a `.md` or `.markdown` file we read `$x^2$` inside a sentence. Put `$$y=4$$`
on its own line for a displayed equation. You can also put each pair of dollar
signs on a line of its own around a longer formula. We keep the LaTeX source
so you can step through the parts and hear each one.

We leave prices such as `$5 and $10`, shell variables such as `$HOME`, escaped
dollars, inline code, indented code and fenced code alone. Use a backslash
before a literal dollar next to a formula. A plain text file stays plain.

### Charts with stored data

We follow internal chart relationships in DOCX, PPTX and XLSX. For ordinary series we
pair the category or x coordinate with the stored value or y coordinate. Each series has
its own captioned table. Missing point indices keep their places. An XLSX series without
cached values can use a single row or column of cells in its workbook.

OpenDocument charts in ODT, ODP and ODS use their embedded data tables. We also read
simple ODS series references to the current workbook. We never follow an external link
or estimate values from a picture. A chart with no available values has no data table.
Tables pass through the same document model as spreadsheet cells, including spoken
captions, column headers and a row header for each category. Existing XLS imports cover sheet
cells only.

We decode QR codes and barcodes in pictures and on rendered PDF pages. The native PDF
reader uses Poppler for this step. In a Word file we look in the pictures of both the current and
the older drawing format. Decoding an address never opens it.

## PDF with a text layer

`import::pdf` walks the content stream of every page with the graphics state tracked well enough to
know where each string lands on the page, how large it is and whether its font is bold. It handles
the text operators (`Tj`, `TJ`, `'`, `"`), text positioning (`Td`, `TD`, `Tm`, `T*`), spacing
(`Tc`, `Tw`, `Tz`, `TL`, `Ts`), the transformation matrix (`cm`, `q`, `Q`) and nested form XObjects.

Text is decoded through the font's ToUnicode map when it has one, which covers subset fonts and
two-byte fonts. Otherwise the named encoding is used. Glyph advances come from the font's
`Widths` or `W` array, so the position of every string is known and word gaps can be found.

A page that draws no text has no text layer. It still appears in the document's pages. Its
number is reported in `Imported::pages_needing_ocr` so OCR can fill it.

Encrypted PDFs are refused with a clear error rather than imported empty.

## Images and scans

Images and PDF pages with no text layer go through OCR. The engine, the thresholds that flag a
doubtful word or number and the way OCR words become fragments are in [ocr.md](ocr.md).

### Printed equations in pictures

The normal build ships this reader. We do not support handwriting.

The model files are not in this repository. Before each build `apps/web/scripts/photo-model.mjs` puts them in
`target/photo/<revision>`. It takes each file from the first place that holds a copy with the SHA-256 pinned in
`apps/web/photo-build.ts`: that folder, then the folder `ZACESS_PHOTO_CACHE` names, then Hugging Face. A file that
fails its checksum is never used. When no copy can be found the build stops and says which file to fetch and where to
put it.

CI keeps the files in its own cache. A clean build there does not depend on Hugging Face.

After `npm run build -w apps/web` run `node apps/web/scripts/check-photo.mjs chromium` and repeat
with `webkit` for the full trial. Without an argument it checks both. `ZACESS_PHOTO_SMOKE=1` skips
the fixture readings and keeps the keyboard, export, cancellation and removal checks.

Open a document and expand **Read a printed equation in a picture**. Choose a page, a picture
from the file or a separate picture. Draw a box or use the four number fields. Press
**Read this as an equation**. The first time this loads about 134 MB from the same site and shows
how far the download has gone. We check every file before we read the crop in a worker. You can
cancel and remove the saved data.

The model can run the narrow columns of a matrix together. We split them again only when every row
agrees. We refuse the reading when they differ or when two numbers might have become one.

Check every sign against the picture. Edit the LaTeX and step through the parts before you
accept or discard it. Acceptance adds the equation at the end of the document for export.
The picture and reminder stay in the review panel while that document is open.

## Layout analysis

`import::layout` is shared by every importer that starts from positioned text, so OCR output goes
through the same steps.

| Step | Rule |
| --- | --- |
| Lines | Fragments on the same baseline (within 0.4 of the font size) and next to each other join one line. A gap of more than 2.5 sizes on the same baseline is another column. A space is added where the gap would otherwise run two words together |
| Blocks | A line joins the block above when it overlaps it horizontally, has the same font size and sits within 1.5 sizes of the previous baseline. Anything further apart starts a new block |
| Columns | Columns are found from the horizontal extent of ordinary blocks. A block wider than 55% of the text area spans the page and splits it into bands. Within a band, each column is read top to bottom before the column to its right |
| Furniture | A one-line block in the top or bottom 8% of the page whose text is a page number is dropped and listed separately |
| Body size | The font size most of the document's characters use |
| Headings | A block of at most three lines and 120 characters that is either at least 15% larger than the body text or bold at body size without ending in punctuation. Distinct heading sizes become levels, largest first |
| Lists | A block starting with a bullet or a short label such as `1.` or `a)` is a list item, with the marker removed. Consecutive items form one list, ordered when the markers are numbers or letters. An item indented further than the first nests under the item before it |
| Scripts | Smaller text shifted off the baseline of its line is a subscript or a superscript, kept on the run |
| Tables | Two or more consecutive rows of short, unbulleted cells whose columns line up become a table when at least half the rows hold digits. The first row is the header when it is bold or when it has no digits while the rows under it do |
| Equations | A short block with a relation such as `=` becomes an equation when it is mostly symbols, numbers and single letters or when it carries scripts. A sum that a scan joined into one word, such as `1+2=3`, counts when every term is a number or a single letter. A range such as `n=10-20` stays text. The source is rebuilt as LaTeX |
| Hyphenation | A line ending in a hyphen followed by a lowercase line joins the word back together in the block text; the runs keep the original pieces |

Every run keeps its page and region, every block keeps the union of its runs' regions and text from
a text layer carries a confidence of 1.

### Paragraphs and line spacing

Lines join into a paragraph when the next line sits within 1.5 times the font size below the last one. On a page with
a typical line pitch of its own (the median distance to the next line), a line within 1.2 times that pitch joins as
well when the line before it ran to the column's right edge.

A PDF set at single, 1.5 times or double spacing therefore gives the same paragraphs, while extra space above a line,
a font size change, a heading or a list marker still starts a new one. A short last line before a gap is read as the
end of a paragraph.

## Known limits

- A table whose cells wrap onto several lines or whose columns do not line up is read as
  paragraphs.
- Rotated text is placed by its start point only.
- Standard 14 fonts without a `Widths` array use an average glyph width, which can shift where a
  space is added when a string has no spaces of its own.
