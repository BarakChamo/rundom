// Checks that media queries served without the reference engine equal the pinned grammar's serialization and matches.
import { describe, expect, it } from "vitest";
import {
  directMediaQuery,
  parseMediaQuery,
  referenceMediaQuery,
  type MediaEnvironment,
  type MediaQueryListSyntax,
} from "../src/media-query.js";

const features = ["width", "height", "min-width", "max-width", "min-height", "max-height"];
const values = [
  "0",
  "1",
  "1.5",
  "1.50",
  "599.95",
  "767",
  "768",
  "768.0",
  "769",
  "1023.98",
  "1024",
  "1025",
  "999999",
];
const spacing = [
  (f: string, v: string) => `(${f}:${v}px)`,
  (f: string, v: string) => `( ${f} :  ${v}px )`,
];
const prefixes = ["", "screen and ", "only screen and ", "all and ", "  screen   and  "];

const admitted = [
  ...features.flatMap((feature) =>
    values.flatMap((value) => spacing.map((write) => write(feature, value))),
  ),
  ...prefixes.flatMap((prefix) => [
    `${prefix}(min-width:600px)`,
    `${prefix}(min-width:600px) and (max-width:1199.95px)`,
    `${prefix}(min-height: 100px) and (max-width: 2000px) and (width: 1024px) `,
  ]),
];

const discrete = [
  "hover: hover",
  "hover: none",
  "any-hover: none",
  "any-hover: hover",
  "pointer: fine",
  "pointer: coarse",
  "pointer: none",
  "any-pointer: coarse",
  "prefers-reduced-motion: reduce",
  "prefers-reduced-motion: no-preference",
  "forced-colors: active",
  "forced-colors: none",
];
admitted.push(
  ...discrete.flatMap((feature) => [`(${feature})`, `( ${feature.replace(": ", ":")} )`]),
  // Boolean context and conjunctions, as toast libraries such as sonner write them.
  ...[
    "hover",
    "any-hover",
    "pointer",
    "any-pointer",
    "prefers-reduced-motion",
    "forced-colors",
  ].map((name) => `(${name})`),
  "( hover )",
  "(hover:none) and (pointer:coarse)",
  "(hover: none) and (pointer: fine)",
  "(hover: hover)  and  (pointer: fine) and (prefers-reduced-motion)",
  "(prefers-reduced-motion: reduce) and (hover)",
);

admitted.push(
  ...["screen", "print", "all", "only screen", "", "screen, print", "print,(min-width: 40em)"],
  ...["<", "<=", ">", ">="].map((operator) => `(width ${operator} 1024px)`),
  "(height>=48rem)",
  "(min-width: 64em) and (hover)",
  "print and (min-width:1px)",
  "only all and (min-width:1px)",
  "screen and (hover: none)",
  "(hover: none) and (min-width: 1px)",
  "(min-width:1em)",
);

const viewports = [
  { width: 1024, height: 768 },
  { width: 600, height: 100 },
  { width: 0, height: 0 },
];

function observed(query: MediaQueryListSyntax | undefined) {
  if (!query) return;
  const { matches, ...syntax } = query;
  const answers = viewports.map((viewport) => {
    const environment: MediaEnvironment = {
      ...viewport,
      resolution: 1,
      closed: false,
      pageScheme: () => "light",
    };
    return matches(environment);
  });
  return { ...syntax, queries: [...syntax.queries], answers };
}

const deferred = [
  "(hover: banana)",
  "(HOVER: none)",
  "(hover: none) and (pointer: banana)",
  "(hover: none) and (orientation: landscape)",
  "(hover: none) or (pointer: fine)",
  "(hover:)",
  "(prefers-color-scheme)",
  "(MIN-WIDTH:1PX)",
  "(min-width:.5px)",
  "(min-width:-1px)",
  "(min-width:1e3px)",
  "(min-width:1px)/**/",
  "(min-width:1px) or (max-width:2px)",
  "not screen and (min-width:1px)",
  "(prefers-color-scheme: dark)",
  "(orientation: landscape)",
  "(400px <= width <= 700px)",
];

describe("parseMediaQuery", () => {
  it("serializes and matches directly read queries exactly as the pinned grammar does", () => {
    // Given: every admitted shape of the queries responsive styles use
    for (const query of admitted) {
      // When: the query is read directly and through the reference grammar
      const direct = directMediaQuery(query);
      // Then: the direct path admitted it and produced the reference result
      expect(direct, query).toBeDefined();
      expect(observed(direct), query).toEqual(observed(referenceMediaQuery(query)));
    }
  });

  it("leaves every other query to the reference grammar", () => {
    // Given: queries outside the direct shape (case, units, types, operators, other features)
    for (const query of deferred) {
      // When: the query is read
      // Then: the direct path declines and the reference grammar answers
      expect(directMediaQuery(query), query).toBeUndefined();
      expect(observed(parseMediaQuery(query)), query).toEqual(observed(referenceMediaQuery(query)));
    }
  });
});
