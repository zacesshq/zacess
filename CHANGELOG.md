# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- A PDF with three columns reads down one column and then the next. A short introduction above the columns no longer mixes them.
- Columns set close together keep their own sentences. Lines from two columns are no longer joined into one.

## [0.10.0] - 2026-12-23

### Added

- **Take a photo** works on a computer with a camera as well as on a phone. Check each photo, take it again or add more, then open them as the pages of one document.
- **Take a photo** on the Capture page keeps the current view once. Use it for a faint whiteboard or a page the capture would miss.
- Switch between cameras when the device has more than one.
- Delete one slide or the whole capture before you save it. A deleted slide does not come back when the camera sees it again and can be undone.
- Hide or delete a picture in an open document. Delete an accepted equation or the photo it was read from. Your own file is never changed.
- Delete all recordings at once. Delete a finished recording from the Library too.
- Close an open document or delete its saved copy from the reader.

### Changed

- The app has a calmer look with a light menu, thinner lines and yellow kept for the current page and the main button. Text stays at 7:1 or higher.
- The app speaks to everyone who reads, records or captures. **Lecture** is now **Capture** and **Study** is now **Cards**.
- Every page has a normal address of its own, such as `/library` and `/capture`. Links you saved with a `#` still open the right page.
- **Capture** puts the camera first while it runs. The slide on screen now is repeated above the others only once there is more than one.
- **Capture** is in the menu on a phone. **Cards** is one press away on Home.
- **Delete** is the word for anything that goes for good.
- The reader starts with the document. The tool that reads an equation from a picture sits below it and the count of blocks is gone.
- On a phone the Zacess logo heads Home. **Play** and **Stop** show their words beside their icons on all but the smallest phones.
- Our guides are easier to read. Long paragraphs are split up and the README lists what the browser version opens and does.

### Fixed

- An opened document starts with its first lines in view. Its title and buttons show above them where the screen has room. Before this the Play bar covered the first heading on a phone and the title was scrolled away on a small laptop.
- On the Capture page the camera picture is right under the title while the camera runs. You can aim it on a phone without scrolling. Before this it sat below the buttons, off the screen.
- **Recordings** keeps to one line in the menu of a small phone.

## [0.9.0] - 2026-12-23

### Added

- With Zacess installed from the browser you can open a file in it straight from the file manager with **Open with**, where the browser and the system support that.
- When your browser has not promised to keep a recording, we say so once it is saved and under the list. Export it to keep it.
- A lecture is kept in this browser as it goes. When the tab or the browser closes before you save, the Lecture page gives it back with its slides and their text. Before this it was lost.

### Changed

- A short equation such as `1+2=3` is read aloud and exported as an equation even when the scan has no spaces in it. A range such as `n=10-20` stays as text.
- OpenDocument text keeps its heading levels. The title of an OpenDocument slide is a heading and appears in the outline.
- The category names in a chart's table are row headings. A screen reader can say which category a value belongs to.
- The command line finds QR codes and barcodes in the pictures of a Word file, as the browser version already did.
- Lecture takes as long to judge a picture at the end of a long lecture as at the start. Before this it slowed down with every slide.

### Fixed

- A screen reader hears when we cannot keep the screen on during a lecture or a recording. Before this the line was only shown.
- A recording stopped straight after it started could keep the screen on. We let the screen sleep once the recording has stopped.
- When the camera or a recording stops while the page is out of view, a screen reader hears why on your return.
- When a call or another app holds the microphone during a recording, we say so and count the time as missed. Before this it was saved as silence with no word about it.
- A recording stopped right after the device wakes keeps the time it missed.
- When a call or another app holds the camera during a lecture, we say so and carry on once it is back. Before this the last picture was judged as the same slide over and over.
- Lecture finds the slide in the camera's picture and straightens it before judging it. Before this a slide that filled only part of the picture, was tilted or was seen from one side was often taken for the slide before it.
- Slides that share a template are kept apart. Before this a slide with the same title bar and layout often took the place of the one before it.
- A slide that keeps changing, such as a page written on by hand, is kept as it was last seen. Before this nothing after its thirtieth change was kept.
- Turning the phone part way through a lecture no longer stops the camera.
- Greying out the earlier bullets or dimming the lights no longer starts a new slide.

