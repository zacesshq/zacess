import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const keys = ["Alt+Shift+Z", "Alt+Shift+Y", "Alt+Shift+C", "Alt+Shift+9", "Alt+Z", "Ctrl+Shift+Y", "Ctrl+Shift+9", "Ctrl+Shift+Z"];
for (const headless of [true, false]) {
  for (const key of keys) {
    const dir = join(mkdtempSync(join(tmpdir(), "probe-")), "e");
    mkdirSync(dir);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({
      manifest_version: 3, name: "probe", version: "1", action: {}, background: { service_worker: "w.js" },
      commands: { _execute_action: { suggested_key: { default: key } }, other: { suggested_key: { default: "Alt+Shift+U" }, description: "other" } },
    }));
    writeFileSync(join(dir, "w.js"), "chrome.action.onClicked.addListener(() => {});");
    try {
      const browser = await chromium.launchPersistentContext("", {
        channel: "chromium", headless, args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
      });
      const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
      await new Promise((resolve) => setTimeout(resolve, 500));
      const all = await worker.evaluate(() => chrome.commands.getAll());
      console.log("PROBE", headless ? "headless" : "window", key, JSON.stringify(all.map((c) => [c.name, c.shortcut])));
      await browser.close();
    } catch (error) {
      console.log("PROBE", headless ? "headless" : "window", key, String(error).split("\n")[0]);
    }
  }
}
process.exit(1);
