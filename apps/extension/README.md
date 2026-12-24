# Read a web page in Zacess

Select text or leave the selection empty to take the main part of the page.
Choose **Read the selection or page in Zacess** in the toolbar or press
**Alt + Shift + Y** (Option + Shift + Y on a Mac). We open the result in a
new tab with the page title and address. Browser settings and other protected
pages cannot be clipped. Paste text into the reader instead.

You can also use the context menu. Right-click or, on Windows and Linux, press
**Shift + F10** or the Menu key. With text selected, choose **Read the
selection in Zacess**. It reads only the words you selected, including words
selected in a text box or an editing area but never in a password box. When the
selection holds no words it can read, the reader says so and what to do. It
never takes the whole page instead. On the page itself, away from links, images, text boxes and
frames, choose **Read this page in Zacess**. Both items use the same clip as the
toolbar button. The toolbar button and the page item leave text boxes out.
Moving into a filled box with Tab selects everything in it, so reading the box
there would replace the page with a search field.

A selection inside a frame is read from that frame when the frame has the same
origin as the page: the same scheme, host and port. A frame from another
origin, even another subdomain of the same site, cannot be read. The reader
then opens with a message that it could not clip the page. Open the frame in
its own tab or paste its text instead.

The items appear on web pages only. A few web pages still cannot be clipped,
such as a browser's extension store or a PDF in the browser's own viewer. The
items appear there and the reader opens with a message.

We use three permissions.

- `activeTab` gives temporary access to the tab where you invoked the command.
- `contextMenus` adds the two right-click items (Firefox calls it `menus`). It
  cannot read a page and it tells us nothing until you choose an item. The
  browser then passes the page address and the selected text with the click.
  We use neither. The clip is read through the temporary access above.
- `scripting` lets us read that tab once. We skip scripts, form controls,
  editing areas and hidden content. Words you selected in a text box or an
  editing area are the one exception. We keep image descriptions without
  loading the pictures.

We bundle the web reader with the extension. The background script holds the
request in memory for one reply to the new reader tab. It expires after 30
seconds. A reader that asks later says to clip the page again. A reader opened
with no clip waiting shows nothing. We do not put the clip in the tab address, send it over HTTP or save
it in browser storage. The source address is part of the document. Check it
before sharing the document. Keep online voices off for local speech.

## Try it locally

From the repository root with the [web build tools](../../docs/browser-version.md) installed, run

```sh
npm ci
npm run build -w apps/web
node apps/extension/build.mjs
```

For a clean build set `ZACESS_EXTENSION_OUT` to the absolute path of an empty
output directory before building and testing. Use that directory in place of
`apps/extension/dist` in the steps below.

In Chromium turn on developer mode on the extensions page and load
`apps/extension/dist/chromium` unpacked. In Firefox 142 or later open
`about:debugging`, choose This Firefox and load
`apps/extension/dist/firefox/manifest.json` as a temporary extension.

## Check the build

Run `npm ci` at the repository root. The web and extension checks use the same
locked version of `zacess-low-vision` with the 44 pixel target option.

```sh
npx playwright install chromium
node apps/extension/test.mjs
node --import ./apps/extension/domutils-compat.mjs node_modules/web-ext/bin/web-ext.js lint --source-dir apps/extension/dist/firefox
```

`domutils-compat.mjs` lets `web-ext` run on the patched `domutils` until `cheerio` is
released with it.

The Chromium test triggers the toolbar action on local pages using a disposable
browser profile. It blocks external HTTP requests and fails if any are attempted.
It runs axe and the strict low vision checks on clips, paste and error states.
It checks that both right-click items are registered and delivers clicks on
them to the background script: a selection in the page, in a frame and in a
text box, the whole page and a frame it cannot reach.

A test cannot open the browser's own menu, so it cannot prove that a real click
on an item grants the temporary access. Check that by hand in Chromium and
Firefox before a release:

- a fresh tab, choosing an item without touching the toolbar button first
- a selection in a same-origin frame and in a cross-origin frame
- a selection in a text box
- no items on browser settings pages or in the reader tab
- a PDF in the browser's own viewer
- the extension disabled and enabled, then the browser restarted
- an item chosen after the background script has gone idle
- a private window with the extension allowed there
- the menu opened from the keyboard with a screen reader running

The rules for handing a clip to the reader tab have their own test. It runs the
background script against a stand-in for the browser and needs no browser.

```sh
node --test apps/extension/background.test.mjs
```