## [0.8.1] - 2026-12-23

### Changed

- The first equation reading in a picture shows how much of the 134 MB download has arrived, with a bar and a percentage. A screen reader hears it in steps of a tenth.
- A build takes the equation model files from a cache checked against their SHA-256 before it tries Hugging Face. When no copy can be found the build stops and says which file to fetch and where it goes. CI keeps the files in its own cache.
- Oxlint also checks the browser build's scripts and the equation worker.
- A new test opens a Word file with over 20 MiB of pictures. The browser check opens one with about 13 MiB of real pictures in Chromium. Before 0.8.0 about 7.5 MiB was the most a Word file could hold. Another test shows the Word element count leaves out chart caches, custom XML and the glossary, which the Word reader never parses.

### Fixed

- Paste text with only formatting on the clipboard opens the paste box and says nothing readable was found, in place of an alert asking for text.
- The README and the capture, braille, import and browser guides match what the code does now.

## [0.8.0] - 2026-12-22

### Added

- We read Word SmartArt as lists in the browser. Open a Moodle backup (.mbz) or Common Cartridge (.imscc) to read the course outline and its pages.
- Choose a printed equation in a picture or PDF, check the reading and add it to your document. The first reading downloads about 134 MB. We keep the reader on the device for offline use.
- Home has a link to start Lecture, so it is one press away on a phone, where the menu keeps five entries.

### Changed

- A browser check walks every page and tool in Chromium and WebKit with reduced motion turned on and fails if anything animates, transitions or scrolls smoothly.
- The browser build now runs Oxlint on TypeScript and React in continuous integration.
- We check message keys in sentences with links and buttons. The build checks the page description and the message shown without JavaScript against the catalogue.
- We check every document quality category even if one disappears from both the fixture list and the baseline.
- Translators can choose where the licence link, revision step status and document summary go in each sentence. They can also put equation instructions, study goals and translation warnings in the order their language needs.
- Restoring a backup into a library that already holds some of its documents adds only the new ones. The saved copies stay as they were and we say how many we left alone.

### Fixed

- Sheets keep short rows and read semicolon separators. We use the app language for chart and course labels when the file supplies none. Word equation marks cannot repeat an oversized namespace.
- In a revision download, titles, headings and card fronts stay plain text. Diagram helpers only open files inside the asset folder. We check font names before writing styles and fall back to the equation source for malformed MathML or unsafe colours.
- A failed library import leaves the previous library intact, even if storage runs out during a write.
- Lecture recognises a dark slide after a fade in WebKit.
- We keep the words beside a QR code without reading its pattern as text.
- Opening a translation or returning from a study card puts the focus on the right passage. The skip link clears the reading bar and a long equation scrolls in its own space. Bilingual downloads use the same minimum column width as the reader.
- Keyboard focus on the skip link stays visible in Windows high contrast. We check the reader at 400% zoom with wider text spacing and test recording on a 320 pixel phone.
- One damaged byte no longer spoils accents in UTF-8 text. Empty Word and HTML files get the empty file message. We recognise PDFs after leading spaces or a byte order mark and reject UTF-16 files with too many damaged characters.
- Downloads without a file ending open by media type. A PDF found by its contents gets the same accessibility report as one named with a PDF ending.
- Word pictures keep their descriptions without filling the text limit. We stop before passing more than 500,000 XML elements to the Word reader.

## [0.7.0] - 2026-12-22

### Added

- Lecture mode. Open Lecture, point your camera at the projector and press Start the camera. We say in words when a slide is new or gains a step, read each slide once in your reading settings and save the lecture to your library as one document with a page for each slide. The pictures stay on your device and the camera turns off when you stop, leave the page, hide the tab or lock the screen.
- Paste text reads the clipboard in one press. Words, a copied web page or a picture open straight away. If the browser says no we open the paste box and say why.
- The extension adds right-click items to clip a selection or the whole page.
- The Library lists your recordings in a section of their own. Its search finds them by name, with or without accents.
- The recording bar shows the space left on every page and says once when space is running low.
- SmartArt diagrams in PowerPoint and Word read as nested lists in the place they stand, captioned with the diagram's alternative text.
- RTF files keep their headings, lists and bold text.
- The command line opens Moodle backups (`.mbz`) and Common Cartridge files (`.imscc`) as a course outline with each page and file read in turn.
- The PDF accessibility report reads in the language you choose for the app. In English it says exactly what `zacess check` says.
- Minus and plus buttons on every slider, so no setting needs dragging.

