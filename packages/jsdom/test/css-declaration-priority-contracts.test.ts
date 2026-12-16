// Pins that an important longhand and a shorthand covering it, and overflow and its axes, resolve and serialize as jsdom 31.0.1 does.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");
type Window = JSDOM["window"];

/** A longhand, a shorthand that covers it, and the longhands read back. */
const families: readonly (readonly [string, string, readonly string[]])[] = [
  ["top: 4px", "inset: 1px", ["top", "left"]],
  ["margin-top: 4px", "margin: 1px", ["margin-top", "margin-left"]],
  ["padding-left: 4px", "padding: 1px", ["padding-left", "padding-top"]],
  ["border-top-width: 4px", "border: 1px solid red", ["border-top-width", "border-left-width"]],
  ["border-top-color: blue", "border-color: red", ["border-top-color", "border-left-color"]],
  [
    "border-left-style: dotted",
    "border-left: 1px solid",
    ["border-left-style", "border-left-width"],
  ],
  ["font-size: 20px", "font: 12px serif", ["font-size", "font-family"]],
  ["background-color: red", "background: blue", ["background-color", "background-image"]],
  ["flex-grow: 3", "flex: 1", ["flex-grow", "flex-basis"]],
  ["overflow-x: hidden", "overflow: scroll", ["overflow-x", "overflow-y", "overflow"]],
  ["row-gap: 4px", "gap: 1px", ["row-gap", "column-gap"]],
  ["transition-duration: 4s", "transition: opacity 1s", ["transition-duration"]],
  ["animation-duration: 4s", "animation: x 1s", ["animation-duration", "animation-name"]],
  ["color: red", "all: unset", ["color", "display"]],
  ["outline-width: 4px", "outline: 1px solid", ["outline-width", "outline-style"]],
  ["list-style-type: square", "list-style: circle", ["list-style-type"]],
  ["text-decoration-line: overline", "text-decoration: underline", ["text-decoration-line"]],
  ["inset-block-start: 4px", "inset: 1px", ["top", "inset-block-start"]],
  ["margin-inline-start: 4px", "margin: 1px", ["margin-left"]],
];
/** L is the longhand, S the shorthand, ! marks the important one, in declaration order. */
const orders: Record<string, (longhand: string, shorthand: string) => string> = {
  "L!S": (l, s) => `${l} !important; ${s}`,
  "S!L": (l, s) => `${s} !important; ${l}`,
  "L!S!": (l, s) => `${l} !important; ${s} !important`,
  "S!L!": (l, s) => `${s} !important; ${l} !important`,
  "LS!": (l, s) => `${l}; ${s} !important`,
};
const origins = ["rule", "attribute", "setProperty"] as const;

// Known serialization differences that predate the priority fix. Computed values, values and
// priorities match jsdom in every case; these differ only in cssText or item() order. Remove a
// key when it is fixed.
const knownSerialization = new Set([
  // RunDOM's border serializer neither combines important sides into `border` nor keeps
  // `border-image` with the sides, and lists an important longhand after the shorthand's others.
  ..."rule|attribute"
    .split("|")
    .flatMap((origin) =>
      ["L!S", "S!L", "L!S!", "S!L!", "LS!"].map((order) => `${origin} ${order} border-top-width`),
    ),
  ..."setProperty S!L|setProperty L!S!|setProperty S!L!|setProperty LS!"
    .split("|")
    .map((key) => `${key} border-top-width`),
  "rule L!S border-top-color",
  "attribute L!S border-top-color",
  "rule L!S border-left-style",
  "attribute L!S border-left-style",
  "setProperty S!L border-left-style",
  // RunDOM serializes `outline` as "solid 1px" and its initial colour as currentcolor, not auto.
  ...["rule", "attribute", "setProperty"]
    .flatMap((origin) =>
      ["L!S", "S!L", "L!S!", "S!L!", "LS!"].map((order) => `${origin} ${order} outline-width`),
    )
    .filter((key) => key !== "attribute L!S outline-width"),
  // A stored background shorthand keeps its longhands in cssstyle's order.
  "rule S!L! background-color",
  "attribute S!L! background-color",
  // setProperty replaces a longhand in place in jsdom; RunDOM's cssstyle appends some.
  "setProperty S!L margin-top",
  "setProperty S!L! margin-top",
  "setProperty L!S font-size",
  "setProperty L!S! font-size",
  "setProperty LS! font-size",
  "setProperty L!S background-color",
  "setProperty S!L background-color",
  "setProperty L!S! background-color",
  "setProperty LS! background-color",
  "setProperty S!L flex-grow",
  "setProperty S!L! flex-grow",
]);

