// Pins that computed colours keep `currentcolor` and resolve it against the reading element, as jsdom 31.3.0 does.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");

const properties = [
  "text-decoration-color",
  "border-top-color",
  "border-block-start-color",
  "outline-color",
  "caret-color",
  "column-rule-color",
  "row-rule-color",
  "text-emphasis-color",
  "fill",
  "stroke",
  "-webkit-text-fill-color",
  "-webkit-text-stroke-color",
  "accent-color",
  "background-color",
  "flood-color",
  "lighting-color",
  "stop-color",
  "box-shadow",
  "color",
];
/** Each fixture's markup for one property; the target is #t. */
const fixtures: Record<string, (name: string) => string> = {
  undeclared: () => `<div><span id=t>x</span></div>`,
  "own colour": () => `<div><span id=t style="color: red">x</span></div>`,
  declared: (name) => `<div><span id=t style="color: red; ${name}: currentcolor">x</span></div>`,
  "declared in a rule": (name) =>
    `<style>#t { color: red; ${name}: currentColor }</style><div><span id=t>x</span></div>`,
  "declared on the parent": (name) =>
    `<div style="color: blue; ${name}: currentcolor"><span id=t style="color: red">x</span></div>`,
  "explicitly inherited": (name) =>
    `<div style="color: blue; ${name}: currentcolor"><span id=t style="color: red; ${name}: inherit">x</span></div>`,
  unset: (name) =>
    `<div style="color: blue; ${name}: currentcolor"><span id=t style="color: red; ${name}: unset">x</span></div>`,
  "from shorthands": () =>
    `<div><span id=t style="color: red; text-decoration: underline; border: 1px solid; outline: 1px solid; column-rule: 1px solid; text-emphasis: circle; -webkit-text-stroke: 1px">x</span></div>`,
  "in a colour function": (name) =>
    `<div style="color: blue; ${name}: color-mix(in srgb, currentcolor 50%, white)"><span id=t style="color: red">x</span></div>`,
};

function read(Implementation: typeof JSDOM, html: string, name: string): string {
  const { window } = new Implementation(html);
  try {
    const target = window.document.getElementById("t");
    if (!target) throw new Error("Expected the fixture's target");
    return window.getComputedStyle(target).getPropertyValue(name);
  } finally {
    window.close();
  }
}

describe("getComputedStyle currentcolor", () => {
  for (const [fixture, markup] of Object.entries(fixtures))
    it(`should resolve currentcolor ${fixture} as jsdom does`, () => {
      const differing: string[] = [];
      for (const name of properties) {
        // Given: the fixture for one colour property
        const html = markup(name);
        // When: the target's computed value is read in each implementation
        const ours = read(JSDOM, html, name);
        const theirs = read(ReferenceJSDOM, html, name);
        // Then: both read the same, resolved or as the keyword
        if (ours !== theirs) differing.push(`${name}: ${ours} jsdom ${theirs}`);
      }
      expect(differing).toEqual([]);
    });
});
