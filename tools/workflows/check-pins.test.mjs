// Each case is a workflow GitHub would accept. The checker has to refuse every unsafe one, since a
// pull request that weakens it would otherwise pass unnoticed. Run: node --test tools/workflows/
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { check } from "./check-pins.mjs";

const sha = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const head = "on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n";

function problems(steps, name = "w.yml") {
  const folder = mkdtempSync(join(tmpdir(), "pins-"));
  try {
    writeFileSync(join(folder, name), head + steps);
    return check(folder).problems;
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const checkout = `      - uses: actions/checkout@${sha} # v7.0.1\n        with:\n          persist-credentials: false\n`;

test("a pinned action and a checkout that drops its token pass", () => {
  assert.deepEqual(problems(checkout + `      - uses: actions/setup-node@${sha} # v7.2.0\n`), []);
  assert.deepEqual(problems(`      - uses: dtolnay/rust-toolchain@${sha} # stable branch\n`), []);
  assert.deepEqual(problems("      - uses: ./local/action\n"), []);
  assert.deepEqual(problems(`      - uses: docker://alpine@sha256:${"a".repeat(64)}\n`), []);
});

test("the real workflows pass", () => {
  assert.deepEqual(check(join(import.meta.dirname, "../../.github/workflows")).problems, []);
});

const unsafe = {
  "a tag": "      - uses: actions/setup-node@v7 # v7\n",
  "a branch": "      - uses: dtolnay/rust-toolchain@stable # stable branch\n",
  "a short commit": `      - uses: actions/setup-node@${sha.slice(1)} # v7.2.0\n`,
  "a tag before the commit": `      - uses: actions/setup-node@v7@${sha} # v7.2.0\n`,
  "no version comment": `      - uses: actions/setup-node@${sha}\n`,
  "a comment that names no version": `      - uses: actions/setup-node@${sha} # x\n`,
  "a flow mapping": "      - { uses: actions/setup-node@v7 }\n",
  "a quoted key": '      - "uses": actions/setup-node@v7\n',
  "a space before the colon": "      - uses : actions/setup-node@v7\n",
  "the value on the next line": "      - uses:\n          actions/setup-node@v7\n",
  "a quoted value": `      - uses: "actions/setup-node@v7" # v7\n`,
  "a docker tag": `      - uses: docker://alpine:3@${sha} # v3\n`,
  "a checkout that keeps its token": `      - uses: actions/checkout@${sha} # v7.0.1\n`,
  "a checkout in another case": `      - uses: Actions/Checkout@${sha} # v7.0.1\n`,
  "the setting under env": `      - uses: actions/checkout@${sha} # v7.0.1\n        env:\n          persist-credentials: false\n`,
  "the setting inside a block of text": `      - uses: actions/checkout@${sha} # v7.0.1\n        with:\n          ref: |\n            persist-credentials: false\n`,
  "the setting given twice": checkout + "          persist-credentials: true\n",
  "the setting turned on": checkout.replace("false", "true"),
};

for (const [what, steps] of Object.entries(unsafe)) {
  test(`refuses ${what}`, () => assert.notDeepEqual(problems(steps), []));
}

test("reads the yaml extension in either case", () => {
  assert.notDeepEqual(problems(unsafe["a tag"], "w.yaml"), []);
  assert.notDeepEqual(problems(unsafe["a tag"], "w.YML"), []);
});

test("a folder with no action at all is a problem, so a wrong path cannot pass", () => {
  assert.notDeepEqual(problems("      - run: echo\n"), []);
});
