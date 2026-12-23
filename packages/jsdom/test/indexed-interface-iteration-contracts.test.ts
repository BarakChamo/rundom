// Pins that every interface jsdom iterates with Array's own iterator iterates the same way on RunDOM: WebIDL
// gives each interface with indexed properties `Array.prototype[Symbol.iterator]`, which is live and unbranded.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];

const arrayIterator: unknown = Array.prototype[Symbol.iterator];
const markup =
  '<style media="screen, print">@keyframes k { from { top: 0 } to { top: 1px } } a { color: red }</style>' +
  '<form id="f" class="c" title="t"><input name="a"><input name="b"></form>';

/** The prototype of `window[name]`, when the Window has that interface. */
function prototypeOf(window: Window, name: string): object | undefined {
  if (name === "localStorage" || name === "sessionStorage") return undefined;
  const constructor: unknown = Reflect.get(window, name);
  const prototype: unknown =
    typeof constructor === "function" ? Reflect.get(constructor, "prototype") : undefined;
  return typeof prototype === "object" && prototype !== null ? prototype : undefined;
}

/** What iterating each indexed object of the document yields, as comparable labels. */
function iterated(window: Window): unknown {
  const document = window.document;
  const sheet = document.styleSheets[0];
  const form = document.querySelector("form");
  if (!sheet || !form) throw new Error("Expected the sheet and the form");
  const subjects: Record<string, unknown> = {
    form,
    attributes: form.attributes,
    sheets: document.styleSheets,
    rules: sheet.cssRules,
    media: sheet.media,
    keyframes: sheet.cssRules[0],
    plugins: window.navigator.plugins,
    mimeTypes: window.navigator.mimeTypes,
  };
  const label = (value: unknown): unknown =>
    typeof value === "object" && value !== null
      ? (Reflect.get(value, "name") ?? Reflect.get(value, "cssText") ?? Reflect.get(value, "type"))
      : value;
  const out: Record<string, unknown> = {};
  for (const [name, subject] of Object.entries(subjects))
    out[name] = Array.from(subject as Iterable<unknown>, label);
  // Membership is read at every step: removing an attribute mid-iteration shortens the walk.
  const live: unknown[] = [];
  for (const attribute of form.attributes) {
    live.push(attribute.name);
    form.removeAttribute("title");
  }
  out["live"] = live;
  return out;
}

describe("indexed interface iteration contracts", () => {
  it("should resolve Array's iterator wherever jsdom defines it", () => {
    // Given: every interface whose jsdom prototype carries Array's own iterator.
    const expected = new reference.JSDOM("").window;
    const actual = new JSDOM("").window;
    try {
      const different: string[] = [];
      // When: the same interface is looked up on RunDOM.
      for (const name of Object.getOwnPropertyNames(expected)) {
        const theirs = prototypeOf(expected, name);
        if (!theirs || !Object.hasOwn(theirs, Symbol.iterator)) continue;
        if (Reflect.get(theirs, Symbol.iterator) !== arrayIterator) continue;
        const ours = prototypeOf(actual, name);
        if (ours && Reflect.get(ours, Symbol.iterator) !== arrayIterator) different.push(name);
      }
      // Then: none resolves to anything else.
      expect(different).toEqual([]);
    } finally {
      expected.close();
      actual.close();
    }
  });

  it("should iterate indexed objects to the same members as jsdom, reading membership live", () => {
    // Given: the same document on both engines.
    const expected = new reference.JSDOM(markup).window;
    const actual = new JSDOM(markup).window;
    try {
      // When / Then: every indexed object iterates to the same labels.
      expect(iterated(actual)).toEqual(iterated(expected));
    } finally {
      expected.close();
      actual.close();
    }
  });

  it("should iterate a drag data item list without a brand", () => {
    // jsdom 31.3.0 has no DataTransfer, so this pins the WebIDL answer on RunDOM alone.
    // Given: a Window with drag data interfaces.
    const { window } = new JSDOM("");
    try {
      // When: the item list's iterator is read.
      const prototype = prototypeOf(window, "DataTransferItemList");
      // Then: it is Array's own.
      expect(prototype && Reflect.get(prototype, Symbol.iterator)).toBe(arrayIterator);
    } finally {
      window.close();
    }
  });
});
