// Fails when a workflow uses an action that is not pinned to a full commit. Also fails when a workflow
// checks the repository out and leaves its token in the git configuration. A tag or a branch can be moved
// to different code later; a 40 character commit cannot.
// It reads lines, not YAML, so the job needs no install. Anything that looks like a uses key but is not
// written in the one plain form below is refused, which keeps an unusual spelling from slipping past.
// Run from anywhere: node tools/workflows/check-pins.mjs [folder]
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const keyLike = /(^|[\s{,"'-])uses["']?\s*:/;
const plain = /^(\s*)(-\s+)?uses:\s+(\S+)(\s+#\s*(.*))?$/;
const commit = /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/;
const image = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;
// a release such as v7.0.1. When the action has no releases, the branch a commit was taken from
const version = /^(v\d[\w.-]*|[\w.-]+ branch)$/;
const indent = line => line.length - line.trimStart().length;

export function check(folder) {
  const problems = [];
  let uses = 0;
  for (const name of readdirSync(folder).filter(name => /\.ya?ml$/i.test(name)).sort()) {
    const lines = readFileSync(join(folder, name), "utf8").split("\n");
    lines.forEach((line, index) => {
      if (/^\s*#/.test(line) || !keyLike.test(line)) return;
      uses += 1;
      const where = `${name}:${index + 1}`;
      const found = plain.exec(line);
      if (!found) {
        problems.push(`${where} write this as a plain "uses: owner/name@commit # version" line`);
        return;
      }
      const action = found[3];
      // an action kept in this repository is reviewed with the workflow that calls it
      if (action.startsWith("./")) return;
      if (action.startsWith("docker://")) {
        if (!image.test(action)) problems.push(`${where} ${action} is not pinned to an image digest`);
        return;
      }
      if (!commit.test(action)) problems.push(`${where} ${action} is not pinned to a full commit`);
      if (!version.test((found[5] ?? "").trim())) problems.push(`${where} ${action} has no comment naming the version`);
      // action names are not case sensitive
      if (!/^actions\/checkout@/i.test(action)) return;
      // the step ends at the next line that is no deeper than the one that starts it
      const depth = found[1].length;
      const rest = lines.slice(index + 1);
      const end = rest.findIndex(next => next.trim() !== "" && indent(next) <= depth);
      const step = rest.slice(0, end === -1 ? rest.length : end);
      const settings = step.flatMap((next, at) => (/persist-credentials/.test(next) ? [at] : []));
      // exactly one setting (false) directly under with: so text in a script or a second value cannot pass
      const at = settings[0];
      const parent = at === undefined ? undefined : step.slice(0, at).findLast(prior => prior.trim() !== "" && indent(prior) < indent(step[at]));
      const safe = settings.length === 1 && /^\s*persist-credentials:\s+false\s*(#.*)?$/.test(step[at]) && /^\s*with:\s*(#.*)?$/.test(parent ?? "");
      if (!safe) problems.push(`${where} checkout does not set persist-credentials: false once under with:`);
    });
  }
  if (uses === 0) problems.push(`no uses: line found in ${folder}`);
  return { uses, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { uses, problems } = check(resolve(process.argv[2] ?? join(import.meta.dirname, "../../.github/workflows")));
  for (const problem of problems) console.error(problem);
  console.log(`${uses} uses: lines checked, ${problems.length} problems`);
  process.exit(problems.length ? 1 : 0);
}
