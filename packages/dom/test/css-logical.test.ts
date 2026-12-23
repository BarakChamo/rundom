// Checks that the copied flow-relative groups and their physical mapping still equal the installed jsdom's.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { logicalGroups, logicalPairs } from "../src/css-logical.js";

const require = createRequire(import.meta.url);
const groups: Record<
  string,
  [string[], string[]]
> = require("rundom-css-reference/lib/jsdom/living/css/properties/logical.js");
const {
  getPairs,
}: {
  getPairs: (writingMode: string, direction: string) => Map<string, string>;
} = require("rundom-css-reference/lib/jsdom/living/css/utils/logical-properties.js");

describe("logicalGroups", () => {
  it("should list exactly jsdom 31.3.0's logical property groups", () => {
    // Given: jsdom's group table
    // When: the copied table is read back in the same shape
    // Then: every group and member matches
    expect(Object.fromEntries(logicalGroups)).toEqual(groups);
  });
});

describe("logicalPairs", () => {
  it("should map every flow-relative longhand as jsdom does in every writing mode and direction", () => {
    for (const writingMode of [
      "horizontal-tb",
      "vertical-rl",
      "vertical-lr",
      "sideways-rl",
      "sideways-lr",
    ])
      for (const direction of ["ltr", "rtl"]) {
        // Given: jsdom's pairs for the writing mode and direction
        const reference = getPairs(writingMode, direction);
        // When: RunDOM maps each flow-relative longhand
        const ours = logicalPairs(writingMode, direction === "rtl");
        // Then: each maps to jsdom's physical longhand
        for (const [logical, physical] of ours)
          expect([writingMode, direction, logical, physical]).toEqual([
            writingMode,
            direction,
            logical,
            reference.get(logical),
          ]);
        expect(ours.size).toBe(Object.values(groups).flatMap(([logical]) => logical).length);
      }
  });
});
