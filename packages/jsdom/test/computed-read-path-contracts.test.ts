// Pins that a first computed read answered without materializing the declaration (margins included) equals the materialized value and jsdom 31.0.1's, and that sheet discovery after a sheet insertion does not rewalk unrelated subtrees.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { measureScaling } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Element = InstanceType<Window["Element"]>;

// Properties the deferred declaration can answer on a first read.
const properties = [
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "display",
  "visibility",
  "content-visibility",
  "position",
  "box-sizing",
  "opacity",
  "z-index",
  "width",
  "height",
  "min-width",
  "max-height",
  "overflow-x",
  "color",
];

const sheets: Record<string, string> = {
  "lengths, percentages and keywords": `
    .a { margin: 1em 2% auto -3px; width: 50%; display: flex }
    .a > * { margin-left: calc(1em + 2px); margin-top: 1.5rem; z-index: 2; position: relative }
    .b { margin-right: 0; margin-bottom: 4pt; opacity: .5; box-sizing: border-box }
    p { margin-block: 3px 5px }
    li { margin-inline-start: 7px }`,
  "var(), inherit, revert and !important": `
    :root { --m: 9px; --d: block }
    .a { margin-left: var(--m); margin-top: var(--missing, 2px); display: var(--d) }
    .a > * { margin-left: inherit; margin-right: revert; visibility: hidden }
    .b { margin-bottom: 1px !important; display: inline !important }
    span { margin-bottom: 8px; margin-top: unset; margin-right: initial }`,
  "layers, media, supports and nesting": `
    @layer base, top;
    @layer top { .a { margin-left: 4px; display: grid } }
    @layer base { .a { margin-left: 40px !important; margin-top: 3px } }
    @media (min-width: 1px) { .b { margin-right: 6px; position: absolute } }
    @media (max-width: 1px) { .b { margin-right: 60px } }
    @supports (display: grid) { span { margin-top: 2px } }
    .a { & span { margin-bottom: 11px } &:not(.zz) { opacity: .25 } }`,
  "writing modes and logical pairs": `
    .a { direction: rtl; margin-inline-start: 5px; margin-left: 6px }
    .b { writing-mode: vertical-rl; margin-block-start: 7px; margin-inline-end: 8px }
    span { margin-inline: 1px 2px; margin-right: 3px }
    li { margin: 4px; margin-block-end: 9px }`,
};

const body = `<div class="a"><p class="b" style="margin-left: 12px">x<span>s</span></p><ul><li>i</li><li class="b">j</li></ul></div>
  <section class="b"><span style="margin: 1px 2px !important">t</span><em>e</em></section><host-box></host-box>`;

function open(make: typeof JSDOM, css: string): Window {
  const { window } = new make(
    `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`,
  );
  const host = window.document.querySelector("host-box");
  const shadow = host?.attachShadow({ mode: "open" });
  if (shadow)
    shadow.innerHTML = `<style>:host { margin-left: 3px } div { margin-top: 1em; display: flex } ::slotted(*) { margin: 2px }</style><div><span>p</span></div>`;
  return window;
}

function elementsOf(window: Window): Element[] {
  const shadow = window.document.querySelector("host-box")?.shadowRoot;
  return [window.document, ...(shadow ? [shadow] : [])]
    .flatMap((root) => [...root.querySelectorAll("*")])
    .filter((element) => element.localName !== "style");
}

// Changes what several rules match and what the inline style says, between reads.
function mutate(window: Window): void {
  const [first, second] = window.document.querySelectorAll(".b");
  first?.classList.remove("b");
  second?.setAttribute("style", "margin-left: 2em; display: none");
  window.document.querySelector("span")?.classList.add("a");
}

/** First reads of one property on every element, top down, each the element's first read. */
function firstReads(make: typeof JSDOM, css: string, name: string, edit: boolean): string[] {
  const window = open(make, css);
  try {
    if (edit) {
      for (const element of elementsOf(window))
        // Computed declarations serialize empty, as in jsdom.
        expect(window.getComputedStyle(element).cssText).toBe("");
      mutate(window);
    }
    return elementsOf(window).flatMap((element) => [
      window.getComputedStyle(element).getPropertyValue(name),
      window.getComputedStyle(element, "::before").getPropertyValue(name),
    ]);
  } finally {
    window.close();
  }
}

/** The same values read after enumeration has materialized each declaration. */
function materializedReads(css: string, name: string, edit: boolean): string[] {
  const window = open(JSDOM, css);
  try {
    if (edit) mutate(window);
    return elementsOf(window).flatMap((element) =>
      [window.getComputedStyle(element), window.getComputedStyle(element, "::before")].map(
        (style) => {
          Array.from(style);
          return style.getPropertyValue(name);
        },
      ),
    );
  } finally {
    window.close();
  }
}

describe("Window.getComputedStyle first reads without materializing", () => {
  for (const [sheet, css] of Object.entries(sheets))
    for (const edit of [false, true])
      it(`should equal the materialized value and jsdom for the ${sheet} sheet${edit ? " after edits" : ""}`, () => {
        // Given: a varied document. When: each property is first read on every element and its
        // ::before. Then: the answers equal the materialized declaration's and jsdom's.
        for (const name of properties) {
          const fast = firstReads(JSDOM, css, name, edit);
          expect(fast, name).toEqual(materializedReads(css, name, edit));
          expect(fast, name).toEqual(firstReads(reference.JSDOM, css, name, edit));
        }
      }, 60_000);
});

describe("stylesheet discovery after a sheet insertion", () => {
  it("should not rewalk a large body for each inserted head sheet", () => {
    // Given: n unstyled body elements. When: a style is inserted into head, one element is read
    // and the style removed, repeatedly. Then: the cost does not grow with n, as it did while
    // each discovery walked the whole document.
    const verdict = measureScaling(
      (size) => {
        const items = "<div><span></span></div>".repeat(size);
        const { window } = new JSDOM(`<!doctype html><head></head><body>${items}</body>`);
        const target = window.document.querySelector("span");
        if (!target) throw new Error("Expected the fixture");
        return { window, target };
      },
      ({ window, target }) => {
        const style = window.document.createElement("style");
        style.textContent = "span { margin-left: 1px }";
        window.document.head?.append(style);
        const value = window.getComputedStyle(target).getPropertyValue("margin-left");
        style.remove();
        return value;
      },
      ({ window }) => window.close(),
    );
    expect(verdict.ratio, "time ratio for a 4x larger body").toBeLessThan(2.5);
  }, 30_000);
});
