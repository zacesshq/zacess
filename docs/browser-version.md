# Browser version

The first usable slice of Zacess in a web browser, live at [app.zacess.com](https://app.zacess.com). The interface
lives in `apps/web` and the core reaches the browser through `crates/zacess-wasm`.

## Done when

The slice is done when all of these hold. Testing with screen readers and with disabled people is
the one item that cannot be checked here.

1. PDFs, images, DOCX, PPTX, ODT, ODP, RTF, plain EPUB, XLS, XLSX, ODS, CSV, TSV, HTML,
   Markdown, plain text and pasted text, HTML or images open on the device. A PDF page with no text
   layer and an image go through OCR. Doubtful words are marked exactly as the core marks them.
2. Opening shows its progress in a polite live region and any failure as an alert that says what
   happened and what can be opened.
3. The reading view is real HTML built by the core from the document (headings, lists, tables,
   image descriptions and equations), under the document's name as the only `h1`.
4. The core's presets and the controls for text size (up to 96 pt), line spacing, letter spacing,
   column width and colour theme change the reading view at once, are fully keyboard operable and
   are kept in this browser. The text reflows at every size and the page never scrolls sideways.
5. A reading ruler follows the pointer, the keyboard focus and the sentence being read.
6. Read aloud prefers a matching voice on the device. It has play, pause, stop, previous and next sentence and a speed
   control, highlights the sentence being read and starts from the paragraph last clicked or
   selected.
7. Accessible HTML and EPUB 3 downloads come from the core, in the current reading profile.
8. Links in a PDF, a web page, a Word file or a pasted address work as described under
   [Links](#links): real links, never shown by colour alone, listed above the document, read with a cue and
   never fetched by the app.
9. The app says on its home page and under About Zacess that every file is read in the browser and nothing is
   uploaded, makes no request to any other origin and keeps no account, cookie or analytics.
10. axe-core finds no WCAG 2.2 A or AA violations on the main screens, in jsdom and in Chromium.
    It finds no AAA contrast violation in the reading view either. Every control is labelled, focus is always
    visible, there is a skip link and landmarks, colour is never the only signal, motion follows
    the reduced motion setting and the layout works at 320 pixels wide.
11. Testing with VoiceOver, NVDA, JAWS, TalkBack and Orca is done by people who use them every day,
    before the first release.

## Layout

The app is a set of pages with one menu. On a wide screen (from 56rem, 896 pixels at the default text size) the menu
sits down the side. On a narrow screen it moves to the bottom, where a thumb reaches it.

The bottom menu has room for five pages. Cards is left out there. **Home** links to it and it opens at its address,
`/cards`.

On a very low screen, such as a phone on its side or a page zoomed a long way in, it scrolls with the page so it never
covers the words. The current page has a filled background and an underline.

| Page | Address | What it holds |
| --- | --- | --- |
| Home | `/` | Choose a file, take a photo, paste text or record audio. Below them are the last three saved documents with how far each has been read and the cards due today |
| Library | `/library` | Every saved document with its kind, when it was last opened and how far it has been read. Search, order, open, rename, delete and back up |
| Recordings | `/recordings` | The recorder and its recordings |
| Capture | `/capture` | [Capture](#capture): the camera pointed at a screen, a board or a page. A line says what each picture was. The slides so far are shown with their text in the reading profile and can be deleted one by one or saved to the library |
| Cards | `/cards` | In the menu on a wide screen. On a narrow one Home links to it. Cards due today and the cards of each document, which have an address of their own |
| Reader | `/reader` | The open document |
| Settings | `/settings` | Reading settings, app colours, read aloud, languages and offline, storage and about, each with its own address |

Every page has an address of its own. It can be saved as a bookmark or opened in a new tab. Each one opens without a
connection too once the app is kept. Links saved while addresses began with `#` still work. In the browser
extension the addresses keep the `#`, since no server answers there.

A saved document's address holds a random identifier and nothing else. Neither the address nor the browser's
history says what somebody reads. Loading or reloading a page asks our host for that address. The host sees the
identifier but never the document or its name. The back button, a reload and a new tab all work. Each page has one `h1`,
which takes the focus when the page opens. The tab is named after the page. A file can be dropped anywhere in the window.

In the reader the document comes first. Contents, Text, Voice, Translate, Cards and Download are buttons above it.
Each opens one tool beside the document on a wide screen or above it on a narrow one. Escape or Close puts it away
and gives the focus back. No tool is open to begin with.

| Part | What it shows |
| --- | --- |
| Colour mode | One button naming the current mode (System, Light or Dark) with its icon and a chevron. It opens a menu of the three modes with their icons. The chosen one carries a tick and is announced as checked. System is the default. The menu is a Radix dropdown with radio items: the arrow keys, Home and End move through it, Enter or Space chooses, Escape closes it and the focus returns to the button. The choice is kept under `zacess.theme` |
| Read aloud bar | With a document open, Play (Pause or Resume once reading), Stop, Previous sentence, Next sentence, Speed and the status line sit in one bar above the document that stays at the top of the viewport while the document is on screen. All of them can be reached without scrolling. Every button is at least 44 pixels square and named. The four buttons keep to one row on a phone. Below 360 pixels wide the names of Play and Stop are for screen readers only. The bar comes before the document in the tab order. The focus stays on the button pressed (Play becomes Pause in place). The page scrolls only when the sentence being read leaves the viewport, by the least distance that brings it back below the bar. It never scrolls when the sentence is already in view. Scrolling is instant so it follows the reduced motion setting. The voice and web address controls are under **Voice** |
| Recording bar | While a recording runs, its clock, level, Pause and Stop and save stay at the bottom of every page |

Links to the website are plain navigation, so the Content Security Policy needs no change for them.

## Architecture

```mermaid
flowchart LR
    File["File or paste"] --> Read["Browser readers: pdf.js, tesseract.js, mammoth"]
    Read --> Wasm["zacess-wasm (the core as WebAssembly)"]
    Wasm --> Doc["Document JSON"]
    Doc --> View["Reading view (React)"]
    Doc --> Export["HTML and EPUB downloads"]
    Profile["Reading profile"] --> Wasm
```

| Part | What it does |
| --- | --- |
| `crates/zacess-wasm` | Plain functions over strings and bytes (`lib.rs`, `links.rs`), tested natively, plus thin `wasm-bindgen` bindings (`bindings.rs`) built only for `wasm32` |
| `crates/zacess-readers` | Loads the WebAssembly reader for the selected document, spreadsheet or code when needed |
| PDF accessibility | A separate WebAssembly worker runs the same checks as the command line tool on the original PDF. We load it only for PDFs and keep the results separate from recognised text |
| [Web clipper](../apps/extension/README.md) | Opens a selection or page in the bundled reader and keeps the source in the document |
| pdf.js | Reads each page's text layer as positioned text and its link annotations. Pages with no text are drawn to a canvas for OCR |
| tesseract.js | Recognises images and scanned pages in a worker, with a confidence for every word |
| mammoth | Turns a Word file into HTML, which the core reads with the universal capture HTML reader |
| The core | Lays out positioned text and OCR words with the same layout analysis as the desktop, reads HTML, text and Markdown, applies the reading profile and writes the exports |
| React, shadcn/ui on Radix, Tailwind | The interface, rendered as real HTML |

Every document and profile crosses the boundary in its documented JSON form
([document model](document-model.md), [reading profiles](reading-profiles.md)). The reading view
uses the export's own markup in an `<article>` instead of `<main>`, with each heading one level
lower. The profile's style sheet is scoped to the view.

### What the browser build leaves out

`zacess-core` has a default `library` feature that brings in the SQLite library store
(`rusqlite`). The browser build turns default features off, so it uses IndexedDB for saved documents
instead of SQLite. The native build and every existing test keep the feature on and are
unchanged. The command line adapters (Tesseract, Poppler, liblouis, whisper.cpp) still compile for
WebAssembly, where starting a process is unsupported, so their detection finds nothing; the browser
build never calls them and the linker drops them.

WebAssembly in a browser has no clock, so the EPUB's `dcterms:modified` time is passed in by the
page through `ExportOptions::modified`.

### Building

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129   # must match the version in Cargo.lock
npm ci
npm run build -w apps/web    # the core, the OCR and PDF assets, a type check and the static dist
npm test -w apps/web         # Vitest, Testing Library and axe-core in jsdom
npm run check:browser -w apps/web   # the built app in Chromium, after npx playwright install chromium
```

`wasm-opt` from Binaryen shrinks the core further when it is installed. `npm run build` writes a
static site to `apps/web/dist` that any static host can serve; `public/_headers` carries the same
security headers for Cloudflare Workers static assets.

### Deploying

The browser version is served from `app.zacess.com` by Cloudflare Workers static assets, configured
in `apps/web/wrangler.jsonc`. No server code runs: Cloudflare serves `dist` with the `_headers`
rules and sends every unknown path to the app's single page.

```sh
cd apps/web
npm run build
npx wrangler deploy --autoconfig=false
```

## Browser library

Choose **Save to library** in the reader. We store the reader document, its language, profile and reading place under
a stable identifier. We do not keep the original file. The reading place is kept as you go.

Use **Update saved copy** to keep new reading settings or a translation. **Delete** and **Delete all documents** ask
first. The reader has **Delete saved copy** and **Close document** beside **Save to library**. Pictures in an open
document can be hidden or deleted from the list above it. Your own file is never changed.

The space shown is the byte length of the serialised backup, excluding database overhead. A backup is readable JSON.
Transfer it privately and choose Import library on another device.

IndexedDB lets us commit a whole import in one transaction. A conflicting identifier,
a stale revision or a quota error aborts the change. Version 2 gives version 1
entries a starting position and a revision. We request persistent storage on save.
Safari can decline and may evict inactive sites. Private browsing can refuse storage
or discard it at the end of the session. Clearing site data removes saved copies.
The extension and each site have separate libraries.

Saved documents can hold [cards and a revision path](study.md#cards-in-the-browser) and
[a translation](bilingual.md#in-the-browser) to read beside the original.
[Recordings](recording.md#in-the-browser) are kept in a store of their own.
[Equations](maths.md#in-the-browser) can be stepped through with the keyboard.
A [capture](#capture) is saved as one document with a page for each slide. One that is not
saved yet waits on the Capture page.

## Take a photo

Choose **Take a photo** on **Home** to open the camera in the page. Press **Take**, check the photo, then choose
**Use this photo** or **Take again**. Add as many as you need and open them as the pages of one document.
**Switch camera** appears when the device has more than one. The camera turns off after each photo. The photos stay
on the device. A browser that cannot show the camera uses the device's own camera instead.

## Capture

Open **Capture** from the menu, point the camera at a screen, a board or a page and press **Start the camera**. Its
address is `/capture`. While the camera runs, its picture is right under the title so you can aim it without
scrolling. The slides are read in the document language, which the page names with a link to change it.

Once a second we judge a picture from the camera with the core's [slide capture](capture.md#slide-capture). A line
under the controls says what each picture was. A polite announcement says when a slide is new, has a new step or comes
back. A slide that stays on screen is not announced again.

We read the text of each kept slide once and show it in your reading settings above the picture it came from. **Save
to library** keeps the capture as one document with a page for each slide.

**Take a photo** keeps the current view once, for a faint board or a page the capture would miss. It works without starting
the capture. **Delete slide** takes away one slide with its picture and text and can be undone. We skip that slide when the
camera sees it again. **Delete this capture** clears the whole capture after asking.

The camera stops and its light goes off when you press **Stop the camera**, go to another page, hide the tab or lock
the screen. A call or another app can hold the camera for a while. We say so and carry on when it comes back.

The slides seen so far stay and **Start the camera again** carries on. We keep the screen on while the camera runs
where the browser allows it. A blocked camera, no camera and a camera in use elsewhere each get a message that says
what to do.

We write each slide to this browser's storage as it comes. When the tab or the browser is closed before you save, the
Capture page lists the capture the next time. **Carry on** opens it with its slides and their text and **Delete**
takes it off the device after asking.

Saving to the library keeps the text and lets the pictures go. When there is no room to keep a capture as it goes, we
say so once and it stays in the open tab. The pictures and their text stay in this browser. How it works is under
[capture in the browser](capture.md#capture-in-the-browser).

A fake camera checks all of this in Chromium. A drawn camera checks the slides, a turned phone and a killed
browser in Chromium and WebKit. Flicker, rolling bands, the bend of a real lens, tuning the
thresholds and the battery and heat of a long capture still need a real projector and phone
([what needs a real projector and phone](capture.md#what-needs-a-real-projector-and-phone)).

## Reading offline

Open the reader while connected and wait for **Ready to use offline**.
We keep about 11.2 MB of app files in this browser. You can then close the tab,
open the same address without a connection and read, save or export documents.
You can add the reader to the home screen from your browser's menu.

An installed reader can also open files from the file manager. Where the browser and the system
support it, choose **Open with** and pick Zacess for any of the file types the file picker takes.
The browser may ask before it lets the reader see the file. The file opens in a window of its own
and stays on the device like any other. Chrome and Edge on a computer support it.

For scans and photos, open **Settings** then **Languages and offline**, choose **Document language** and use **Keep** before
going offline. The button shows the download size including the recognition
engine if needed. You can cancel a download. The first scan also keeps that
language when storage is available. **Delete** clears the language data.
The shared engine stays for other languages. For speech without a connection
choose an on-device voice.

Keep a backup of saved documents, save captures to the library and export recordings you need. Clearing
site data removes them along with the offline files. A private window can
forget them when closed. A browser that refuses storage can still use the
reader with a connection.

An update waits while the reader is open. Finish any recording or conversion
and save your work before closing the reader tabs. The next visit uses the
update. In a single idle tab you can choose **Update and reload**. We never
reload a tab automatically.

### How the offline copy works

The build writes a list of files and SHA-256 checks into `sw.js`. We keep only
complete releases. The worker looks up exact addresses under its own scope.
A visit to one of the app's pages, such as `/library`, is answered with the kept app.
It stores responses with the original security headers. We never put documents,
recordings, posted data or addresses with search parameters in the app cache.
The worker handles the app only on HTTPS or a local test server. The extension
has its own packaged files.

The recognition engine loads separately. We use Tesseract's existing IndexedDB entry for each language. We leave
language downloads out of the app cache.

Open a document and choose **Read a printed equation in a picture**. Choose a page or picture and draw a box around
the equation or enter its position and size in pixels. The first time you press **Read this as an equation** we fetch
about 134 MB from the same site. We check the data before using it and keep it in this browser if storage allows. Your
pictures stay on the device.

Check the signs against the picture before accepting. You can edit the LaTeX, step through the
reading or discard it. An accepted equation goes at the end of the document. Choose **Delete the
equation reader from this device** to clear the saved model. The clipper extension does not bundle
the model.

The browser also reads Word SmartArt, Moodle backups (`.mbz`) and Common Cartridge files
(`.imscc`). We list course files by name and read pages in the course outline. We do not open
the attachments or follow their links.

To retire the worker in a later release, stop registering it in the new page
and serve a small replacement at the same `sw.js` address and scope. Let it
wait for old tabs to close. On activation delete only the `zacess-app-` and
`zacess-ocr-` caches for that scope and call `self.registration.unregister()`.
Give it no fetch handler. Keep serving that replacement with revalidation so
people who were offline can receive it. Leave IndexedDB and local settings alone.

Run `node apps/web/scripts/check-offline.mjs` from the repository root after
a normal build. It stops the local server before reloading the reader.

## Privacy

- Files are read in the page and never uploaded. There is no account, no cookie and no analytics.
- The built page carries a Content Security Policy that allows scripts, styles, fonts, workers and
  requests from its own origin only (`connect-src 'self'`). The browser check records every request
  and fails if one leaves the origin.
- The OCR worker, its WebAssembly engines and the language data, the pdf.js worker,
  character maps, standard fonts and image decoders and the Atkinson Hyperlegible fonts are all
  served by the app itself. Nothing is loaded from a third-party CDN.
- tesseract.js keeps the language data in the browser's IndexedDB after the first use, so OCR
  works offline afterwards.
- Show online voices is off by default. An online voice sends the text it reads to its
  provider. We save the preference and only offer voices matching the document language.
  On-device voices come first.
- The microphone is used only by Recordings, after the browser has asked. The sound is written to this
  browser's storage and nowhere else. The security headers allow the microphone to this origin alone.
- The app opens the camera only after **Start the camera** or **Take a photo** is pressed.
  The browser asks the first time. Each picture taken by Capture is judged and read in the page. One picture of each slide is written to
  this browser's storage with its text until the capture is saved to the library or removed. The saved document
  holds the text alone. Nothing is sent. The security headers allow the camera to this origin alone (`camera=(self)`).
- Settings (the reading profile, the app colours, a voice for each language, speed,
  link reading and whether each part of an equation is spoken) are kept in `localStorage`. Every read and write is guarded so the app still works when storage is blocked.

### Document language

The 14 document languages are English, Polish, Romanian, Panjabi, Urdu, Portuguese, Spanish,
Arabic, Bengali, Gujarati, Italian, French, German and Simplified Chinese. The public interface
is in English. Accented and right-to-left test interfaces only appear in development and tests.

Choose the document language before opening a scan or photo. The first image or PDF page without
text requests just that language model from the app. Tesseract caches it in IndexedDB if the browser
allows storage. Clearing site data removes the cache. A change of language affects read aloud and
the reading direction immediately. Reopen a scan to run recognition again.

We list the language tags, directions and Tesseract codes in `apps/web/src/open/languages.json`.
The asset script copies the `4.0.0_best_int` models from the matching `@tesseract.js-data` packages.
Adding a model also needs a package dependency and a translated name in the web catalogue.
The interface language is independent.

## Links

| Source | How links are found |
| --- | --- |
| PDF | pdf.js reads the page's Link annotations. A text item that crosses a link area is split at the area's edge: a word belongs to the link only when most of its width lies inside the area, so a neighbouring word the box merely touches is left out. A run is linked only when most of its width lies inside the area. A bare address typed into the text is linked as it is in pasted text. Links to places inside the PDF have no address and stay plain text for now |
| Web page, pasted page, Word file | The core's HTML reader keeps `<a href>` as it does for universal capture |
| Text, Markdown, pasted text, text in a PDF | A bare `http://` or `https://` address becomes a link on exactly that address. A bare email address or `mailto:` address becomes a `mailto:` link. Trailing `.`, `,`, `;`, `:`, `!`, `?`, quotes and closing brackets are left out, except a closing bracket the address itself opened |

In the reading view:

- Only `http`, `https` and `mailto` addresses are links. Anything else, including `javascript:`,
  `data:`, `ftp:` and in-page addresses, is turned back into plain text.
- A link is underlined and followed by a small external link icon, so it is never shown by colour
  alone. It opens in a new tab with `rel="noopener noreferrer"` and says "(opens in a new tab)" to
  screen readers.
- The full address appears in a small box beside the link under the pointer or the keyboard focus.
  The box can be hovered and is dismissed with Escape.
- A "Links in this document" button opens a list of every link with its text and address, in
  reading order. Choosing one moves the focus to that link in the document.
- Read aloud says a link's text followed by "(link)" and never the address, unless "Read web
  addresses aloud" is switched on. A link written as a bare address is read as "a web link".
- The app never fetches, prefetches or previews a linked page. A link is only followed when the
  person activates it.
- Both exports keep the links.

## Phones and tablets

The app is laid out and operated for touch as well as for a mouse and keyboard.

- The page uses `viewport-fit=cover`. The header, main area and footer pad themselves with
  `env(safe-area-inset-*)`, so nothing sits under the notch, the rounded corners or the home bar.
  The reading view's minimum height uses `svh`, so it does not jump as the address bar moves.
- Every control is at least 44 by 44 pixels: buttons of every size, the switches (a 44 pixel box
  around the drawn track), the slider thumbs (a 44 pixel thumb drawing a smaller ring), the voice
  list, the footer links and the About link. Links inside the document's own sentences keep their
  size, as WCAG allows.
- On a touch screen a slider's track lets the page scroll and only its thumb drags, so swiping
  through the settings never changes a value by accident. A mouse can still press anywhere on the
  track and the keyboard is unchanged.
- The voice list draws its own chevron, because Safari ignores a minimum height on a select it
  draws itself. Every text field and the select are at least 16 pixels, so Safari does not zoom in
  on focus.
- The file button lists the [supported formats](#done-when) by media type and extension
  so iPhone and Android pickers can offer them. On a touch screen a "Take a
  photo" button opens the rear camera (`accept="image/*"` with `capture="environment"`) and the
  picture goes through text recognition like any image. A photo keeps the turn stored in its file
  and is drawn no larger than 12 million pixels, under the limit Safari puts on a canvas.
- Read aloud speaks its first sentence inside the tap on Play, which iPhone and iPad require. It
  does not cancel first when nothing is speaking. The voice list fills on `voiceschanged` and is
  also looked at again for a few seconds, for WebKit builds that fill it without the event.
- An export is saved with the `download` attribute. A browser without it opens the file instead.
  The file's address is kept for a minute because Safari can read it after the tap returns.
- The colour mode menu keeps 8 pixels from the screen edge. The full address of a document link
  shows on focus, so tapping the link in the links list shows it too.
- A web app manifest, an apple-touch-icon and light and dark theme colours let the app be added to
  a home screen. The service worker keeps the app available offline.
- Capture asks for the rear camera and plays it muted and in line (`playsInline`). An iPhone then
  does not open it full screen. The camera picture sits right under the title and takes at most 40% of
  the screen's height. Each slide's picture takes at most half. The camera stops when the screen locks.
  The page keeps the screen on through the Screen Wake Lock API where the browser has it. Elsewhere
  it asks the person to turn off auto-lock. A phone may close a tab that is out of view, which is why
  each slide is stored as it comes.
- pdf.js, tesseract.js and mammoth still load only on the first file that needs them.

### What was checked

With Playwright device profiles (touch, mobile viewport and device scale) in light and dark, in
both WebKit (the engine every iPhone and iPad browser uses) and Chromium:

| Size | Profiles |
| --- | --- |
| Phones | iPhone SE (320 and 375), iPhone 14 (390), iPhone 15 Pro Max (430), Pixel 7 (412), Galaxy S9+ (320) |
| Tablets | iPad Mini (768 portrait, 1024 landscape), iPad Air (820 portrait, 1180 landscape), iPad Pro 11 (834), iPad Pro 12.9 (1024 portrait, 1366 landscape) |
| Zoom | 200% page zoom on a 390 pixel phone (195 pixels of layout) and 200% text on a 390 pixel phone |

We checked:

- **At every size:** no sideways scroll, no control under 44 pixels, no text field under 16 pixels, the menu in
  reach from 320 pixels, axe-core with no WCAG 2.2 A or AA violation, the colour mode menu opened and chosen by tap
  without leaving the screen and each reader tool opened and closed by tap
- **On an iPhone and an iPad profile in both engines:** a photo through the camera input and OCR, a PDF, a Word
  file, Markdown, a web page and pasted text opened, a profile chosen by tap, the links list tapped to the address,
  read aloud started from the tap, both downloads and no request to another origin
- **In Chromium:** a touch on a slider's track was checked to leave the value and a drag of its thumb to change it

Only a real device shows the camera, Capture in front of a real projector, the system share and
save sheets, the installed home screen app and the real voices.

## Checks

| Check | Where |
| --- | --- |
| The wasm-facing functions | `cargo test -p zacess-wasm` (native) |
| Opening text, HTML and Word fixtures, profiles, exports, voices, read aloud, links, the colour mode menu, moving between pages, the reader's tools, the privacy statement and keyboard use | `apps/web/src/test/*.test.tsx` with Vitest and Testing Library |
| axe-core, WCAG 2.0, 2.1 and 2.2 A and AA, on every page, an open document, each reader tool, the dark theme, an error, the colour mode menu and the links list | `apps/web/src/test/a11y.test.tsx` and `links.test.tsx` (jsdom has no layout, so contrast is checked in Chromium) |
| Every page and reader tool in Chromium and WebKit at 320, 390, 768 and 1440 pixels, light and dark: axe, one `h1`, no sideways scroll, controls at least 44 pixels and nothing covering the focus. Then addresses, history, reload, the reading place and a recording that runs across every page with the space left in words and is then found by the library search | `apps/web/scripts/check-pages.mjs` |
| The built app in Chromium at 1280 and 375 pixels, light and dark: opening a text file, a PDF with a link annotation and a scan through OCR, a preset change, an HTML export, both high contrast, both deep contrast and both warm themes, axe including AAA contrast in the reading view, no sideways scroll at 96 pt and no request to another origin. Then WebKit on iPhone SE, iPhone 14, iPad Mini and iPad Pro 11 landscape profiles in light and dark, then Chromium on a Galaxy S9+: axe on the first screen, an open document and both high contrast themes, no sideways scroll, every control at least 44 pixels, text fields at least 16 pixels and the camera control | `apps/web/scripts/check-browser.mjs` |
| The library, cards, reading in two languages and stepping through every equation of six formats with the keyboard, in Chromium and WebKit, with axe and 44 pixel targets | `apps/web/scripts/check-local.mjs` |
| A recording that survives a killed browser, then plays, exports and is removed, with a two-hour one exported whole, in Chromium and WebKit | `apps/web/scripts/check-recording.mjs` |
| Paste text in Chromium with the clipboard allowed: words, a copied web page and a picture each open in one press from the mouse or the keyboard. The box and its reason when Chromium or WebKit refuses the read or cannot read the clipboard. With the extension built, the packaged reader with no clip waiting, a page it could not clip and a selection with no words | `apps/web/scripts/check-paste.mjs` |
| The Capture page with a mocked camera: the words for each picture, what is announced and what is not, the pictures kept, each slide read once in the reading profile, the camera turned off on Stop, on leaving, on hiding and when it is taken away, the failure messages, keeping the screen on, saving, a capture that was cut off, full storage, axe and the accented and right-to-left test languages. Then the camera playing muted and in line, the camera picture and slide picture heights, the camera running on with the screen kept on while its picture is hidden and a screen reader skipping the hidden video. Last the picture shown again with pictures still taken | `apps/web/src/test/lecture.test.tsx` and `lecture-phone.test.tsx` |
| Capture in Chromium with its fake camera playing the fixture slides: the words and announcements, the text read, saving and opening the capture, the camera light going off, the failure messages and the whole flow offline. In Chromium and WebKit with a drawn camera: a small slide, a turned phone and a capture carried on after the browser was killed. With axe, 44 pixel targets and the low vision checks at 320, 360, 390 and 1280 pixels | `apps/web/scripts/check-lecture.mjs`, with the video written by `apps/web/scripts/lecture-video.mjs` |
| The browser build of the core | `cargo clippy -p zacess-wasm --target wasm32-unknown-unknown` |

CI runs them in the "Browser version" job. The recording check runs there in Chromium and WebKit.
The paste check runs after the extension is built and covers the packaged reader too. Most of the capture
check runs in Chromium alone, since only its fake camera can play a video file.

## Sizes

The sizes below are approximate. The last column gives the first use of each component.
The offline copy includes the app code, fonts and pdf.js files from the first visit.

| Part | Size | Gzipped | Loaded |
| --- | --- | --- | --- |
| The core (`zacess_wasm_bg.wasm`, after `wasm-opt -Oz`) | 758 KB | 293 KB | At start |
| App JavaScript (React, Radix and the app) | 500 KB | 157 KB | At start |
| pdf.js and its worker | 420 KB and 1.2 MB | 125 KB and 366 KB | On the first PDF |
| mammoth | 301 KB | 92 KB | On the first Word file |
| tesseract.js and its worker | 17 KB and 109 KB | | When keeping a language or opening a scan |
| One tesseract engine (of three copied, chosen by the browser's SIMD support) | 3.9 MB | | When keeping a language or opening a scan |
| OCR data | About 0.7 to 3 MB per language (compressed) | | When keeping a language or opening a scan |

## Known limits

- Machine translation, braille export and whiteboard capture are not in this
  slice. Braille needs liblouis built for WebAssembly.
- A tab cannot use the camera or record sound while the screen is locked. We say so and count the sound that
  was missed.
- The saved document holds the text
  of each slide's last step without the pictures. The slides are not yet placed on the
  [timeline](timeline.md). Flicker, rolling bands, the thresholds and battery and heat
  still need [a real projector and phone](capture.md#what-needs-a-real-projector-and-phone).
- A PDF with no text layer is recognised at about 144 dots per inch, lower than the desktop's 300,
  to keep memory use in the browser modest.
- Positions inside a PDF text item are estimated from its width, so a link area that starts or ends
  inside a word links the whole word.
- The Dyslexia-Friendly preset names Lexend, which is not bundled yet; the reading view falls back
  to the system sans-serif font.
- Pausing cancels the current sentence and resuming starts it again, because pause and resume are
  unreliable in several browsers.
- The browser can remove offline files under storage pressure. Reconnect to keep them again.
- The Content Security Policy for workers is set by the `_headers` file on the host; a server
  without it relies on the policy in the page.

## Other files and codes

We load four WebAssembly readers on demand. PPTX, ODT, ODP and plain EPUB share an archive
reader. EPUB follows the spine and PowerPoint follows the presentation order. RTF opens as
text. XLS, XLSX, ODS, CSV and TSV open as tables. Each sheet has a caption and its first row
supplies the column headers. We use stored values and never run macros or calculate formulae.

We look for QR codes and linear barcodes in pictures, rendered PDF pages and embedded pictures
in presentations, Word documents and OpenDocument text. We show decoded content without following it.
Legacy binary PowerPoint, encrypted books and exact slide layouts are outside this reader.
