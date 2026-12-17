// Pins that completed computed-style frames certify past pointer, link, form-attribute and :lang() state pseudo-classes, and that every state change between reads still reads as jsdom 31.0.1 does, including state that changes without an attribute write (checkedness, values, the URL fragment). Defining a custom element and toggling designMode are left out: RunDOM already answers those differently from jsdom 31.0.1.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { expectLinear } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type HTMLElement = InstanceType<Window["HTMLElement"]>;
type HTMLInputElement = InstanceType<Window["HTMLInputElement"]>;

const base = `.s { color: rgb(1, 1, 1); padding-left: 1px } main { pointer-events: none } .s.free { pointer-events: auto }`;

/**
 * One sheet per state, so a selector that keeps frames from certifying never hides another that
 * lets them: frames are reused across every step except the one changing the sheet's state.
 */
const sheets: Record<string, string> = {
  ":hover": ".s:hover { opacity: 0.5 } .s:hover::after { content: 'a' }",
  ":active": ".s:active { margin-left: 2px }",
  ":visited": "a.s:visited { color: rgb(2, 2, 2) }",
  ":not(:hover)": ".s:not(:hover) { font-style: italic } section:hover .s { text-align: right }",
  ":focus": ".s:focus { outline-width: 3px } .s:focus-visible { margin-top: 4px }",
  ":focus-within": ".s:focus-within { font-weight: 700 }",
  ":disabled": ".s:disabled { color: rgb(3, 3, 3) } fieldset:disabled .s { font-size: 20px }",
  ":enabled": ".s:enabled { padding-right: 5px }",
  ":checked": ".s:checked { margin-bottom: 6px }",
  ":indeterminate": ".s:indeterminate { padding-top: 7px }",
  ":required": ".s:required { color: rgb(4, 4, 4) } .s:optional { padding-bottom: 8px }",
  ":read-only":
    ".s:read-only { text-decoration-line: underline } .s:read-write { font-variant-caps: small-caps }",
  ":link": ".s:link { color: rgb(5, 5, 5) } .s:any-link { letter-spacing: 1px }",
  ":lang()": ".s:lang(fr) { word-spacing: 2px } :lang(de) > .s { text-indent: 3px }",
  ":placeholder-shown": ".s:placeholder-shown { color: rgb(6, 6, 6) }",
  ":invalid": ".s:invalid { visibility: hidden }",
  ":target": ".s:target { color: rgb(7, 7, 7) }",
  ":dir()": ".s:dir(rtl) { margin-left: 11px }",
  "::before": ".s::before { content: 'b'; color: rgb(8, 8, 8) }",
  "[aria-pressed]": "[aria-pressed=true].s { pointer-events: none }",
};

const markup = `<main><section>
  <button class="s" id="b">b</button><a class="s" id="a">a</a>
  <input class="s" id="t" placeholder="p" required pattern="[a-z]+"><textarea class="s" id="x"></textarea>
  <input class="s" id="c" type="checkbox"><input class="s free" id="r" type="radio" name="g">
  <fieldset id="f"><legend>l</legend><input class="s" id="fi"><span class="s" id="fs">s</span></fieldset>
  <div class="s" id="d" lang="en"><p class="s" id="p">p</p></div>
  <x-el class="s" id="e"></x-el><span class="s" id="frag">f</span>
</section></main>`;

const reads = [
  "color",
  "opacity",
  "margin-left",
  "margin-top",
  "margin-bottom",
  "padding-left",
  "padding-right",
  "padding-top",
  "padding-bottom",
  "font-style",
  "font-weight",
  "font-size",
  "text-align",
  "outline-width",
  "text-decoration-line",
  "font-variant-caps",
  "letter-spacing",
  "word-spacing",
  "text-indent",
  "visibility",
  "pointer-events",
];

type Step = (window: Window) => void;
const byId = (window: Window, id: string): HTMLElement => {
  const element = window.document.getElementById(id);
  if (!(element instanceof window.HTMLElement)) throw new Error(`Expected #${id}`);
  return element;
};
const input = (window: Window, id: string): HTMLInputElement => {
  const element = byId(window, id);
  if (!(element instanceof window.HTMLInputElement)) throw new Error(`Expected input #${id}`);
  return element;
};

