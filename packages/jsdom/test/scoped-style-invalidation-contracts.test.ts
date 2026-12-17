// Runs the same edits on RunDOM and the installed jsdom with computed style read before and after each, so a completed computed-style frame kept across a text, attribute or rule declaration edit never answers stale.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { expectLinear } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Element = InstanceType<Window["Element"]>;
type HTMLElement = InstanceType<Window["HTMLElement"]>;
type Text = InstanceType<Window["Text"]>;
type HTMLStyleElement = InstanceType<Window["HTMLStyleElement"]>;
type CSSStyleSheet = InstanceType<Window["CSSStyleSheet"]>;
type CSSStyleRule = InstanceType<Window["CSSStyleRule"]>;

interface StyledFixture {
  readonly window: Window;
  readonly target: Element;
  readonly first: Element;
  readonly text: Text;
  readonly size: number;
}

/** `size` styled elements and `size` attribute rules naming neither text-sensitive selectors nor `data-x`. */
const styledOf = (size: number): StyledFixture => {
  const rules = Array.from({ length: size }, (_, i) => `[title="t${i}"] { margin-left: ${i}px }`);
  const items = Array.from({ length: size }, (_, i) => `<div title=t${i}></div>`);
  const { window } = new JSDOM(
    `<!doctype html><style>${rules.join("\n")}</style><body><p id=p>text</p>${items.join("")}</body>`,
  );
  const divs = window.document.querySelectorAll("div");
  const text = window.document.getElementById("p")?.firstChild;
  const target = divs[size >> 1];
  const first = divs[0];
  if (!(text instanceof window.Text) || !target || !first) throw new Error("Expected the fixture");
  return { window, target, first, text, size };
};

const closeStyled = ({ window }: StyledFixture): void => window.close();

describe("scoped style invalidation scaling", () => {
  // Each case: given n rules, when an edit no rule can see precedes each of n style reads, then
  // time grows linearly, which holds only while the completed frame survives the edit.
  expectLinear(
    "edits text, then reads one element's display, n times",
    styledOf,
    ({ window, target, text, size }) => {
      let total = 0;
      for (let index = 0; index < size; index++) {
        text.data = index % 2 ? "a" : "b";
        total += window.getComputedStyle(target).display.length;
      }
      return total;
    },
    closeStyled,
  );

  expectLinear(
    "writes data-x, then reads one element's display, n times",
    styledOf,
    ({ window, target, first, size }) => {
      let total = 0;
      for (let index = 0; index < size; index++) {
        first.setAttribute("data-x", String(index));
        total += window.getComputedStyle(target).display.length;
      }
      return total;
    },
    closeStyled,
  );

  expectLinear(
    "edits the first rule's declaration, then reads an element it does not apply to, n times",
    styledOf,
    ({ window, target, size }) => {
      const rule = window.document.styleSheets[0]?.cssRules[0];
      if (!(rule instanceof window.CSSStyleRule)) throw new Error("Expected a style rule");
      let total = 0;
      for (let index = 0; index < size; index++) {
        rule.style.setProperty("margin-left", `${index}px`);
        total += window.getComputedStyle(target).display.length;
      }
      return total;
    },
    closeStyled,
  );
});