type Reading = { computed: string; declared: string; text: string; items: string };

function read(
  Implementation: typeof JSDOM,
  origin: (typeof origins)[number],
  text: string,
  names: readonly string[],
): Reading {
  const html =
    origin === "rule"
      ? `<style>#t { ${text} }</style><span id=t>x</span>`
      : origin === "attribute"
        ? `<span id=t style="${text}">x</span>`
        : "<span id=t>x</span>";
  const { window } = new Implementation(html);
  try {
    const target = window.document.getElementById("t");
    if (!target) throw new Error("Expected the fixture's target");
    if (origin === "setProperty")
      for (const part of text.split(";")) {
        const match = /^\s*([\w-]+):\s*(.*?)(\s*!important)?$/.exec(part);
        if (!match?.[1] || match[2] === undefined) throw new Error(`Unparsed ${part}`);
        target.style.setProperty(match[1], match[2], match[3] ? "important" : "");
      }
    const sheet = window.document.styleSheets[0]?.cssRules[0];
    const style = origin === "rule" && sheet && "style" in sheet ? sheet.style : target.style;
    if (!(style instanceof window.CSSStyleDeclaration)) throw new Error("Expected a declaration");
    const computed = window.getComputedStyle(target);
    return {
      computed: names.map((name) => computed.getPropertyValue(name)).join(" | "),
      declared: names
        .map((name) => `${style.getPropertyValue(name)}/${style.getPropertyPriority(name)}`)
        .join(" | "),
      text: style.cssText,
      items: Array.from({ length: style.length }, (_, index) => style.item(index)).join(","),
    };
  } finally {
    window.close();
  }
}

describe("CSSStyleDeclaration priorities between a longhand and its shorthand", () => {
  it("should keep an important longhand and resolve every family as jsdom does", () => {
    const values: string[] = [];
    const serialization: string[] = [];
    for (const [longhand, shorthand, names] of families)
      for (const [order, write] of Object.entries(orders))
        for (const origin of origins) {
          // Given: one longhand and a covering shorthand, one of them important
          const text = write(longhand, shorthand);
          // When: they meet in one rule, one style attribute, or two setProperty calls
          const ours = read(JSDOM, origin, text, names);
          const theirs = read(ReferenceJSDOM, origin, text, names);
          const key = `${origin} ${order} ${longhand.split(":")[0]}`;
          // Then: computed values, values and priorities match jsdom
          if (ours.computed !== theirs.computed || ours.declared !== theirs.declared)
            values.push(`${key}: ${JSON.stringify(ours)} ${JSON.stringify(theirs)}`);
          // And: cssText and item order match jsdom, except the known differences
          const same = ours.text === theirs.text && ours.items === theirs.items;
          if (same === knownSerialization.has(key)) serialization.push(key);
        }
    expect(values).toEqual([]);
    expect(serialization).toEqual([]);
  }, 60_000);
});

describe("CSSStyleDeclaration overflow and its axes", () => {
  const sequences: readonly (readonly (readonly [string, string])[])[] = [
    [
      ["overflow", "hidden auto"],
      ["overflow-x", "clip"],
    ],
    [
      ["overflow", "hidden"],
      ["overflow-y", "visible"],
    ],
    [
      ["overflow", "scroll"],
      ["overflow-x", "visible"],
    ],
    [
      ["overflow-x", "clip"],
      ["overflow-y", "auto"],
    ],
    [
      ["overflow-x", "hidden"],
      ["overflow", "scroll"],
    ],
    [
      ["overflow", "auto"],
      ["overflow-block", "hidden"],
    ],
    [["overflow", "clip auto"]],
    [["overflow", "visible hidden"]],
    [["overflow", "inherit"]],
    [["overflow", "hidden scroll auto"]],
  ];
  for (const origin of origins)
    it(`should read the shorthand from the axes after ${origin} writes as jsdom does`, () => {
      const differing: string[] = [];
      for (const sequence of sequences) {
        // Given: an overflow shorthand and axis writes in one origin
        const text = sequence.map(([name, value]) => `${name}: ${value}`).join("; ");
        // When: the declaration and the computed style are read
        const names = ["overflow", "overflow-x", "overflow-y", "overflow-block"];
        const ours = read(JSDOM, origin, text, names);
        const theirs = read(ReferenceJSDOM, origin, text, names);
        // Then: every reading matches jsdom
        if (JSON.stringify(ours) !== JSON.stringify(theirs))
          differing.push(`${text}: ${JSON.stringify(ours)} ${JSON.stringify(theirs)}`);
      }
      expect(differing).toEqual([]);
    });
});
