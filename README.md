# Zacess

**Make every page accessible.**

[![CI](https://github.com/zacesshq/zacess/actions/workflows/ci.yml/badge.svg)](https://github.com/zacesshq/zacess/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zacesshq/zacess?label=release)](https://github.com/zacesshq/zacess/releases/latest)
[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-green.svg)](LICENSE)

Zacess (said like "success", za-SESS) turns PDFs, letters, slides, books, photos, whiteboards and web
pages into clear, high-contrast text in each person's own reading profile. It reads them aloud
and keeps them on the device, offline first. It is for anyone who reads, records or takes notes.

> [!NOTE]
> Zacess is in early development. The browser version is live at [app.zacess.com](https://app.zacess.com)
> and runs entirely on the device; the apps for each platform are still being built. What it does, the
> roadmap and how it works are on [zacess.com](https://zacess.com). Each part of the core is described in
> [docs](docs).

## What we are building first (v0)

- Open PDFs, images, Word (DOCX), PowerPoint (PPTX), OpenDocument text and slides (ODT and ODP), RTF, plain EPUB, HTML, Markdown and plain text
- Open Moodle course backups (MBZ) and IMS Common Cartridge course files (IMSCC)
- Read printed equations in pictures and step through any equation one part at a time
- Read XLS, XLSX, ODS, CSV and TSV files as tables with column headers
- Read chart data in PPTX, DOCX, XLSX, ODT, ODP and ODS as captioned tables
- Recognise text in 14 document languages and read QR codes and barcodes on the device
- OCR confidence highlighting, so a misread number or symbol is flagged for checking
- Reading profiles with presets for low vision, dyslexia, reduced visual clutter, screen readers and a
  gentle warm reading view
- Magnification and read aloud with word highlighting and personalised audio controls
- A reliable local library with autosave, version history and backups
- Accessible exports: HTML, EPUB3, DOCX and MP3

## How it fits together

```mermaid
flowchart LR
    In["Slides, PDFs, photos, web pages"] --> Core["zacess-core (Rust)"]
    Core --> Read["Reading view in your profile"]
    Core --> Listen["Read aloud"]
    Core --> Export["Accessible exports"]
    Core --> Lib["Local library, synced later"]
```

## Browser version

Open [app.zacess.com](https://app.zacess.com) in your browser. There is nothing to install and no account.
Files are read on your device.

### What it opens

- PDFs, images, Word and OpenDocument files, slide decks, spreadsheets, RTF files, plain EPUBs, saved
  web pages, Markdown and text files
- course files from Moodle (MBZ) and IMS Common Cartridge (IMSCC)
- text, formatted content or an image you paste
- a selection or a whole page sent by the [browser extension](apps/extension/README.md)

When you open a PDF, expand **Check results and how to fix them** under **PDF accessibility** for the
same local report as `zacess check`.

### What you can do

- Choose a reading profile, listen in the document language and export accessible HTML or EPUB.
- Make cards from a passage and review them when they are due.
- Add a translation you already have and read it in place of the original or beside it.
- Step through an equation one part at a time or read a printed equation from a picture.
- Record a lesson, a meeting or your own notes, with every few seconds saved as it goes.
- Read slides, boards and pages through your camera with Capture.

If you enable an online voice, its provider receives the text it reads.

### Keep a copy

Choose **Save to library** to keep a readable copy in this browser. **Home** brings you back to the place
you stopped. Export a backup before clearing site data or changing devices. Private windows may lose
their library when closed.

### Read offline

Under **Settings** then **Languages and offline**, wait for **Ready to use offline** before disconnecting.
For scans, choose the document language there and keep it first. See [reading offline](docs/browser-version.md#reading-offline).

[The browser guide](docs/browser-version.md) has the supported formats and languages.

## Check a PDF before sharing it

Run `zacess check file.pdf` with the local binary. Add `--json` for a structured report.
From the source tree try the following example. It exits 1 because the scan needs attention.

```sh
cargo run -q -p zacess-cli -- check tests/fixtures/handout-scan.pdf
```

The [PDF checker](docs/check.md) gives authors page numbers and fixes for Word,
PowerPoint and LaTeX. Files stay on the device.

## Planned layout

| Path | What lives there |
| --- | --- |
| `crates/zacess-core` | The Rust engine: document model, reading profiles, import, export |
| `crates/zacess-readers` | Shared Rust and WebAssembly readers for documents, spreadsheets and codes |
| `crates/zacess-cli` | The local PDF checker for authors |
| `crates/zacess-quality` | The scorer for the document quality test suite |
| `crates/zacess-wasm` | The core compiled to WebAssembly for the browser version |
| `apps/web` | The browser version: React, shadcn/ui and the core as WebAssembly. See [Browser version](docs/browser-version.md) |
| `apps/extension` | The browser extension for Chromium and Firefox that clips a selection or page into the reader. See [its README](apps/extension/README.md) |
| `apps/app` | The app for every platform (Tauri with a TypeScript interface, not started yet) |
| `workers/processing` | Python workers for heavy layout and OCR jobs (not started yet) |
| `tests/fixtures` | The document quality test suite and the sample audio, images and web pages for the speech and capture tests |
| `tools/accessibility` | The WCAG check run on exported HTML in CI |
| `tools/workflows` | The check that every workflow action is pinned to a commit and no checkout keeps its token |
| `docs` | The product plan and design notes |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Zacess is free software under the [GNU Affero General Public License v3.0](LICENSE).