### Changed

- Show answer in Study moves the focus to the answer, so a screen reader reads it out.
- After Cancel, Keep, Rename or Remove the focus goes back to the row's own button or the next row.
- Opening a part of the settings moves the focus to its heading and names it in the tab title.
- Read aloud says only play, pause and stop. Photo says when it has read an equation. Keeping a language offline says when it starts, how far it has got and when it is done.
- Side by side reading puts the two languages beside each other only when each column holds about 20 characters at your text size and letter spacing. Otherwise they stack.
- Every error carries the problem icon and a border as well as its colour.
- The reading ruler and the marks on unclear words reach 7:1 contrast in every theme.
- A focused control is never left under the read aloud bar or the recording bar, even at 400% zoom.
- Recording names hold up to 120 characters.

### Fixed

- A Word file built to unpack to far more than its size is refused before it can use up your device's memory. Word files with large pictures, video or embedded files still open.
- A page or book you download never loads anything from another site, even from a restored backup.
- Restoring a library backup checks every item before it stores any, so a refused backup leaves your library as it was.
- Study cards exported for Notion can no longer run as spreadsheet formulas.
- Text files saved as Unicode in Windows Notepad or in an older Windows encoding open with the right letters.
- A PDF with no file ending or the wrong one opens as a PDF. An empty file says it is empty. A file named as text that holds something else says it is not text.
- A recording that stops because a part could not be saved says why: the device is full, it was removed in another tab or the browser refused the save.
- Text in the app never shows undefined, null or NaN in place of a missing name or number.
- Download names made from a long title no longer end in a stray hyphen.
- Presentations and OpenDocument files with deeply nested paragraphs open straight away.

### Security

- Every action in our workflows is pinned to a commit. EPUBCheck is checked against its checksum and pull requests run a dependency review and `cargo audit`.
- The browser version sends Strict-Transport-Security, Cross-Origin-Resource-Policy and a fuller Permissions-Policy.

## [0.6.0] - 2026-12-16

### Added

- We keep the reader available offline after a first visit. Choose a language
  to keep for scans. Updates wait until you finish your work.
- The app has a home page and pages for your library, recordings, study, the reader and settings. One menu reaches all of them. On a phone it sits at the bottom of the screen.
- Home brings back the last documents you opened at the place you stopped and shows the cards due today.
- Search and order the library. Each document shows how far you have read.
- A list of contents in the reader, built from the headings.
- A recording stays in view with Pause and Stop on every page.
- Every page and saved document has its own address. The back button, a reload and a new tab all work. The address never says what you read.

### Changed

- The document comes first in the reader. Text, voice, translation, cards and downloads open beside it one at a time.
- We keep your reading place as you go. Update saved copy now keeps only your settings and translation.
- Record a lecture is now Record audio, as it suits meetings, talks and your own notes too.

### Fixed

- A late reply from storage no longer takes keyboard focus away from Show answer in Study.

## [0.5.0] - 2026-12-16

### Added

- Download the original, the translation or both together as HTML or EPUB. Paired passages sit side by side when there is room. A number that differs keeps its warning.
- Read equations written between dollar signs in Markdown files. Prices, shell variables and code stay as they are.
- Equations inside a translated sentence show as mathematics, step and read aloud as they do in the original.

### Changed

- `zacess check` lays out its report for a narrow window, a pipe or a screen reader. The JSON is the same as before.
- Code blocks in Markdown files keep their lines and spacing.

### Fixed

- The recording clock counts every second. It used to move only when a few seconds of sound were saved.
- If the microphone stops giving sound during a recording, we say so.

## [0.4.0] - 2026-12-16

### Added

