import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const common = JSON.parse(readFileSync("manifest.json", "utf8"));
for (const browser of ["chromium", "firefox"]) {
  const target = (process.env.ZACESS_EXTENSION_OUT || "dist") + "/" + browser;
  // built file names change with their contents, so an older build would stay in the package
  rmSync(target, { recursive: true, force: true });
  for (const name of ["index.html", "assets", "brand", "fonts", "ocr", "pdfjs", "manifest.webmanifest", "recorder-worklet.js"]) {
    cpSync("../web/dist/" + name, target + "/" + name, { recursive: true });
  }
  for (const name of ["background.js", "_locales"]) cpSync(name, target + "/" + name, { recursive: true });
  const fields = browser === "chromium" ? { background: { service_worker: "background.js" } } : {
    background: { scripts: ["background.js"] },
    browser_specific_settings: {
      gecko: {
        id: "clip@zacess.com",
        strict_min_version: "142.0",
        data_collection_permissions: { required: ["none"] },
      },
    },
  };
  // Firefox asks for the right-click items under the name menus
  const permissions = common.permissions.map((name) => browser === "firefox" && name === "contextMenus" ? "menus" : name);
  writeFileSync(target + "/manifest.json", JSON.stringify({ ...common, permissions, ...fields }, null, 2) + "\n");
}
