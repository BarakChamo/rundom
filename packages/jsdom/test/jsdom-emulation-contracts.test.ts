// Pins what test suites do to stand in for features jsdom lacks or to fake platform objects: the same code
// must keep working on RunDOM, which has the feature or brands the object.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

describe("jsdom emulation contracts", () => {
  it("should accept defining a form's named property to the control it already names", () => {
    // Given: a form whose control shadows the native reset method.
    const { window } = new JSDOM('<form><input name="reset"><input name="other"></form>');
    try {
      const form = window.document.querySelector("form");
      const [input, other] = window.document.querySelectorAll("input");
      if (!form || !input || !other) throw new Error("Expected the form and its controls");
      // When: a suite written for jsdom defines the named property by hand.
      Object.defineProperty(form, "reset", { value: input });
      // Then: the form still names the control, and any other definition is refused as browsers do.
      expect(Reflect.get(form, "reset")).toBe(input);
      expect(Reflect.defineProperty(form, "reset", { value: other })).toBe(false);
      expect(Reflect.defineProperty(form, "reset", { get: () => input })).toBe(false);
      input.remove();
      expect(typeof Reflect.get(form, "reset")).toBe("function");
    } finally {
      window.close();
    }
  });

  it("should iterate a hand-built FileList by its length and indices", () => {
    // Given: an object that only inherits from FileList.prototype, with its own index and length.
    const { window } = new JSDOM("");
    try {
      const file = new window.File(["1"], "first.pdf");
      const fake: unknown = Object.create(window.FileList.prototype);
      Object.defineProperty(fake, 0, { value: file, enumerable: true });
      Object.defineProperty(fake, "length", { value: 1 });
      const input = window.document.createElement("input");
      input.setAttribute("type", "file");
      // When: it is iterated, as a deep-equality check does.
      const iterate = Reflect.get(window.FileList.prototype, Symbol.iterator);
      // Then: iteration is Array's own, so it needs no FileList brand, and a real list still iterates.
      expect(iterate).toBe(Array.prototype[Symbol.iterator]);
      expect(Array.from(fake as Iterable<unknown>)).toEqual([file]);
      expect(Array.from(Reflect.get(input, "files"))).toEqual([]);
    } finally {
      window.close();
    }
  });
});