/** Each sheet makes some edits visible and leaves others unobservable. */
const sheets: Record<string, string> = {
  none: "",
  "plain type and class rules":
    "div { color: rgb(1, 2, 3) } .a { margin-left: 3px } p { display: inline-block }",
  "names the written attributes":
    '[data-x] { color: rgb(0, 128, 0) } [data-x="2"] { margin-left: 7px } [aria-expanded=true] { display: flex } [role=tab] { font-weight: 700 }',
  "names other attributes":
    "[data-y] { color: rgb(200, 0, 0) } [aria-label] { display: flex } [title] { margin-left: 5px }",
  "case flags and uppercase names":
    '[DATA-X="a" i] { color: rgb(0, 0, 200) } [ARIA-EXPANDED] { margin-left: 4px } [Role="TAB" i] { display: flex }',
  "namespace prefixes": "[*|data-x] { color: rgb(0, 50, 0) } [|aria-expanded] { margin-left: 2px }",
  ":empty": "p:empty { display: none } li:empty { color: rgb(9, 9, 9) }",
  ":has(":
    "div:has(> p:empty) { color: rgb(4, 5, 6) } section:has([data-x]) { margin-left: 8px } :has([aria-expanded=true]) > p { font-weight: 700 }",
  "nested :is, :where and :not":
    ":is(section [data-x]) { color: rgb(0, 100, 0) } :where([aria-expanded]) { margin-left: 2px } p:not([role]) { font-weight: 300 }",
  "@import": '@import "missing.css"; [data-y] { color: rgb(0, 128, 0) } li { margin-left: 1px }',
  "@scope":
    "@scope (section) { div[data-x] { color: rgb(0, 0, 255) } } @scope (div) to (p) { :scope span { margin-left: 6px } }",
  "escaped selectors":
    "[data\\-x] { color: rgb(7, 7, 7) } p:\\65mpty { display: none } [\\72 ole] { margin-left: 1px }",
  "comments inside selectors":
    "[/* c */data-x] { color: rgb(7, 0, 7) } a { content: '/*' } [role] { margin-left: 3px }",
  "attr() in values": "div, span, li { content: attr(data-x) }",
  ":dir(": "span:dir(rtl) { color: rgb(0, 9, 0) }",
};

const properties = ["display", "color", "margin-left", "font-weight", "content"] as const;
const pool = ["s", "d", "p1", "sp", "p2", "u", "l1", "l2", "inner"];

const page = (
  css: string,
): string => `<!doctype html><html><head><style id=sheet>${css}</style></head><body>
<section id=s><div id=d class=a data-x=1><p id=p1>text</p><span id=sp dir=auto aria-expanded=false>s</span></div><p id=p2></p></section>
<ul id=u><li id=l1>one</li><li id=l2 role=tab></li></ul>
<div id=host></div>
</body></html>`;

interface Scene {
  readonly window: Window;
  readonly document: Document;
  readonly byId: (id: string) => HTMLElement;
  readonly read: () => unknown;
  readonly note: (value: unknown) => void;
}

/** An implementation's error as a comparable value, since messages differ between them. */
const attempt = (run: () => unknown): unknown => {
  try {
    return run();
  } catch (error) {
    return `throws ${error instanceof Error ? error.name : String(error)}`;
  }
};

/** Reads every pooled element's properties, including one inside a shadow tree. */
function readStyles(window: Window): unknown {
  const document = window.document;
  const shadow = document.getElementById("host")?.shadowRoot;
  return pool.map((id) => {
    const node = document.getElementById(id) ?? shadow?.getElementById(id);
    if (!node) return null;
    const style = window.getComputedStyle(node);
    return properties.map((name) => style.getPropertyValue(name)).join("|");
  });
}

/** Runs `script` on a fresh document whose pooled styles were read once, logging each read. */
function trace(
  Constructor: typeof JSDOM,
  css: string,
  script: (scene: Scene) => void,
  markup = page(css),
  options: { contentType?: string } = {},
): unknown[] {
  const { window } = new Constructor(markup, { url: "http://localhost/", ...options });
  try {
    const document = window.document;
    const byId = (id: string): HTMLElement => {
      const found = document.getElementById(id);
      if (!found) throw new Error(`Expected #${id}`);
      return found as HTMLElement;
    };
    const read = (): unknown => readStyles(window);
    const log: unknown[] = [read()];
    const note = (value: unknown): void => void log.push(value);
    log.push(attempt(() => script({ window, document, byId, read, note })));
    log.push(read());
    return log;
  } finally {
    window.close();
  }
}

/** The first differing entry of two logs, or null when they are equal. */
function firstDifference(ours: readonly unknown[], theirs: readonly unknown[]): unknown {
  for (let index = 0; index < Math.max(ours.length, theirs.length); index++)
    if (JSON.stringify(ours[index]) !== JSON.stringify(theirs[index]))
      return { read: index, ours: ours[index], jsdom: theirs[index] };
  return null;
}

const textOf = (scene: Scene, id: string): Text => {
  const node = scene.byId(id).firstChild;
  if (!(node instanceof scene.window.Text)) throw new Error(`Expected text in #${id}`);
  return node;
};

