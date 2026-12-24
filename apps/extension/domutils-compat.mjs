// web-ext reads pages with cheerio, which still looks for the type checks that domutils 4 left to domhandler.
// handing them back lets the checker run on the patched domutils. this file can go once cheerio is released
// with domutils 4 (https://github.com/cheeriojs/cheerio/issues/5852)
import { registerHooks } from "node:module";

const compat = "domutils-compat:index";
const [domutils, domhandler] = ["domutils", "domhandler"].map((name) => JSON.stringify(import.meta.resolve(name)));
const source = `export * from ${domutils};
export { hasChildren, isCDATA, isComment, isDocument, isTag, isText } from ${domhandler};`;

registerHooks({
  resolve: (name, context, next) =>
    name === "domutils" ? { url: compat, format: "module", shortCircuit: true } : next(name, context),
  load: (url, context, next) =>
    url === compat ? { format: "module", source, shortCircuit: true } : next(url, context),
});