- Check PDF accessibility in the web reader. We show the same findings, page numbers and repair steps as the command line tool.
- Clip a selection or page into a local reader tab in Chromium or Firefox. Paste an image or formatted text and see where it came from.
- Read equations from Word, PowerPoint, OpenDocument, EPUB and web pages. They show as real mathematics, are read aloud in words and stay in both exports. The extension keeps them too.
- Step through an equation one part at a time with the arrow keys or with buttons and hear any part or the whole.
- Save documents in this browser with their reading place and profile. Export the library to one file and bring it back on another device.
- Make study cards from a passage, review them when they are due, set a goal and follow a revision path. Cards export for Anki and Notion.
- Add a translation you already have. Read it in place of the original or beside it and keep your place when you change over. Numbers that differ between the two are pointed out.
- Record a lecture in the browser. Every few seconds are saved as you go, so a crash loses only the last moments. Nothing is uploaded.
- Choose a voice for each language.
- The document quality suite scores equations by structure, so a lost fraction shows up even when every letter survives.

### Changed

- The native Word reader finds headings by their outline level.

### Fixed

- A document can no longer carry markup inside an equation that would run or load something.
- An equation written to nest without end no longer closes the app.

## [0.3.0] - 2026-12-15

### Added

- Check a PDF locally for tags, title, language, selectable text, heading levels and reading order. The command gives page references and repair steps in plain text or JSON.
- Read chart values in Office and OpenDocument files as labelled tables with read aloud support.
- The browser interface is ready for translation. English is the only public interface language. Development builds include accented and right-to-left test languages.
- Choose one of 14 document languages for text recognition and read aloud. We download only the recognition data you use and cache it on the device. Matching voices on the device come first. Online voices remain off by default.
- Open PowerPoint slides (PPTX), OpenDocument text and slides (ODT and ODP), rich text (RTF) and plain EPUB books. Excel and OpenDocument spreadsheets (XLS, XLSX and ODS) and CSV and TSV files open as tables with captions and column headers.
- Read QR codes and barcodes in images, PDFs and pictures in slides and handouts. We show the contents without following the address.
- The document quality suite has the same short write-up at single, 1.5 times and double line spacing, all scored against one answer. The baseline covers all three. A test checks that the three come out as the same heading and paragraphs, so loose leading can never again split a paragraph into its printed lines unnoticed.

### Fixed

- We enlarged the footer link target. The read aloud bar scrolls with the document when it would cover more than a third of the screen.
- The capture version test now uses fixed text so differences between Tesseract versions cannot change the result. The quality suite still checks real text recognition.
- The number and symbol score counted the article "A" as amps. A unit written as letters now counts only straight after a number. The spacing fixtures hold no numbers, so they are no longer scored on them. The baseline is updated to match.
- The fixtures README has a row for `notes-technical.pdf`, which it had left out.
- Routine tidy-up.

## [0.2.0] - 2026-11-08

### Added

- Warm Dark (cream on warm dark brown) and Warm Light (dark brown on warm paper) reading themes that match the Warm code themes, for readers who find the high contrast themes too intense. Text sits at about 12:1 and links stay at 7:1 or more on the page, the reading ruler and the low-confidence background, in the core, both exports and the browser version. A Gentle Warm preset reads in Warm Dark at 14 pt with 1.6 line spacing, wider paragraph spacing, a 65 character column and no ruler. Profiles saved with earlier themes load unchanged.
- The `export` example takes `gentle-warm`, `warm-dark` and `warm-light`. CI exports the sample documents in both warm themes, checks the HTML and runs EPUBCheck on the EPUB files. The browser check reads in both warm themes with axe's AAA contrast rule.

### Changed

- The README lists the Gentle Warm preset. [docs/reading-profiles.md](docs/reading-profiles.md) adds the preset, both warm themes and their measured colours. [docs/browser-version.md](docs/browser-version.md) lists both warm themes among the browser checks.
- SUPPORT.md gives support@zacess.com for help with the reader or the browser version and for private accessibility reports, as does the accessibility barrier form, with contact@zacess.com kept for anything else.

## [0.1.0] - 2026-11-03

The first tagged release. The version is shared by the Cargo workspace, the browser version and the app placeholder, so the website's documentation can point at a tag instead of `main`.

### Added