/** Each step changes one state the sheet can see, or none; reads follow every step. */
const steps: Record<string, Step> = {
  "focus the button": (w) => byId(w, "b").focus(),
  "focus the text field": (w) => byId(w, "t").focus(),
  blur: (w) => byId(w, "t").blur(),
  "disable the button": (w) => byId(w, "b").setAttribute("disabled", ""),
  "enable the button": (w) => byId(w, "b").removeAttribute("disabled"),
  "disable the fieldset": (w) => byId(w, "f").setAttribute("disabled", ""),
  "move the field into the legend": (w) =>
    byId(w, "f").querySelector("legend")?.append(byId(w, "fi")),
  "check the checkbox property": (w) => (input(w, "c").checked = true),
  "click the radio": (w) => input(w, "r").click(),
  "uncheck the checkbox property": (w) => (input(w, "c").checked = false),
  "set indeterminate": (w) => (input(w, "c").indeterminate = true),
  "type an invalid value": (w) => (input(w, "t").value = "1"),
  "type a valid value": (w) => (input(w, "t").value = "ok"),
  "clear the value": (w) => (input(w, "t").value = ""),
  "drop required": (w) => byId(w, "t").removeAttribute("required"),
  "make the textarea read-only": (w) => byId(w, "x").setAttribute("readonly", ""),
  "make the div editable": (w) => byId(w, "d").setAttribute("contenteditable", ""),
  "give the link an href": (w) => byId(w, "a").setAttribute("href", "#frag"),
  "set the URL fragment": (w) => (w.location.hash = "#frag"),
  "change lang to fr": (w) => byId(w, "d").setAttribute("lang", "fr"),
  "change lang to de": (w) => byId(w, "d").setAttribute("lang", "de"),
  "set dir to auto": (w) => byId(w, "t").setAttribute("dir", "auto"),
  "type an rtl value": (w) => (input(w, "t").value = "אב"),
  "press with aria": (w) => byId(w, "b").setAttribute("aria-pressed", "true"),
  "write an unobserved aria label": (w) => byId(w, "d").setAttribute("aria-label", "z"),
};

function trace(make: typeof JSDOM, css: string): string[] {
  const { window } = new make(`<!doctype html><style>${base}${css}</style>${markup}`, {
    url: "https://example.test/page",
  });
  const out: string[] = [];
  const read = (label: string): void => {
    for (const element of window.document.querySelectorAll(".s, section, main")) {
      const style = window.getComputedStyle(element);
      for (const name of reads)
        out.push(`${label} #${element.id} ${name}=${style.getPropertyValue(name)}`);
      // The camelCase getter, which user-event reads up the ancestor chain, is not in the DOM typings.
      out.push(
        `${label} #${element.id} pointerEvents=${String(Reflect.get(style, "pointerEvents"))}`,
      );
      out.push(
        `${label} #${element.id} ::before=${window.getComputedStyle(element, "::before").color}`,
      );
    }
  };
  read("initial");
  for (const [label, step] of Object.entries(steps)) {
    step(window);
    read(label);
    // A second read takes whatever frame the first one certified.
    read(`${label} again`);
  }
  window.close();
  return out;
}

const firstDifference = (ours: readonly string[], theirs: readonly string[]): string | null => {
  const index = ours.findIndex((line, at) => line !== theirs[at]);
  if (index >= 0) return `ours: ${ours[index]} | jsdom: ${theirs[index]}`;
  return ours.length === theirs.length ? null : `lengths ${ours.length} and ${theirs.length}`;
};

describe("computed style across state pseudo-class changes", () => {
  // Given: a sheet with one state pseudo-class. When: each state changes in turn, with
  // checkedness, values and the fragment changing without an attribute write, and every element
  // read twice after each. Then: every read equals jsdom's, so no certified frame outlives a
  // state it depends on.
  it.each(Object.keys(sheets))(
    "should read as jsdom after every state change under %s",
    (name) => {
      const css = sheets[name] ?? "";
      expect(firstDifference(trace(JSDOM, css), trace(reference.JSDOM, css))).toBe(null);
    },
    60_000,
  );
});

/** `size` attribute rules, each also under `pseudo`, and the element read with its rule's pseudo. */
const pseudoStyled =
  (pseudo: string) =>
  (size: number): { window: Window; target: Element; first: Element; size: number } => {
    const rules = Array.from(
      { length: size },
      (_, i) => `[title="t${i}"] { margin-left: ${i}px } [title="t${i}"]${pseudo} { opacity: 0.5 }`,
    );
    const items = Array.from({ length: size }, (_, i) => `<button title=t${i} lang=en></button>`);
    const { window } = new JSDOM(
      `<!doctype html><style>${rules.join("\n")}</style><body><p>text</p>${items.join("")}</body>`,
    );
    const buttons = window.document.querySelectorAll("button");
    const target = buttons[size >> 1];
    const first = buttons[0];
    if (!target || !first) throw new Error("Expected the fixture");
    return { window, target, first, size };
  };
type Element = InstanceType<Window["Element"]>;

describe("computed-style frame reuse past state pseudo-classes", () => {
  // Each case: given n rules naming the read element under the pseudo-class, when an unobserved
  // attribute write precedes each of n reads, then time grows linearly, which holds only while
  // the completed frame survives the write.
  for (const pseudo of [":hover", ":active", ":not(:hover)", ":disabled", ":required", ":lang(en)"])
    expectLinear(
      `writes data-x, then reads one element's display, n times, under ${pseudo} rules`,
      pseudoStyled(pseudo),
      ({ window, target, first, size }) => {
        let total = 0;
        for (let index = 0; index < size; index++) {
          first.setAttribute("data-x", String(index));
          total += window.getComputedStyle(target).display.length;
        }
        return total;
      },
      ({ window }) => window.close(),
    );
});
