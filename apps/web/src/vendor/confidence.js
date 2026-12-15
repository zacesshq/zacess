import labels from "./en-GB.json" with { type: "json" };

const units = new Set(
  "V mV kV A mA uA W mW kW MW Hz kHz MHz GHz s ms us ns m mm cm km g kg mg N J kJ Pa kPa F nF pF uF H mH dB rad K mol C T Wb S lm lx".split(
    " ",
  ),
);
const digit = /\p{Nd}/u;
function numeric(text, previous) {
  const token = text.replace(/^[.,;:()\[\]]+|[.,;:()\[\]]+$/g, "");
  return (
    digit.test(text) ||
    /[+−×÷=<>±%°Ωµμπ√∑∫≈≤≥≠/^*]/u.test(text) ||
    (units.has(token) && !(token === "A" && !previous)) ||
    (digit.test(previous) && /^\p{L}.{0,2}$/u.test(token))
  );
}

function element(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}

// leave the original text nodes in place for selections and speech ranges
function mark(el, locale, prefix) {
  el.classList.add("zc-uncertain");
  let hint = el.querySelector(":scope > .zc-sr");
  if (!hint) {
    hint = element("span");
    hint.className = "zc-sr";
    el.prepend(hint);
  }
  hint.lang = locale;
  if (hint.textContent !== prefix) hint.textContent = prefix;
}

export class ZacessConfidence extends HTMLElement {
  #words = [];
  #marks = [];
  #index = -1;
  #prose;
  #numeric;
  #summary;
  #button;
  #text;

  // the document model already accounts for corrections, maths and unrounded confidence
  bindDocument(root, labels) {
    this.#marks = Array.from(
      root.querySelectorAll(".zc-uncertain[data-confidence]"),
    );
    this.#index = -1;
    for (const el of this.#marks) mark(el, labels.locale, labels.prefix);
    const summary = element("p");
    summary.append(element("strong", labels.summary), " ", labels.hint);
    this.replaceChildren(summary);
  }

  set words(words) {
    if (!Array.isArray(words)) throw new TypeError(labels.list);
    this.#words = words.map((word) => {
      const { text, confidence, left, top, width, height } = word;
      if (
        typeof text !== "string" ||
        !text.trim() ||
        confidence > 1 ||
        ![confidence, left, top, width, height].every(
          (n) => Number.isFinite(n) && n >= 0,
        )
      )
        throw new TypeError(labels.invalid);
      return { text, confidence, left, top, width, height };
    });
    if (!this.shadowRoot) this.#setup();
    this.#render();
  }

  get words() {
    return this.#words.map((w) => ({ ...w }));
  }

  #setup() {
    const root = this.attachShadow({ mode: "open" });
    const style = element(
      "style",
      `
   :host{display:block;color:#111;background:#fff;line-height:1.6;overflow-wrap:anywhere;color-scheme:light}
   .controls{display:flex;flex-wrap:wrap;gap:1em;align-items:end}
   label{display:grid;gap:.25em;max-width:100%;font-weight:600}
   input,button{box-sizing:border-box;min-height:44px;min-width:44px;max-width:100%;font:inherit;border:2px solid;border-radius:.25em;padding:.25em .6em}
   input{background:white;color:#111;width:6em}
   button{background:#111;color:white;cursor:pointer}
   button:disabled{background:#eee;color:#444;cursor:default}
   :focus{outline:3px solid #003a91;outline-offset:3px}
   .zc-uncertain{color:#111;background:#ffe58a;text-decoration:underline dotted;text-underline-offset:.18em;box-decoration-break:clone}
   .zc-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
   [role=status]{font-weight:bold}
   @media(forced-colors:active){:focus{outline-color:Highlight}.zc-uncertain{color:CanvasText;background:Canvas}}
  `,
    );
    const controls = element("div");
    controls.className = "controls";
    const field = (name, value, min, max) => {
      const label = element("label", name);
      const input = element("input");
      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.value = String(value);
      input.required = true;
      input.addEventListener("input", () => {
        if (!input.checkValidity()) return;
        if (input === this.#prose) {
          this.#numeric.min = String(input.valueAsNumber + 1);
          if (this.#numeric.valueAsNumber <= input.valueAsNumber)
            this.#numeric.value = this.#numeric.min;
        }
        if (this.#prose.validity.valid && this.#numeric.validity.valid)
          this.#render();
      });
      label.append(input);
      controls.append(label);
      return input;
    };
    this.#prose = field(labels.words, 80, 0, 99);
    this.#numeric = field(labels.numeric, 95, 81, 100);
    this.#button = element("button", labels.next);
    this.#button.type = "button";
    this.#button.addEventListener("click", () => this.next());
    controls.append(this.#button);
    this.#summary = element("p");
    this.#summary.setAttribute("role", "status");
    this.#text = element("p");
    this.#text.dir = "auto";
    root.append(style, controls, this.#summary, this.#text);
  }

  #render() {
    this.#marks = [];
    this.#index = -1;
    const fragment = document.createDocumentFragment();
    this.#words.forEach((word, i) => {
      const el = element("span", word.text);
      el.dataset.confidence = String(word.confidence);
      el.dataset.bounds = [word.left, word.top, word.width, word.height].join(
        " ",
      );
      const field = numeric(word.text, this.#words[i - 1]?.text ?? "")
        ? this.#numeric
        : this.#prose;
      if (word.confidence < field.valueAsNumber / 100) {
        mark(el, "en", labels.prefix);
        const symbol = element("sup", "?");
        symbol.setAttribute("aria-hidden", "true");
        el.append(symbol);
        el.tabIndex = -1;
        this.#marks.push(el);
      }
      if (i) fragment.append(" ");
      fragment.append(el);
    });
    this.#text.replaceChildren(fragment);
    const n = this.#marks.length;
    this.#summary.textContent =
      n === 1 ? labels.one : labels.other.replace("{count}", String(n));
    this.#button.disabled = !n;
  }

  next() {
    if (!this.#marks.length) return;
    this.#index = (this.#index + 1) % this.#marks.length;
    const el = this.#marks[this.#index];
    if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
}
if (!customElements.get("zacess-confidence"))
  customElements.define("zacess-confidence", ZacessConfidence);
