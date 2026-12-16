# Read a web page in Zacess

Select text or leave the selection empty to take the main part of the page.
Choose **Read the selection or page in Zacess** in the toolbar or press
**Alt + Shift + Z** (Option + Shift + Z on a Mac). We open the result in a
new tab with the page title and address. Browser settings and other protected
pages cannot be clipped. Paste text into the reader instead.

We use two permissions.

- `activeTab` gives temporary access to the tab where you invoked the command.
- `scripting` lets us read that tab once. We skip scripts, form controls and
  hidden content. We keep image descriptions without loading the pictures.

We bundle the web reader with the extension. The background script holds the
request in memory for one reply to the new reader tab. It expires after 30
seconds. We do not put the clip in the tab address, send it over HTTP or save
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

Build the low vision kit in a sibling checkout named `zacess-checks` with
`npm ci --ignore-scripts` and `npm run build`. Alternatively set `ZACESS_KIT`
to the absolute path of its built `packages/low-vision/dist/index.js`.

```sh
npx playwright install chromium
node apps/extension/test.mjs
npx --yes web-ext@10.10.0 lint --source-dir apps/extension/dist/firefox
```

The Chromium test triggers the toolbar action on local pages using a disposable
browser profile. It blocks external HTTP requests and fails if any are attempted.
It runs axe and the strict low vision checks on clips, paste and error states.