- Deep Contrast Dark (white on black with a yellow focus ring) and Deep Contrast Light (black on white with a red focus ring) reading themes that match the Deep Contrast code themes, with 21:1 text contrast and links at 7:1 or more on the page, the reading ruler and the low-confidence background, in the core, both exports and the browser version. Profiles saved with earlier themes load unchanged.
- A copyright line in the browser version's footer and footer links to the documentation, privacy, accessibility, security and contact pages on [zacess.com](https://zacess.com), the source code and the issue forms, in the website's order. Every footer link leaves the app without passing its address on. The accessibility tests now cover the footer landmark, its links, their order and keyboard reach.
- CI, release and licence badges on the README.

### Changed

- Community files follow the [AI policy](https://github.com/zacesshq/.github/blob/main/AI_POLICY.md): pull requests declare AI use and issue forms ask whether AI helped. Security reports go to security@zacess.com.
- CI also runs on a push to `main`, so the README badge reports the state of the default branch. The document quality job compares against the base branch's baseline only when there is one.
- Routine tidy-up.

## 2026-10-19

### Added

- High Contrast Dark (white on black) and High Contrast Light (black on white) reading themes that match the High Contrast code themes, with 21:1 text contrast, in the core, both exports and the browser version. Profiles saved with the original four themes load unchanged.
- A hide and show control for the settings panel, a colour mode menu with System as the default and links to the website in the browser version.
- Phone and tablet support in the browser version: touch sized controls, a Take a photo button, safe area spacing, an installable manifest and checks on WebKit and Chromium.
- Read-only copies of `crates/zacess-core`, `crates/zacess-quality` and `apps/app` in the `core`, `quality` and `app` repositories, each with its own README and licence.
- Issue forms for bugs, feature requests and accessibility barriers, a pull request template with an accessibility checklist, CODEOWNERS and Dependabot.
- The changelog, code of conduct, security policy, support guide, licensing notice, EditorConfig, Git attributes and markdown linting.
- A Cloudflare Workers config for serving the browser version at `app.zacess.com`, with deploy steps in [docs/browser-version.md](docs/browser-version.md).
- The first browser version in `apps/web`: open a PDF, an image, a Word file, a web page or pasted text on the device, read it in a reading profile, listen to it and download accessible HTML or EPUB. The core reaches the browser as WebAssembly through `crates/zacess-wasm`.
- Universal capture: web clips, shared text, images and files go straight into the library's inbox.
- Bilingual reading that keeps the reading place across languages, with translation behind the labelled helper rules.
- Study decks, revision paths and plans with FSRS scheduling, stored in the library, plus the complete set of exports.
- Lecture capture: crash-safe audio recording, on-device transcription with live captions, slide and build step detection from projector frames, whiteboard and notes capture with versions and search, all joined on one timeline.
- Answers to questions from the student's own material with sources.
- Labelled helpers for diagram descriptions and simpler explanations.
- Local-first sync built to the agreed conflict rules.
- Braille-ready export through liblouis with safe pages and checked cells.
- A maths and engineering mode.
- The local library with autosave and version history.
- Accessible HTML and EPUB 3 export.
- Import from PDFs with a text layer and from images with OCR and a confidence for every word.
- Reading profiles with presets.
- The document model.
- The document quality test suite and its scorer, run on every pull request.
- The Cargo and TypeScript workspace with CI.

### Changed

- Documentation links point to [zacess.com](https://zacess.com) for the roadmap, privacy commitments and how Zacess works.

### Fixed

- The README says the browser version is live at app.zacess.com and links to it.
- A PDF set at 1.5 times or double line spacing now keeps its paragraphs together instead of giving every printed line its own paragraph, so read aloud no longer speaks fragments.
- The read aloud controls in the browser version now sit in a bar above the document that stays in view. The page now only scrolls when the sentence being read leaves the viewport instead of jumping back to the document.
- A PDF link area no longer pulls in neighbouring words it only touches. Bare web and email addresses in PDF text are linked like pasted text.
- A braille translator that rejects its tables and exits before reading the text now reports its own error. Before this the write failed with a broken pipe and the run could fail at random.
- The repository link in `Cargo.toml` now points at this repository.
