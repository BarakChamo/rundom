// Checks that the copied user-agent table still equals what jsdom 31.0.1's installed default stylesheet generates.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { userAgentTable } from "../src/css-user-agent-rules.js";

const require = createRequire(import.meta.url);
const {
  userAgentTable: generate,
}: { userAgentTable: () => unknown } = require("../scripts/generate-user-agent-rules.mjs");

describe("user-agent rule table", () => {
  it("should equal the table generated from jsdom's installed default stylesheet", () => {
    // Given: the checked-in table and jsdom's installed sheet
    // When: the table is generated again from the sheet
    // Then: both are equal, so a changed sheet means regenerating the table
    expect(userAgentTable()).toEqual(generate());
  }, 120_000);
});
