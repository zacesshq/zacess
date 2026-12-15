# Contributing to Zacess

Thank you for helping make reading accessible. This guide covers how work moves through the project.

## How a change happens

1. Every change starts from an issue that says what "done" means.
2. Work on a branch named after its type and topic, such as `feat/pdf-import` or `fix/ocr-confidence`.
3. Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`,
   `docs:`, `test:`, `refactor:` and `chore:`.
4. Open a pull request that closes its issue. It is squash-merged once checks pass and it is reviewed.

## Project conventions

- **Accessibility is a requirement, not a feature.** Every interface change meets WCAG 2.2 AA, works
  with a keyboard alone and is checked with a screen reader. Colour is never the only signal and
  motion respects reduced-motion settings.
- **Accuracy over appearance.** Any change to import or OCR runs the document quality suite in
  `tests/fixtures`. A drop in accuracy blocks the merge.
- **Local first.** A feature works on the device unless it genuinely cannot. Anything that sends data
  to a server says so before it runs.
- **The original is the source of truth.** Generated or converted content never replaces the original
  without it staying one step away.
- **Rust** code passes `cargo fmt`, `cargo clippy -- -D warnings` and `cargo test`.
- **TypeScript** code passes the type check, lint and tests.
- **Python** workers pass `ruff` and `pytest`.
- Documentation uses UK English.

## Translating the browser interface

We keep the source text in `apps/web/src/i18n/en-GB.json`. Add a descriptive key there and call
`t("chooseAFile")` from `@/i18n` for each label, including screen reader text. Keep a sentence
together. For example, `t("opened", { name: file.name })` fills the `{name}` slot as plain text.
For counts, give the key an object with `one` and `other` forms and pass `{ count }`.
Use the number and date helpers in `i18n/index.ts` for units and years. Keep document content
separate. For a long-running task, translate its status when it appears on screen.

For a new language, copy the English file to a file named after its language tag. Keep the keys and
placeholders. Supply the plural forms that language needs, including `other`. Add a language name
to the catalogue and register the file, name key and `ltr` or `rtl` direction in `locales` in
`i18n/index.ts`. Missing messages fall back to English. The development server generates accented and right-to-left test locales. The production build hides the picker when only English is available.
Run `npm run build`, `npm test` and `node apps/web/scripts/check-browser.mjs`. In development, switch language
with a document open and check the page direction, focus and spoken controls.

## Reporting a problem

Open an issue with the document type, what you expected and what happened. For an OCR or reading-order
problem, attach the page if you are allowed to share it.

## Using AI

AI tools are welcome within the [AI policy](https://github.com/zacesshq/.github/blob/main/AI_POLICY.md). **Every pull request must say how AI was used, even when the answer is None.** Write your own issue and pull request titles and descriptions, understand everything you submit and test it before you open it.

## Testing the PDF checker

Run `cargo test -p zacess-cli -- --nocapture` to see the score. Keep the original PDF
separate from any recognised text. When adding a sample include the expected tags,
metadata and per-page results. Use a synthetic PDF without personal information.
The [checker guide](docs/check.md) explains when a result needs human review.
