// Page code lists interface members with `for…in`, spread and `Object.keys`; every member jsdom makes enumerable must be enumerable here too.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Win = JSDOM["window"];

/** Members of `holder` that jsdom enumerates and the candidate does not, as `Interface.member`. */
function hiddenMembers(
  candidate: Win,
  expected: Win,
  holder: "prototype" | "constructor",
): string[] {
  const hidden: string[] = [];
  for (const name of Object.getOwnPropertyNames(expected)) {
    if (!/^[A-Z]/.test(name)) continue;
    const theirs: unknown = Reflect.get(expected, name);
    const ours: unknown = Reflect.get(candidate, name);
    if (typeof theirs !== "function" || typeof ours !== "function") continue;
    const [expectedHolder, candidateHolder] =
      holder === "prototype" ? [theirs.prototype, ours.prototype] : [theirs, ours];
    if (!expectedHolder || !candidateHolder) continue;
    for (const key of Object.keys(expectedHolder)) {
      const descriptor = Object.getOwnPropertyDescriptor(candidateHolder, key);
      if (descriptor && !descriptor.enumerable) hidden.push(`${name}.${key}`);
    }
  }
  return hidden;
}

describe("Interface member enumeration", () => {
  it.each([
    ["without a script realm", {}],
    ["with a script realm", { runScripts: "outside-only" as const }],
  ])("should enumerate every prototype and static member jsdom enumerates (%s)", (_, options) => {
    // Given: a Window from each implementation
    const candidate = new JSDOM("", options).window;
    const expected = new reference.JSDOM("", options).window;

    // When: each interface's members are compared
    // Then: none that jsdom enumerates is hidden
    expect(hiddenMembers(candidate, expected, "prototype")).toEqual([]);
    expect(hiddenMembers(candidate, expected, "constructor")).toEqual([]);
  });

  it("should list an input's validity flags with for…in", () => {
    // Given: a required, empty input
    const { document } = new JSDOM("<input required>").window;
    const validity: object = Reflect.get(document.querySelector("input") ?? {}, "validity");

    // When: a form library copies the flags with for…in
    const copy: Record<string, boolean> = {};
    for (const key in validity) copy[key] = Reflect.get(validity, key);

    // Then: every flag is copied
    expect(copy).toEqual({
      badInput: false,
      customError: false,
      patternMismatch: false,
      rangeOverflow: false,
      rangeUnderflow: false,
      stepMismatch: false,
      tooLong: false,
      tooShort: false,
      typeMismatch: false,
      valueMissing: true,
      valid: false,
    });
  });

  it("should leave the language's own prototypes and internal helpers out of enumeration", () => {
    // Given: a Window with its own script realm
    const window = new JSDOM("", { runScripts: "outside-only" }).window;

    // When: a text node and the realm's Array prototype are enumerated
    const textKeys: string[] = [];
    for (const key in window.document.createTextNode("x")) textKeys.push(key);

    // Then: no internal helper appears and Array.prototype stays empty
    expect(textKeys).toContain("data");
    expect(textKeys).not.toContain("dataRecord");
    expect(Object.keys(Reflect.get(window, "Array").prototype)).toEqual([]);
    expect(Object.keys(Array.prototype)).toEqual([]);
  });
});
