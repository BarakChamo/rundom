// Checks that the copied list of inherited properties still equals what the installed jsdom marks inherited.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { inheritedProperties } from "../src/css-inherited.js";

const require = createRequire(import.meta.url);
const definitions: Record<
  string,
  { inherited?: boolean }
> = require("rundom-css-reference/lib/generated/css-property-definitions.js");

describe("inheritedProperties", () => {
  it("should list exactly the properties jsdom 31.3.0 marks inherited", () => {
    // Given: jsdom's generated property definitions
    // When: the inherited names are collected, without the custom-property entry
    const expected = Object.keys(definitions)
      .filter((name) => name !== "--*" && definitions[name]?.inherited === true)
      .toSorted();
    // Then: the copied list matches, so RunDOM inherits what jsdom inherits
    expect([...inheritedProperties].toSorted()).toEqual(expected);
  });
});
