// Legacy property aliases jsdom 31.0.1 maps (lib/jsdom/living/css/properties/compatibility.js) that
// cssstyle 6.2.0's `legacyAliasOf` lacks, copied as data so declarations do not load jsdom.
// test/css-aliases.test.ts fails if the two tables together stop equalling jsdom's.
export const missingAliases: ReadonlyMap<string, string> = new Map([
  ["word-wrap", "overflow-wrap"],
  ["-webkit-user-select", "user-select"],
]);