const sheetOf = (scene: Scene): CSSStyleSheet => {
  const sheet = (scene.byId("sheet") as HTMLStyleElement).sheet;
  if (!sheet) throw new Error("Expected the sheet");
  return sheet;
};

const firstStyleRule = (scene: Scene): CSSStyleRule | undefined =>
  Array.from(sheetOf(scene).cssRules).find(
    (rule): rule is CSSStyleRule => rule instanceof scene.window.CSSStyleRule,
  );

/** A selector-only write, so the sheet summary exists before the sheet edit that follows. */
const prime = (scene: Scene): void => scene.byId("l1").setAttribute("data-z", "1");

/** Reads, then writes `data-x`, so a summary built before the first step must not survive it. */
const thenWriteDataX = (scene: Scene): void => {
  scene.note(scene.read());
  scene.byId("d").setAttribute("data-x", "2");
  scene.note(scene.read());
  scene.byId("sp").setAttribute("aria-expanded", "true");
};

const XLINK = "http://www.w3.org/1999/xlink";

/** Every route to a text or attribute edit, plus the CSSOM and sheet edits that change what is read. */
const mutations: Record<string, (scene: Scene) => void> = {
  "text.data emptied": (s) => (textOf(s, "p1").data = ""),
  "text.data changed, staying non-empty": (s) => (textOf(s, "l1").data = "other"),
  "appendData to empty-making text": (s) => {
    textOf(s, "p1").data = "";
    s.note(s.read());
    textOf(s, "p1").appendData("x");
  },
  "deleteData empties": (s) => textOf(s, "l1").deleteData(0, 99),
  "replaceData empties": (s) => textOf(s, "l1").replaceData(0, 99, ""),
  "insertData into empty": (s) => {
    textOf(s, "l1").deleteData(0, 99);
    s.note(s.read());
    textOf(s, "l1").insertData(0, "y");
  },
  "nodeValue emptied": (s) => (textOf(s, "p1").nodeValue = ""),
  "text node textContent emptied": (s) => (textOf(s, "p1").textContent = ""),
  "text turns right-to-left": (s) => (textOf(s, "sp").data = "\u05d0\u05d1"),
  "element textContent emptied": (s) => (s.byId("p1").textContent = ""),
  "text appended to an empty element": (s) => s.byId("p2").append("x"),
  "style text node edited": (s) => {
    prime(s);
    textOf(s, "sheet").data += " [data-x] { margin-left: 11px }";
    thenWriteDataX(s);
  },
  "style textContent replaced": (s) => {
    prime(s);
    s.byId("sheet").textContent = "[data-x] { margin-left: 12px } p:empty { display: none }";
    s.note(s.read());
    textOf(s, "p1").data = "";
    thenWriteDataX(s);
  },
  "setAttribute data-x (add)": (s) => s.byId("p1").setAttribute("data-x", "2"),
  "setAttribute data-x (change)": (s) => s.byId("d").setAttribute("data-x", "2"),
  "setAttribute data-x (same value)": (s) => s.byId("d").setAttribute("data-x", "1"),
  "setAttribute DATA-X uppercase": (s) => s.byId("d").setAttribute("DATA-X", "a"),
  "removeAttribute data-x": (s) => s.byId("d").removeAttribute("data-x"),
  "toggleAttribute data-x": (s) => s.byId("l1").toggleAttribute("data-x"),
  "dataset.x =": (s) => (s.byId("d").dataset.x = "2"),
  "delete dataset.x": (s) => void delete s.byId("d").dataset.x,
  "setAttributeNode data-x": (s) => {
    const attr = s.document.createAttribute("data-x");
    attr.value = "a";
    s.byId("l2").setAttributeNode(attr);
  },
  "attr.value = data-x": (s) => {
    const attr = s.byId("d").getAttributeNode("data-x");
    if (attr) attr.value = "2";
  },
  "removeAttributeNode data-x": (s) => {
    const attr = s.byId("d").getAttributeNode("data-x");
    if (attr) s.byId("d").removeAttributeNode(attr);
  },
  "setAttributeNS null data-x": (s) => s.byId("sp").setAttributeNS(null, "data-x", "2"),
  "setAttributeNS p:data-x": (s) => s.byId("sp").setAttributeNS("urn:x", "p:data-x", "1"),
  "setAttributeNS xlink:aria-expanded": (s) =>
    s.byId("p1").setAttributeNS(XLINK, "xlink:aria-expanded", "true"),
  "removeAttributeNS urn:x data-x": (s) => {
    s.byId("sp").setAttributeNS("urn:x", "p:data-x", "1");
    s.note(s.read());
    s.byId("sp").removeAttributeNS("urn:x", "data-x");
  },
  "setAttribute aria-expanded": (s) => s.byId("sp").setAttribute("aria-expanded", "true"),
  "removeAttribute aria-expanded": (s) => s.byId("sp").removeAttribute("aria-expanded"),
  "setAttribute aria-label": (s) => s.byId("sp").setAttribute("aria-label", "x"),
  "setAttribute role": (s) => s.byId("p1").setAttribute("role", "TAB"),
  "removeAttribute role": (s) => s.byId("l2").removeAttribute("role"),
  "setAttribute data-y": (s) => s.byId("d").setAttribute("data-y", ""),
  "setAttribute title": (s) => s.byId("p1").setAttribute("title", "t"),
  "inline style reads attr(), then data-x": (s) => {
    s.byId("l1").setAttribute("style", "content: attr(data-x)");
    s.note(s.read());
    s.byId("l1").setAttribute("data-x", "q");
  },
  "custom property reads attr() on the parent": (s) => {
    s.byId("u").setAttribute("style", "--v: attr(data-x)");
    s.byId("l1").setAttribute("style", "content: var(--v)");
    s.note(s.read());
    s.byId("u").setAttribute("data-x", "q");
    s.note(s.read());
    s.byId("l1").setAttribute("data-x", "r");
  },
  "classList.toggle": (s) => s.byId("d").classList.toggle("a"),
  "id =": (s) => (s.byId("l1").id = "zz"),
  "hidden =": (s) => (s.byId("p1").hidden = true),
  "dir =": (s) => (s.byId("sp").dir = "rtl"),
  "lang =": (s) => (s.byId("d").lang = "fr"),
  "style.color =": (s) => (s.byId("p1").style.color = "rgb(3, 3, 3)"),
  "presentational align": (s) => s.byId("p1").setAttribute("align", "center"),
  "insertRule [data-x], then data-x": (s) => {
    prime(s);
    sheetOf(s).insertRule("[data-x] { margin-left: 13px }", 0);
    thenWriteDataX(s);
  },
  "insertRule :empty, then a text edit": (s) => {
    prime(s);
    sheetOf(s).insertRule("p:empty { color: rgb(1, 1, 1) }", 0);
    s.note(s.read());
    textOf(s, "p1").data = "";
  },
  "deleteRule, then data-x": (s) => {
    prime(s);
    if (sheetOf(s).cssRules.length) sheetOf(s).deleteRule(0);
    thenWriteDataX(s);
  },
  "selectorText =, then data-x": (s) => {
    prime(s);
    const rule = firstStyleRule(s);
    if (rule) rule.selectorText = "[data-x='2']";
    thenWriteDataX(s);
  },
  "rule cssText =, then data-x": (s) => {
    prime(s);
    const rule = firstStyleRule(s);
    if (rule) rule.style.cssText = "margin-left: 21px";
    thenWriteDataX(s);
  },
  "sheet disabled, then data-x": (s) => {
    prime(s);
    sheetOf(s).disabled = true;
    thenWriteDataX(s);
  },
  "style element inserted, then data-x": (s) => {
    prime(s);
    const style = s.document.createElement("style");
    style.textContent =
      "[data-x='2'] { margin-left: 14px } [aria-expanded=true] { color: rgb(2, 2, 2) }";
    s.document.head?.append(style);
    thenWriteDataX(s);
  },
  "style element removed, then data-x": (s) => {
    prime(s);
    s.byId("sheet").remove();
    thenWriteDataX(s);
  },
  "shadow tree with its own sheet": (s) => {
    const shadow = s.byId("host").attachShadow({ mode: "open" });
    shadow.innerHTML =
      "<style>[data-x] { color: rgb(5, 5, 5) } :host([data-x]) { margin-left: 9px } ::slotted([data-x]) { font-weight: 700 }</style><span id=inner>i</span><slot></slot>";
    s.byId("host").append(s.document.createElement("b"));
    s.note(s.read());
    shadow.getElementById("inner")?.setAttribute("data-x", "1");
    s.note(s.read());
    s.byId("host").setAttribute("data-x", "1");
    s.note(s.read());
    s.byId("host").firstElementChild?.setAttribute("data-x", "1");
  },
};

