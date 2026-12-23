// Pins that the caches and the same-value shortcut on the inline style write path change no result: a block
// serializes the same on its first occurrence (computed) and on every repeat (remembered), and same-value
// writes publish nothing, as on jsdom.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Write = readonly [property: string, value: string, priority?: string];

const blocks: readonly (readonly Write[])[] = [
  [
    ["width", "1px"],
    ["margin", "0 auto"],
    ["background-color", "var(--c)"],
    ["display", "inline-flex"],
  ],
  [
    ["border", "1px solid red"],
    ["color", "blue"],
    ["border-top-color", "green"],
    ["outline", "none"],
    ["padding", "0"],
  ],
  [
    ["outline-width", "medium"],
    ["outline-style", "none"],
    ["outline-color", "currentcolor"],
    ["height", "2px"],
  ],
  [
    ["background", "url(a.png) no-repeat, linear-gradient(red, blue)"],
    ["background-size", "cover, auto"],
    ["opacity", "0.5"],
  ],
  [
    ["font", "20px serif"],
    ["line-height", "1.25"],
    ["transform", "translate(1px, 2px)"],
    ["color", "red", "important"],
  ],
];

/** Applies `block` twice over to a fresh element and records each serialization and its mutation records. */
function trace(window: JSDOM["window"], block: readonly Write[]): unknown {
  const document = window.document;
  const body = document.body;
  if (!body) throw new Error("Expected a body");
  const out: unknown[] = [];
  const element = document.createElement("div");
  body.append(element);
  const observer = new window.MutationObserver(() => {});
  observer.observe(element, { attributes: true, attributeOldValue: true });
  const style: unknown = Reflect.get(element, "style");
  const setProperty: unknown = Reflect.get(style ?? {}, "setProperty");
  if (typeof setProperty !== "function") throw new Error("Expected an inline style");
  for (let round = 0; round < 2; round++) {
    for (const [property, value, priority] of block) {
      Reflect.apply(setProperty, style, [property, value, priority ?? ""]);
      out.push([
        element.getAttribute("style"),
        observer.takeRecords().map((record) => record.oldValue),
      ]);
    }
  }
  // A different priority or spelling of a held value is a real write.
  const [property, value] = block[0] ?? ["width", "1px"];
  Reflect.apply(setProperty, style, [property, value, "important"]);
  Reflect.apply(setProperty, style, [property, value.toUpperCase(), ""]);
  out.push([element.getAttribute("style"), observer.takeRecords().length]);
  return out;
}

describe("inline style write cache contracts", () => {
  it("should serialize a repeated block exactly as its first occurrence", () => {
    // Given: blocks with shorthands, borders, outlines and backgrounds, each new to this Window's process.
    const { window } = new JSDOM("<body></body>", { url: "http://localhost/" });
    try {
      for (const block of blocks) {
        // When: the block is written to one element, then again to another.
        const first = trace(window, block);
        const repeated = trace(window, block);
        // Then: the remembered serializations equal the computed ones, write for write.
        expect(repeated).toEqual(first);
      }
    } finally {
      window.close();
    }
  });

  it("should publish same-value writes and repeated blocks exactly as jsdom", () => {
    // Given: blocks both engines serialize alike, on the same empty document.
    const agreed: readonly (readonly Write[])[] = [
      [
        ["width", "1px"],
        ["color", "blue"],
        ["opacity", "0.5"],
        ["display", "inline-flex"],
      ],
      blocks[3] ?? [],
    ];
    const expected = new reference.JSDOM("<body></body>", { url: "http://localhost/" }).window;
    const actual = new JSDOM("<body></body>", { url: "http://localhost/" }).window;
    try {
      for (const block of agreed) {
        // When / Then: every write, same-value rewrite and repeat yields the same text and records.
        expect(trace(actual, block)).toEqual(trace(expected, block));
        expect(trace(actual, block)).toEqual(trace(expected, block));
      }
    } finally {
      expected.close();
      actual.close();
    }
  });
});
