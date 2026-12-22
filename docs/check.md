# Check a PDF before sharing it

Build with `cargo build -p zacess-cli`. From the repository root run one of these commands.

```sh
target/debug/zacess check tests/fixtures/slides-signals.pdf
target/debug/zacess check tests/fixtures/slides-signals.pdf --json
```

We use `zacess-terminal` for the plain report. In a pipe, a narrow terminal or with
`ZACESS_SCREEN_READER=1` we put each field on its own line. Set `COLUMNS` to the
available width. We keep the status in words and respect `NO_COLOR`. JSON stays the same.

The checker reads the original file on this device. It does not recognise text in images
or change the file. Fix the source, export the PDF again and repeat the check.

| Check | What we can tell |
| --- | --- |
| Tags | The file declares tagging and its structure tree references marked page content. |
| Title | The information dictionary or XMP metadata supplies a title other than Untitled. The file name does not count. |
| Language | The catalogue declares a non-empty language. Check that it matches the words on the page. |
| Text layer | We can extract some text on the page. A page number alone could satisfy this check. Check pictures of text separately. |
| Headings | We look for heading tags and a sequence starting at H1 with no skipped levels. We follow levels across pages. A large font alone does not create a heading. |
| Reading order | We compare text in tag order with the core's estimate from positions and columns. Drawing order alone cannot establish the spoken order. |

A failure means we found a problem to investigate. A review means the evidence is
incomplete. Check blank pages, unnumbered headings, repeated headers and complex layouts
by hand. A short document may need no headings. Listen to the page with a screen reader
and check that captions, columns and footnotes make sense. For formal PDF/UA validation
use [veraPDF](https://verapdf.org/) and the required human checks.

JSON has a `checks` array. Each item gives a `rule`, one-based `page` (null for the
whole document), `status` (pass, fail or review), `message` and `fix` (null for a pass).
The plain report gives each repair once. Exit 0 means all checks passed. Exit 1 means
at least one failure or review. Exit 2 means we could not run the check. With `--json`
the last case returns an `error` string.

## How we test it

The CLI tests use the ten PDFs in the quality manifest.
They compare document metadata and structure separately from what the reader can infer.
The seven manifest PDFs with native text that are not QR or barcode handouts also have
reference blocks for checking the estimated order and heading detection. The scanned
handout must still fail the text layer check even when OCR is installed. Controlled
tagged documents test a skipped heading level, reversed tags and missing references.