/** Adopts a sheet, then edits it and the attributes it reads. */
const adoptThenEdit = (s: Scene): void => {
  prime(s);
  const sheet = new s.window.CSSStyleSheet();
  sheet.replaceSync("[data-x='2'] { margin-left: 15px }");
  s.document.adoptedStyleSheets = [sheet];
  thenWriteDataX(s);
  s.note(s.read());
  sheet.replaceSync("[aria-expanded=false] { color: rgb(6, 6, 6) }");
  s.note(s.read());
  s.byId("sp").setAttribute("aria-expanded", "false");
};

describe("scoped invalidation of completed computed styles", () => {
  // Given: a sheet and every pooled element's style read once. When: each edit runs on a fresh
  // document. Then: every later read equals jsdom's. A frame kept across an edit its sheets can
  // see answers stale here.
  it.each(Object.keys(sheets))(
    "should match jsdom after every edit with the %s sheet",
    (name) => {
      const css = sheets[name] ?? "";
      const differences = Object.entries(mutations).flatMap(([mutation, script]) => {
        const difference = firstDifference(
          trace(JSDOM, css, script),
          trace(reference.JSDOM, css, script),
        );
        return difference ? [{ mutation, difference }] : [];
      });
      expect(differences).toEqual([]);
    },
    120_000,
  );

  it("should match jsdom when every edit runs in sequence with reads between", () => {
    // Given: one document holding every sheet at once. When: all edits run in turn. Then: reads match.
    const css = Object.values(sheets).join("\n");
    const script = (scene: Scene): void => {
      for (const run of Object.values(mutations)) {
        scene.note(attempt(() => run(scene)));
        scene.note(scene.read());
      }
    };
    expect(firstDifference(trace(JSDOM, css, script), trace(reference.JSDOM, css, script))).toEqual(
      null,
    );
  }, 120_000);
});

