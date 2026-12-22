import { locale, locales, t } from "@/i18n";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { loadCore } from "@/core";
import App from "./App";
import "./index.css";

const container = document.getElementById("root")!;

document.documentElement.lang = locale;
document.documentElement.dir = locales[locale].dir;
// the page was built in English, so the text shown while the core loads switches to the chosen language
const starting = container.querySelector("p");
if (starting) starting.textContent = t("pageStarting");
loadCore()
  .then(() => {
    createRoot(container).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  })
  .catch(() => {
    // the app cannot run without its core, so say so plainly rather than show a blank page
    container.innerHTML = "";
    const main = document.createElement("main");
    const heading = document.createElement("h1");
    heading.textContent = t("startFailed");
    const text = document.createElement("p");
    text.textContent = t("startHint");
    main.append(heading, text);
    container.append(main);
  });
