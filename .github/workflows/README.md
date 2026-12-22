# Workflows

| Workflow | Runs on | What it does |
| --- | --- | --- |
| [`ci.yml`](ci.yml) | Pull requests and pushes to `main` | Checks formatting, runs Clippy with warnings as errors and runs the tests. Scores the document quality suite and fails if any score is lower than the pull request's baseline or the base branch's. Exports the fixtures and checks the HTML with axe-core against WCAG 2.2 AA and the EPUBs with EPUBCheck. Builds the browser version and checks it in jsdom, Chromium and WebKit. The Rust tests include the PDF checker scores. Checks `Cargo.lock` against the RustSec advisory database, reviews the dependencies a pull request adds, failing on a moderate or higher advisory in what ships. Runs `tools/workflows/check-pins.mjs` |
| [`audit.yml`](audit.yml) | Every Monday, also run by hand | Checks `Cargo.lock` against the RustSec advisory database, so a new advisory against unchanged dependencies is seen within a week |
| [`split.yml`](split.yml) | Push to `main` in `zacesshq/zacess`, also run by hand | Publishes `crates/zacess-core`, `crates/zacess-quality` and `apps/app` to the read-only repositories `core`, `quality` and `app`. Does nothing in any other repository. Needs the `SPLIT_TOKEN` secret and the repository variables `SPLIT_SOURCE_EMAIL`, `SPLIT_AUTHOR_NAME` and `SPLIT_AUTHOR_EMAIL`: it skips without the secret and fails without the variables |
| [`markdownlint.yml`](markdownlint.yml) | Push to `main` and pull requests, also run by hand | Lints every markdown file with the rules in `.markdownlint.json` |

Every action is pinned to a full commit with its version in a comment. Every checkout leaves no
token behind. To check this after editing a workflow:

```sh
node tools/workflows/check-pins.mjs
```