const xhtml = `<html xmlns="http://www.w3.org/1999/xhtml"><head><style>[data-X] { color: rgb(0, 128, 0) } [DATA-Y="a"] { margin-left: 3px } p:empty { display: none }</style></head><body><div id="d" data-X="1"><p id="p1">t</p></div><span id="sp"></span></body></html>`;
const xmlMutations: Record<string, (scene: Scene) => void> = {
  "setAttribute data-X (change)": (s) => s.byId("d").setAttribute("data-X", "2"),
  "removeAttribute data-X": (s) => s.byId("d").removeAttribute("data-X"),
  "setAttribute data-x (another attribute in XML)": (s) => s.byId("sp").setAttribute("data-x", "1"),
  "setAttribute data-X on another element": (s) => s.byId("sp").setAttribute("data-X", "1"),
  "setAttribute DATA-Y": (s) => s.byId("sp").setAttribute("DATA-Y", "a"),
  "setAttribute data-y (other case)": (s) => s.byId("sp").setAttribute("data-y", "a"),
  "text emptied": (s) => (textOf(s, "p1").data = ""),
};

describe("scoped invalidation of completed computed styles in XHTML documents", () => {
  it.each(Object.keys(xmlMutations))("should match jsdom after %s", (name) => {
    // Given: an XHTML document with case-sensitive attribute names. When: the edit runs. Then: reads match.
    const script = xmlMutations[name];
    if (!script) throw new Error(`Unknown edit ${name}`);
    const options = { contentType: "application/xhtml+xml" };
    expect(
      firstDifference(
        trace(JSDOM, "", script, xhtml, options),
        trace(reference.JSDOM, "", script, xhtml, options),
      ),
    ).toEqual(null);
  });
});

