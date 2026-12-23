// Checks that cssstyle's legacy aliases plus the copied missing ones equal jsdom 31.3.0's alias table.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { missingAliases } from "../src/css-aliases.js";

const require = createRequire(import.meta.url);
const {
  aliases,
}: {
  aliases: ReadonlyMap<string, string>;
} = require("rundom-css-reference/lib/jsdom/living/css/properties/compatibility.js");
const definitions: ReadonlyMap<
  string,
  { legacyAliasOf?: string }
> = require("cssstyle/lib/generated/propertyDefinitions");

describe("missingAliases", () => {
  it("should complete cssstyle's legacy aliases to exactly jsdom's", () => {
    // Given: cssstyle's legacyAliasOf entries and the copied missing aliases
    const combined = new Map(missingAliases);
    for (const [name, { legacyAliasOf }] of definitions)
      if (legacyAliasOf) combined.set(name, legacyAliasOf);
    // When: both are compared with jsdom's compatibility table
    // Then: they map the same names to the same targets
    expect([...combined].toSorted()).toEqual([...aliases].toSorted());
  });
});
