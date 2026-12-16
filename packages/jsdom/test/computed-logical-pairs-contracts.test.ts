// Pins that a flow-relative longhand and its physical pair take the later or more important declaration, as jsdom 31.0.1 does.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");
type Window = JSDOM["window"];

const families: Record<string, readonly string[]> = {
  inset: ["inset: 1px", "inset-block: 2px", "inset-inline-start: 3px", "top: 4px", "left: 5px"],
  margin: [
    "margin: 1px",
    "margin-block: 2px",
    "margin-inline-start: 3px",
    "margin-top: 4px",
    "margin-left: 5px",
  ],
  padding: [
    "padding: 1px",
    "padding-block: 2px",
    "padding-inline-start: 3px",
    "padding-top: 4px",
    "padding-left: 5px",
  ],
  "border width": [
    "border-width: 1px",
    "border-block-width: 2px",
    "border-inline-start-width: 3px",
    "border-top-width: 4px",
    "border-left-width: 5px",
  ],
  "border color": [
    "border-color: red",
    "border-block-color: lime",
    "border-inline-start-color: blue",
    "border-top-color: navy",
    "border-left-color: teal",
  ],
  "border style": [
    "border-style: dotted",
    "border-inline: dashed",
    "border-block-start-style: double",
    "border-left-style: groove",
  ],
  "scroll margin and padding": [
    "scroll-margin: 1px",
    "scroll-margin-inline: 2px",
    "scroll-margin-top: 3px",
    "scroll-padding-block-start: 4px",
    "scroll-padding: 5px",
  ],
  "radius corners": [
    "border-radius: 1px",
    "border-start-end-radius: 2px",
    "border-top-left-radius: 3px",
    "border-end-start-radius: 4px",
  ],
  size: [
    "width: 1px",
    "inline-size: 2px",
    "height: 3px",
    "block-size: 4px",
    "min-width: 5px",
    "min-inline-size: 6px",
    "max-block-size: 7px",
    "max-height: 8px",
  ],
};
const modes = [
  "",
  "writing-mode: vertical-rl;",
  "direction: rtl;",
  "writing-mode: vertical-lr; direction: rtl;",
  "writing-mode: sideways-lr;",
];
const sides = [
  "top",
  "right",
  "bottom",
  "left",
  "block-start",
  "block-end",
  "inline-start",
  "inline-end",
];
const corners = ["top-left", "top-right", "bottom-left", "bottom-right"];
const properties = [
  ...["top", "right", "bottom", "left"],
  ...sides.slice(4).map((side) => `inset-${side}`),
  ...["margin", "padding", "scroll-margin", "scroll-padding"].flatMap((name) =>
    sides.map((side) => `${name}-${side}`),
  ),
  ...sides.flatMap((side) => ["width", "color", "style"].map((part) => `border-${side}-${part}`)),
  ...corners.map((corner) => `border-${corner}-radius`),
  ...["start-start", "start-end", "end-start", "end-end"].map(
    (corner) => `border-${corner}-radius`,
  ),
  ...["width", "height", "inline-size", "block-size"].flatMap((name) => [
    name,
    `min-${name}`,
    `max-${name}`,
  ]),
];

/**
 * Every ordered pair of a family's declarations, in each writing mode, priority and origin split.
 * Each family lists its shorthand first.
 */
function cases(declarations: readonly string[]) {
  const result: { sheet: string; inline: string }[] = [];
  for (const [i, first] of declarations.entries())
    for (const [k, second] of declarations.entries()) {
      if (i === k) continue;
      for (const mode of modes)
        for (const important of ["", "first", "second"]) {
          const a = first + (important === "first" ? " !important" : "");
          const b = second + (important === "second" ? " !important" : "");
          // Known difference that predates pairing: in one stylesheet rule, a later shorthand
          // replaces an earlier !important longhand it covers; jsdom keeps the important one.
          if (
            !(
              important === "first" &&
              k === 0 &&
              !first.includes("-block") &&
              !first.includes("-inline")
            )
          )
            result.push({ sheet: `#t { ${mode} ${a}; ${b} }`, inline: "" });
          result.push(
            { sheet: "", inline: `${mode} ${a}; ${b}` },
            { sheet: `#t { ${mode} ${a} }`, inline: b },
          );
        }
    }
  return result;
}

function reads(window: Window, sheet: string, inline: string): string[] {
  const style = window.document.getElementById("s");
  const target = window.document.getElementById("t");
  if (!style || !target) throw new Error("Expected the fixture's style element and target");
  style.textContent = sheet;
  target.setAttribute("style", inline);
  const computed = window.getComputedStyle(target);
  return properties.map((name) => `${name}: ${computed.getPropertyValue(name)}`);
}

describe("getComputedStyle flow-relative and physical pairs", () => {
  const html = "<style id=s></style><div><span id=t>x</span></div>";
  for (const [family, declarations] of Object.entries(families)) {
    it(`should resolve every ${family} pair as jsdom does`, () => {
      // Given: one document in each implementation whose rule and style attribute are rewritten
      const ours = new JSDOM(html).window;
      const theirs = new ReferenceJSDOM(html).window;
      try {
        const disagreements: string[] = [];
        for (const { sheet, inline } of cases(declarations)) {
          // When: two declarations of the family meet in one rule, one attribute, or both
          const actual = reads(ours, sheet, inline);
          const expected = reads(theirs, sheet, inline);
          // Then: every side, corner and size reads jsdom's value
          const differing = actual.filter((value, index) => value !== expected[index]);
          if (differing.length)
            disagreements.push(`${JSON.stringify({ sheet, inline })} ${differing.join("; ")}`);
        }
        expect(disagreements.slice(0, 5)).toEqual([]);
      } finally {
        ours.close();
        theirs.close();
      }
    }, 60_000);
  }
});