/** A seeded generator, so both implementations take the same random path. */
function random(seed: number): (limit: number) => number {
  // mulberry32: unlike a plain LCG, its low bits do not cycle with a short period.
  let state = seed >>> 0;
  return (limit) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

const attributeNames = [
  "data-x",
  "DATA-X",
  "data-y",
  "aria-expanded",
  "aria-label",
  "role",
  "title",
  "class",
];
const attributeValues = ["", "1", "2", "a", "true", "false", "tab"];
const ruleTexts = [
  "[data-x] { margin-left: 13px }",
  "p:empty { color: rgb(1, 1, 1) }",
  "[aria-expanded=true] { display: flex }",
  "li { font-weight: 700 }",
];

/** One random step: an attribute write by any route, a text edit, or a sheet edit. */
function randomStep(scene: Scene, next: (limit: number) => number): void {
  const pick = <T>(items: readonly T[]): T => {
    const item = items[next(items.length)];
    if (item === undefined) throw new Error("Expected a non-empty choice");
    return item;
  };
  const targets = ["s", "d", "p1", "sp", "p2", "u", "l1", "l2"].flatMap((id) => {
    const found = scene.document.getElementById(id);
    return found ? [found as HTMLElement] : [];
  });
  const target = pick(targets);
  const name = pick(attributeNames);
  const value = pick(attributeValues);
  switch (next(12)) {
    case 0:
    case 1:
    case 2:
      target.setAttribute(name, value);
      break;
    case 3:
      target.removeAttribute(name);
      break;
    case 4:
      if (next(2)) target.dataset.x = value;
      else delete target.dataset.x;
      break;
    case 5:
      // A prefix with a null namespace is left out: jsdom and RunDOM already differ there.
      if (next(2)) target.setAttributeNS("urn:x", "p:data-x", value);
      else target.setAttributeNS(null, "data-x", value);
      break;
    case 6:
    case 7: {
      const text = target.firstChild;
      if (text instanceof scene.window.Text) text.data = pick(["", "t", "\u05d0"]);
      else if (!target.firstChild) target.append(pick(["", "t"]));
      break;
    }
    case 8: {
      const attr = target.getAttributeNode(name);
      if (attr) attr.value = value;
      else target.toggleAttribute(name);
      break;
    }
    case 9: {
      const sheet = (scene.document.querySelector("style") as HTMLStyleElement | null)?.sheet;
      if (!sheet) break;
      if (next(2) || !sheet.cssRules.length) sheet.insertRule(pick(ruleTexts), 0);
      else sheet.deleteRule(0);
      break;
    }
    case 10: {
      const styles = scene.document.querySelectorAll("style");
      if (styles.length > 1 && next(2)) styles[styles.length - 1]?.remove();
      else {
        const style = scene.document.createElement("style");
        style.textContent = pick(ruleTexts);
        scene.document.head?.append(style);
      }
      break;
    }
    default:
      target.classList.toggle(pick(["a", "b"]));
  }
}

describe("scoped invalidation of completed computed styles under random edits", () => {
  it.each(Object.keys(sheets))(
    "should match jsdom after each of 400 random edits with the %s sheet",
    (name) => {
      // Given: a sheet, with every pooled element's style read once. When: random attribute,
      // dataset, namespaced, text, CSSOM and sheet edits run, each followed by two pooled reads.
      // Then: every read equals jsdom's, step by step.
      const css = sheets[name] ?? "";
      const run = (Constructor: typeof JSDOM): unknown[] => {
        const steps: unknown[] = [];
        trace(Constructor, css, (scene) => {
          const next = random(0xa35 + css.length);
          for (let step = 0; step < 400; step++) {
            const error = attempt(() => randomStep(scene, next));
            const reads = [next(8), next(8)].map((index) => {
              const node = scene.document.getElementById(pool[index] ?? "");
              if (!node) return null;
              const style = scene.window.getComputedStyle(node);
              return properties.map((property) => style.getPropertyValue(property)).join("|");
            });
            steps.push([error, reads]);
          }
        });
        return steps;
      };
      const ours = run(JSDOM);
      const theirs = run(reference.JSDOM);
      const first = ours.findIndex(
        (step, index) => JSON.stringify(step) !== JSON.stringify(theirs[index]),
      );
      expect(first === -1 ? null : [first, ours[first]]).toEqual(
        first === -1 ? null : [first, theirs[first]],
      );
      expect(ours.length).toBe(theirs.length);
    },
    120_000,
  );
});

describe("computed style as style sheets are appended one at a time", () => {
  it("should match jsdom after each append past the subject index threshold", () => {
    // Given: 24 elements. When: 24 sheets are appended one by one, some with subjects no index key
    // covers, then one is removed. Then: every element's computed style matches jsdom after each step.
    const run = (Dom: typeof JSDOM): string[] => {
      const items = Array.from({ length: 24 }, (_, i) => `<p class="c${i}" id=p${i}></p>`);
      const { window } = new Dom(`<!doctype html><body>${items.join("")}</body>`);
      const { document } = window;
      const { head } = document;
      if (!head) throw new Error("Expected a head");
      const reads: string[] = [];
      const readAll = (): void => {
        for (const p of document.querySelectorAll("p")) {
          const style = window.getComputedStyle(p);
          reads.push(
            ["margin-left", "padding-left", "color"]
              .map((name) => style.getPropertyValue(name))
              .join(" "),
          );
        }
      };
      for (let i = 0; i < 24; i++) {
        const style = document.createElement("style");
        style.textContent =
          i % 5 === 4
            ? `:not(#none) { padding-left: ${i}px }`
            : `.c${i}, #p${23 - i} { margin-left: ${i}px } p.c${i % 3} { color: rgb(${i}, 0, 0) }`;
        head.append(style);
        readAll();
      }
      head.children[10]?.remove();
      readAll();
      window.close();
      return reads;
    };
    expect(run(JSDOM)).toEqual(run(reference.JSDOM));
  });
});

describe("user-agent stylesheet attribute reads", () => {
  it("should name no class, role, style, data-* or aria-* attribute in jsdom's default stylesheet", () => {
    // Given: jsdom's installed default stylesheet, from which the user-agent table is generated.
    // When: its selectors are scanned for attribute and class reads.
    // Then: none reads class, role, style, data-* or aria-*. The user-agent match memo (which
    // also outlives inline style writes) and the scoped style invalidation rely on this; a jsdom
    // upgrade that breaks it must change both.
    const css = readFileSync(
      join(dirname(require.resolve("jsdom")), "jsdom/browser/default-stylesheet.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = css.replace(/\{[^}]*\}/g, ",");
    const names = [
      ...selectors.matchAll(/\[\s*(?:(?:\*|[^\s|\]=~^$*]*)\|(?!=))?([^\s|\]=~^$*]+)/g),
    ].map(([, name]) => name?.toLowerCase());
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => /^(?:class|role|style|data-|aria-)/.test(name ?? ""))).toEqual(
      [],
    );
    expect(selectors.match(/(?:^|[\s,>+~(])[\w-]*\.[a-z_-]/gi)).toEqual(null);
  });
});

describe("scoped invalidation of completed computed styles with adopted stylesheets", () => {
  it.each(Object.keys(sheets))("should match jsdom with the %s sheet", (name) => {
    // Given: a sheet. When: a sheet is adopted, edited, and the attributes it reads change. Then: reads match.
    const css = sheets[name] ?? "";
    expect(
      firstDifference(trace(JSDOM, css, adoptThenEdit), trace(reference.JSDOM, css, adoptThenEdit)),
    ).toEqual(null);
  });
});

describe("computed-style frame reuse after another Window adopts a stylesheet", () => {
  // Given: another open Window that adopted a stylesheet. When: an edit no rule can see precedes
  // each of n reads in a fresh Window. Then: time stays linear, so reuse is still on there.
  const other = new JSDOM("<!doctype html><p>adopter</p>").window;
  const sheet = new other.CSSStyleSheet();
  sheet.replaceSync("p { color: rgb(1, 2, 3) }");
  other.document.adoptedStyleSheets = [sheet];
  expectLinear(
    "edits text, then reads one element's display, n times",
    styledOf,
    ({ window, target, text, size }) => {
      let total = 0;
      for (let index = 0; index < size; index++) {
        text.data = index % 2 ? "a" : "b";
        total += window.getComputedStyle(target).display.length;
      }
      return total;
    },
    closeStyled,
  );
});
