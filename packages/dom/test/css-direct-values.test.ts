// Checks that declaration values served without the reference engine equal the pinned grammar's serialization and expansion.
import { describe, expect, it } from "vitest";
import {
  expandedDeclaration,
  referenceExpandedDeclaration,
  referenceShorthand,
  referenceSpecifiedDeclaration,
  specifiedDeclaration,
} from "../src/css-reference.js";
import { createRequire } from "node:module";
import {
  cssWideKeywords,
  directExpansion,
  directShorthand,
  directSpecifiedValue,
  directlyInvalid,
  genericFamilies,
} from "../src/css-direct-values.js";

const require = createRequire(import.meta.url);
const referenceProperties: Record<
  string,
  { value: string }
> = require("rundom-css-reference/lib/generated/css-property-definitions.js");
const referenceValues: Record<
  string,
  string
> = require("rundom-css-reference/lib/generated/css-value-definitions.js");
/** The alternatives of a reference grammar made only of `|`-separated keywords. */
const keywordsOf = (grammar: string) => grammar.split("|").map((word) => word.trim());
// The reference's own CSS-wide keywords: the complete value grammar of `all`.
const referenceWideKeywords = keywordsOf(referenceProperties.all!.value);
/** Every CSS-wide keyword in each position a direct path reads: alone, in a list, quoted, cased. */
function keywordPlacements(make: (keyword: string) => readonly string[]): string[] {
  return referenceWideKeywords.flatMap((keyword) => [
    ...make(keyword),
    ...make(keyword.toUpperCase()),
    ...make(keyword[0]!.toUpperCase() + keyword.slice(1)),
  ]);
}

const numbers = [
  "0",
  "1",
  "+1",
  "-1",
  "-0",
  "0.875",
  "1.10",
  "00.50",
  ".5",
  "-.5",
  "1e2",
  "1E2",
  "1e-3",
  "0.1234567",
  "0.0000001",
  "12345678",
  "0.01071",
  "-0.00833",
  "1.428571",
  "999999999",
];
const units = ["", "px", "PX", "em", "rem", "REM", "%", "vh", "vw", "pt", "ms", "s", "deg"];
const dimensionProperties = [
  "font-size",
  "letter-spacing",
  "line-height",
  "width",
  "height",
  "min-width",
  "min-height",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "max-width",
];
const families = [
  '"Roboto","Helvetica","Arial",sans-serif',
  "Roboto, Helvetica",
  "'Open Sans', SANS-SERIF",
  "Segoe UI, -apple-system",
  "system-ui,BlinkMacSystemFont",
  '"Roboto" , serif',
  "a  b",
  "a\tb",
  '"a  b"',
  '"sans-serif"',
  "'Serif'",
  '"default"',
  '"inherit"',
  '"inherit foo"',
  '"serif foo"',
  '"foo serif"',
  "'it\"s'",
  '"it\'s"',
  '"1a"',
  '"Font 1"',
  '"-a"',
  '"--a"',
  '"a\\"b"',
  "1a",
  "inherit",
  "default",
  "serif foo",
  "foo serif",
  "foo inherit",
  "Roboto,",
  ",Roboto",
  '""',
  '" a"',
  '"a "',
  "monospace, monospace",
  "ui-rounded",
  "math",
  "Menlo, Consolas, 'Liberation Mono', monospace",
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol"',
  ...keywordPlacements((keyword) => [
    keyword,
    `"${keyword}"`,
    `'${keyword}'`,
    `FirstName, LastName, ${keyword}`,
    `${keyword}, serif`,
    `"${keyword}", serif`,
    `Foo ${keyword}`,
    `${keyword} Foo`,
  ]),
];
const radii = [
  "4px",
  "4px 8px",
  "1px 2px 3px",
  "1px 2px 3px 4px",
  "1px 2px 1px 2px",
  "1px 1px 1px 1px",
  "1px 2px 3px 2px",
  "50%",
  "0",
  "0 4px",
  "1px/2px",
  "0.25rem",
  "4PX",
  "-1px",
  "1px 2px 3px 4px 5px",
  " 4px ",
  "4px  8px",
  "inherit",
  "1e2px",
  "9999px",
  "4px 0 0 4px",
  ...keywordPlacements((keyword) => [keyword, `4px ${keyword}`, `${keyword} 4px`]),
];
const easings = [
  "",
  " ease",
  " linear",
  " ease-in",
  " ease-out",
  " ease-in-out",
  " EASE",
  " step-start",
  " cubic-bezier(0.4, 0, 0.2, 1)",
  " cubic-bezier(.4,0,.2,1)",
  " cubic-bezier(0.4, -2, 0.2, 3)",
  " cubic-bezier(1.4, 0, 0.2, 1)",
  " cubic-bezier(0.1234567, 0, 0.2, 1)",
];
const transitionLayers = [
  ...[
    "",
    "opacity ",
    "background-color ",
    "all ",
    "none ",
    "ease ",
    "Opacity ",
    "-webkit-x ",
  ].flatMap((property) =>
    ["", "250ms", "0.2s", ".3s", "0s", "0ms", "-1s", "1S"].flatMap((duration) =>
      easings.flatMap((easing) =>
        ["", " 0ms", " 0s", " 100ms", " -50ms"].map((delay) =>
          `${property}${duration}${duration ? easing : ""}${duration ? delay : ""}`.trim(),
        ),
      ),
    ),
  ),
  "250ms opacity",
  "opacity ease 1s",
  "opacity 1s 2s ease",
  "opacity 1s allow-discrete",
];
const transitions = [
  ...transitionLayers,
  "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,border-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
  "opacity 1s, transform 2s ease-in",
  "opacity 1s,",
  "opacity 1s, none",
  ...keywordPlacements((keyword) => [
    keyword,
    `${keyword} 1s`,
    `opacity 1s, ${keyword}`,
    `${keyword} 1s, opacity 1s`,
    `opacity ${keyword}`,
  ]),
];

describe("direct tier keyword tables", () => {
  it("uses the reference engine's CSS-wide keywords and generic family names", () => {
    // Given: the reference grammar of `all` and of the complete and incomplete generic families
    const generics = [
      ...keywordsOf(referenceValues["<generic-font-complete>"]!),
      ...keywordsOf(referenceValues["<generic-font-incomplete>"]!),
    ];
    // When: the direct tier's tables are read
    // Then: they hold exactly the reference's names
    expect([...cssWideKeywords].toSorted()).toEqual(referenceWideKeywords.toSorted());
    expect([...genericFamilies].toSorted()).toEqual(generics.toSorted());
  });

  it("serializes CSS-wide keywords in every dimension position as the reference does", () => {
    // Given: each CSS-wide keyword as a whole value of each dimension property
    for (const name of dimensionProperties)
      for (const text of keywordPlacements((keyword) => [keyword]))
        // When: the value is served directly
        // Then: it declines or equals the reference
        for (const direct of [directSpecifiedValue(name, text)])
          if (direct !== undefined)
            expect(direct, `${name}: ${text}`).toBe(referenceSpecifiedDeclaration(name, text));
  });
});

describe("directSpecifiedValue", () => {
  it("serializes every accepted dimension exactly as the pinned reference grammar does", () => {
    // Given: each tier property with numbers of every shape and common units
    let accepted = 0;
    for (const name of dimensionProperties)
      for (const value of numbers)
        for (const unit of units) {
          const text = value + unit;
          // When: the value is serialized directly
          const direct = directSpecifiedValue(name, text);
          if (direct === undefined) continue;
          accepted++;
          // Then: the reference grammar accepts it with the same serialization
          expect(direct, `${name}: ${text}`).toBe(referenceSpecifiedDeclaration(name, text));
        }
    expect(accepted).toBeGreaterThan(800);
  });

  it("serializes every accepted calc() sum exactly as the pinned reference grammar does", () => {
    // Given: sums and differences of every number shape over ordered, reversed and equal units
    let accepted = 0;
    for (const name of dimensionProperties)
      for (const value of numbers)
        for (const [left, right] of [
          ["%", "px"],
          ["px", "%"],
          ["em", "rem"],
          ["vw", "vh"],
          ["px", "px"],
        ])
          for (const text of [
            `calc(${value}${left} + 2${right})`,
            `calc(100${left} - ${value}${right})`,
          ]) {
            // When: the value is serialized directly
            const direct = directSpecifiedValue(name, text);
            if (direct === undefined) continue;
            accepted++;
            // Then: the reference grammar accepts it with the same serialization
            expect(direct, `${name}: ${text}`).toBe(referenceSpecifiedDeclaration(name, text));
          }
    expect(accepted).toBeGreaterThan(800);
  });

  it("serializes every accepted background image address as the pinned reference grammar does", () => {
    // Given: every ASCII character inside bare and quoted addresses, and shapes around them
    const characters = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));
    let accepted = 0;
    for (const text of [
      ...characters.flatMap((character) => [
        `url(a${character}b)`,
        `url(${character})`,
        `url("a${character}b")`,
        `url('a${character}b')`,
      ]),
      "url()",
      'url("")',
      "url(a), url(b)",
      'url("a") url("b")',
      "url(data:image/png;base64,AA==)",
    ]) {
      // When: the value is serialized directly
      const direct = directSpecifiedValue("background-image", text);
      if (direct === undefined) continue;
      accepted++;
      // Then: the reference grammar accepts it with the same serialization
      expect(direct, text).toBe(referenceSpecifiedDeclaration("background-image", text));
    }
    expect(accepted).toBeGreaterThan(300);
  });

  it("serializes every accepted font-family list exactly as the pinned reference grammar does", () => {
    // Given: family lists with quoted, unquoted, generic and reserved names
    let accepted = 0;
    for (const text of families) {
      // When: the list is serialized directly
      const direct = directSpecifiedValue("font-family", text);
      if (direct === undefined) continue;
      accepted++;
      // Then: the reference grammar accepts it with the same serialization
      expect(direct, text).toBe(referenceSpecifiedDeclaration("font-family", text));
    }
    expect(accepted).toBeGreaterThan(20);
  });

  it("serializes legacy -webkit-box-flex factors as the pinned reference grammar does", () => {
    // Given: factors of every numeric shape, signs and non-numbers
    let accepted = 0;
    for (const text of [
      ...numbers,
      "1px",
      "auto",
      "",
      ...keywordPlacements((keyword) => [keyword]),
    ]) {
      // When: the value is served directly
      const direct = directSpecifiedValue("-webkit-box-flex", text);
      if (direct === undefined) continue;
      accepted++;
      // Then: it equals the reference specified value
      expect(direct, text).toBe(referenceSpecifiedDeclaration("-webkit-box-flex", text));
    }
    expect(accepted).toBeGreaterThan(12);
  });

  it("knows only values the pinned reference grammar rejects to be invalid", () => {
    // Given: the vendor display values Emotion's prefixer emits
    for (const value of [
      "-ms-flexbox",
      "-ms-inline-flexbox",
      "-ms-grid",
      "-ms-inline-grid",
      "-webkit-box",
      "-webkit-flex",
      "-webkit-inline-flex",
      "flex",
    ]) {
      // When: the direct tier is asked whether the value is invalid
      // Then: it says so exactly where the reference grammar rejects it
      expect(directlyInvalid("display", value), value).toBe(
        referenceSpecifiedDeclaration("display", value) === undefined,
      );
    }
  });

  it("serializes clip rectangles and transition lists as the pinned reference grammar does", () => {
    // Given: values component libraries write for hidden labels and split transitions
    const candidates: [string, string][] = [
      ...["display", "zoom", "alignment-baseline", "background-size"].flatMap((name) =>
        ["-webkit-box", "-webkit-inline-box", "reset", "auto", "cover", "contain", "1"].map(
          (text): [string, string] => [name, text],
        ),
      ),
      ...[
        "rect(0,0,0,0)",
        "rect(0 0 0 0)",
        "rect(1px, auto, -2em, 0)",
        "rect(0 0, 0 0)",
        "rect(1%, 0, 0, 0)",
        "rect(0,0,0)",
        "auto",
      ].map((text): [string, string] => ["clip", text]),
      ...["transition", "animation"].flatMap((family) =>
        ["duration", "delay"].flatMap((name) =>
          ["1s", "-1s", "1s,200ms", "0s, -1ms", "auto", "1s,", "1"].map(
            (text): [string, string] => [`${family}-${name}`, text],
          ),
        ),
      ),
      ...["all, color", "none, color", "opacity,transform", "ease", "Color"].map(
        (text): [string, string] => ["transition-property", text],
      ),
      ...["normal", "normal,allow-discrete", "none"].map((text): [string, string] => [
        "transition-behavior",
        text,
      ]),
      ...["ease, linear", "step-start", "steps(2)"].map((text): [string, string] => [
        "animation-timing-function",
        text,
      ]),
    ];
    let accepted = 0;
    for (const [name, text] of candidates) {
      const reference = referenceSpecifiedDeclaration(name, text);
      if (directlyInvalid(name, text)) expect(reference, `${name}: ${text}`).toBeUndefined();
      // When: the value is served directly
      const direct = directSpecifiedValue(name, text);
      if (direct === undefined) continue;
      accepted++;
      // Then: it equals the reference specified value
      expect(direct, `${name}: ${text}`).toBe(reference);
    }
    expect(accepted).toBeGreaterThan(20);
  });

  it("serializes keyword-only values exactly as the pinned reference grammar does", () => {
    // Given: text-transform and text-decoration-line keywords, cased and invalid variants
    let accepted = 0;
    for (const name of ["text-transform", "text-decoration-line"])
      for (const text of [
        "none",
        "uppercase",
        "lowercase",
        "capitalize",
        "underline",
        "overline",
        "line-through",
        "UPPERCASE",
        "full-width",
        "underline overline",
        "blink",
        ...keywordPlacements((keyword) => [keyword]),
      ]) {
        // When: the value is served directly
        const direct = directSpecifiedValue(name, text);
        if (direct === undefined) continue;
        accepted++;
        // Then: it equals the reference specified value
        expect(direct, `${name}: ${text}`).toBe(referenceSpecifiedDeclaration(name, text));
      }
    expect(accepted).toBe(8);
  });

  it("answers specifiedDeclaration for the values CSS-in-JS sheets declare", () => {
    // Given: the declarations that used to load the reference engine on a first computed read
    for (const [name, value] of [
      ["font-size", "0.875rem"],
      ["letter-spacing", "0.01071em"],
      ["font-family", '"Roboto","Helvetica","Arial",sans-serif'],
    ] as const)
      // When: the specified value is requested
      // Then: the direct tier answers it, equal to the reference
      expect(directSpecifiedValue(name, value), name).toBe(
        referenceSpecifiedDeclaration(name, value),
      );
    expect(specifiedDeclaration("font-size", "0.875rem")).toBe("0.875rem");
  });
});

describe("directExpansion", () => {
  it("expands every accepted border-radius exactly as the pinned reference grammar does", () => {
    // Given: radius values of one to five components, units, signs and slashes
    let accepted = 0;
    for (const text of radii) {
      // When: the shorthand is expanded directly
      const direct = directExpansion("border-radius", text);
      if (!direct) continue;
      accepted++;
      // Then: text and longhand entries equal the reference expansion
      const reference = referenceExpandedDeclaration("border-radius", text);
      expect(direct, text).toEqual({ text: reference?.text, entries: reference?.entries });
    }
    expect(accepted).toBeGreaterThan(12);
  });

  it("expands every accepted transition exactly as the pinned reference grammar does", () => {
    // Given: transition layers combining names, durations, easings and delays, and lists of them
    let accepted = 0;
    for (const text of transitions) {
      // When: the shorthand is expanded directly
      const direct = directExpansion("transition", text);
      if (!direct) continue;
      accepted++;
      // Then: text and longhand entries equal the reference expansion
      const reference = referenceExpandedDeclaration("transition", text);
      expect(direct, text).toEqual({ text: reference?.text, entries: reference?.entries });
    }
    expect(accepted).toBeGreaterThan(500);
  });

  it("expands the shorthands CSS-in-JS sheets declare", () => {
    // Given: the shorthand declarations Material UI emits
    for (const [name, value] of [
      ["border-radius", "4px"],
      ["transition", "background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms"],
      ["transition", "background-color 250ms cubic-bezier(0.4,0,0.2,1) 0ms"],
      [
        "transition",
        "opacity 225ms cubic-bezier(0.4, 0, 0.2, 1) 0ms, transform 150ms cubic-bezier(0.4, 0, 0.2, 1) 0ms",
      ],
    ] as const) {
      // When: the shorthand is expanded
      const reference = referenceExpandedDeclaration(name, value);
      // Then: the direct tier answers it, equal to the reference
      expect(directExpansion(name, value), value).toEqual({
        text: reference?.text,
        entries: reference?.entries,
      });
    }
  });

  it("gives expandedDeclaration callers one declaration name per entry and nothing pending", () => {
    // Given: a transition the direct tier expands
    const text = "opacity 1s ease-in 0ms";
    // When: expandedDeclaration answers it
    const expanded = expandedDeclaration("transition", text);
    // Then: declarations name the same longhands, in order, as the reference declarations
    expect(expanded?.declarations.map(({ name, pending }) => [name, pending])).toEqual(
      referenceExpandedDeclaration("transition", text)?.declarations.map(({ name, pending }) => [
        name,
        pending,
      ]),
    );
  });
});

// Values of the keyword and box shorthands CSS-in-JS emits, with near misses the direct tier must decline.
const lengthsAndKeywords = [
  "0",
  "-0",
  "8px",
  "-2px",
  "1.5rem",
  "50%",
  "10vh",
  ".5em",
  "1e1px",
  "8PX",
  "auto",
  "Auto",
  "none",
  "normal",
  "calc(1px + 2px)",
  "var(--x)",
  "",
];
const shorthandValues: Record<string, readonly string[]> = {
  "text-align": [
    "left",
    "right",
    "center",
    "justify",
    "start",
    "end",
    "match-parent",
    "justify-all",
    "CENTER",
    "-webkit-center",
  ],
  "white-space": [
    "normal",
    "nowrap",
    "pre",
    "pre-wrap",
    "pre-line",
    "break-spaces",
    "NOWRAP",
    "collapse",
    "preserve nowrap",
  ],
  "vertical-align": [
    "baseline",
    "middle",
    "top",
    "bottom",
    "sub",
    "super",
    "text-top",
    "text-bottom",
    "center",
    "first",
    "middle 2px",
    ...lengthsAndKeywords,
  ],
  "text-decoration": [
    "none",
    "underline",
    "overline",
    "line-through",
    "blink",
    "underline red",
    "underline dotted",
    "UNDERLINE",
  ],
  outline: [
    "none",
    "0",
    "medium",
    "auto",
    "2px solid",
    "solid 2px",
    "2px solid rgb(1, 2, 3)",
    "rgba(1, 2, 3, 0.5) dotted thin",
    "5px auto rgb(1, 2, 3)",
    "auto currentcolor",
    "currentcolor",
    "-1px solid",
    "10% solid",
    "solid dotted",
    "2px 2px",
    "hidden",
    "red",
    "",
  ],
  "list-style": ["none", "disc", "inside", "none inside", "NONE", "square"],
  gap: [
    ...lengthsAndKeywords,
    ...lengthsAndKeywords.flatMap((first) =>
      ["8px", "0", "-1px"].map((second) => `${first} ${second}`),
    ),
    "1px 2px 3px",
  ],
  inset: [
    ...lengthsAndKeywords,
    "0 auto",
    "1px 2px",
    "1px 2px 3px",
    "1px 2px 1px",
    "1px 2px 3px 4px",
    "1px 2px 3px 2px",
    "1px 1px 1px 1px",
    "auto 0 auto 0",
    "1px 2px 3px 4px 5px",
    "1px  2px",
  ],
  flex: [
    "none",
    "auto",
    "initial",
    "0",
    "1",
    "2",
    "0.5",
    ".5",
    "1.0",
    "1e1",
    "-1",
    "-0",
    "1 1",
    "1 0",
    "0 0",
    "1 -1",
    "1 1 auto",
    "1 0 auto",
    "0 0 auto",
    "0 1 auto",
    "1 1 0%",
    "1 1 0px",
    "1 1 0",
    "1 1 100px",
    "1 100px",
    "100px",
    "50%",
    "0px",
    "auto 1",
    "1 auto",
    "1 1 content",
    "content",
    "1 1 -1px",
    "1 2 3",
    "1 1 1 1",
    "NONE",
    "1  1",
  ],
  background: [
    "none",
    "transparent",
    "rgb(0, 0, 255)",
    "rgba(0, 0, 0, 0.5)",
    "rgba(0,0,0,0.87)",
    "rgba(0, 0, 0, 0)",
    "rgb(300, 0, 0)",
    "#fff",
    "red",
    "NONE",
    "none red",
    "url(a.png)",
    "rgb(0 0 0)",
  ],
  overflow: [
    "hidden",
    "visible",
    "auto",
    "scroll",
    "clip",
    "hidden auto",
    "auto auto",
    "overlay",
    "HIDDEN",
    "hidden auto scroll",
  ],
  "place-items": [
    "center",
    "start",
    "stretch",
    "center start",
    "baseline",
    "flex-start",
    "normal",
    "left",
    "center left",
    "legacy",
    "CENTER",
    "center center center",
  ],
  "background-repeat": [
    "repeat",
    "no-repeat",
    "repeat-x",
    "repeat-y",
    "space",
    "round",
    "repeat no-repeat",
    "repeat, repeat",
    "REPEAT",
  ],
  "background-position": [
    "0% 0%",
    "50% 50%",
    "100% 0%",
    "10px 20px",
    "-1px 0%",
    "0 0",
    "1px",
    "center",
    "left top",
    "0% 0%, 0% 0%",
    "1px 2px 3px",
    "1E1px 0%",
  ],
  "box-shadow": [
    "none",
    "0px 3px 1px -2px rgba(0,0,0,0.2),0px 2px 2px 0px rgba(0,0,0,0.14),0px 1px 5px 0px rgba(0,0,0,0.12)",
    "0 1px 2px rgba(0, 0, 0, 0.2)",
    "0 0 0 1px rgb(204, 204, 204)",
    "inset 0 0 0 1px rgb(0, 0, 0)",
    "0 0 1px rgba(0, 0, 0, 0)",
    "1px 1px rgb(0, 0, 0)",
    "0 0 -1px rgb(0, 0, 0)",
    "0 0 0 0 rgb(0, 0, 0)",
    "0 0 0 -0px rgb(0, 0, 0)",
    "0 50% 1px rgb(0, 0, 0)",
    "1em 2rem 3px rgb(0, 0, 0)",
    "0 1px 2px #ccc",
    "0 1px 2px red",
    "rgb(0, 0, 0) 0 1px 2px",
    "rgba(0, 0, 0, 0.2) 0px 3px 1px -2px, rgba(0, 0, 0, 0.14) 0px 2px 2px",
    "rgb(204, 204, 204) 0px 0px 0px 1px inset",
    "inset rgb(0, 0, 0) 0 1px",
    "0 1px rgb(0, 0, 0) inset",
    "inset 0 1px rgb(0, 0, 0) inset",
    "rgb(0, 0, 0) 0 1px rgb(0, 0, 0)",
    "0 1px 2px",
    "0 1px 2px 3px 4px rgb(0, 0, 0)",
    "0 1px 2px rgb(0, 0, 0) inset",
    "0 1px 2px rgba(0, 0, 0, 0.2), none",
    "NONE",
  ],
  transition: [
    "none",
    "none 1s",
    "opacity 1s, none",
    "all 0.2s ease",
    "all 300ms",
    "all",
    "all 1s, opacity 2s",
    "opacity 1s, all 2s",
    "all 0s 0s",
  ],
};

describe("directExpansion of keyword and box shorthands", () => {
  it("expands every accepted value exactly as the pinned reference grammar does", () => {
    // Given: each shorthand with its accepted shapes, CSS-wide keywords and near misses
    let accepted = 0;
    for (const [name, values] of Object.entries(shorthandValues))
      for (const text of [...values, ...keywordPlacements((keyword) => [keyword])]) {
        // When: the shorthand is expanded directly
        const direct = directExpansion(name, text);
        if (!direct) continue;
        accepted++;
        // Then: text and longhand entries equal the reference expansion
        const reference = referenceExpandedDeclaration(name, text);
        expect(direct, `${name}: ${text}`).toEqual({
          text: reference?.text,
          entries: reference?.entries,
          ...(reference?.background && { background: reference.background }),
        });
      }
    expect(accepted).toBeGreaterThan(90);
  });

  it("serializes content strings and keywords as the pinned reference grammar does", () => {
    // Given: content values Emotion and MUI emit, with escapes and quotes the tier declines
    let accepted = 0;
    for (const text of [
      '""',
      "''",
      '"a"',
      "'a b'",
      "none",
      "normal",
      "NONE",
      "'it\\'s'",
      `"it's"`,
      `'say "hi"'`,
      '"\\201C"',
      "attr(title)",
      '"a" "b"',
      "counter(x)",
      ...keywordPlacements((keyword) => [keyword]),
    ]) {
      // When: the value is served directly
      const direct = directSpecifiedValue("content", text);
      if (direct === undefined) continue;
      accepted++;
      // Then: it equals the reference specified value
      expect(direct, text).toBe(referenceSpecifiedDeclaration("content", text));
    }
    expect(accepted).toBe(6);
  });
});

describe("directShorthand", () => {
  it("serializes shorthands from longhands exactly as the pinned reference grammar does", () => {
    // Given: longhand sets produced by expanding every corpus value, plus computed-style texts
    const sets: [string, Map<string, string>][] = [];
    for (const [name, values] of [
      ["border-radius", radii],
      ["transition", transitions],
    ] as const)
      for (const value of values) {
        const expanded = referenceExpandedDeclaration(name, value);
        if (expanded) sets.push([name, new Map(expanded.entries)]);
      }
    for (const [name, values] of Object.entries(shorthandValues))
      for (const value of values) {
        const expanded = referenceExpandedDeclaration(name, value);
        if (expanded) sets.push([name, new Map(expanded.entries)]);
      }
    // Longhand sets no single shorthand value produces.
    for (const [name, entries] of [
      [
        "flex",
        [
          ["flex-grow", "1"],
          ["flex-shrink", "1"],
          ["flex-basis", "0px"],
        ],
      ],
      [
        "gap",
        [
          ["row-gap", "8px"],
          ["column-gap", "normal"],
        ],
      ],
      [
        "text-align",
        [
          ["text-align-all", "center"],
          ["text-align-last", "right"],
        ],
      ],
      [
        "white-space",
        [
          ["white-space-collapse", "collapse"],
          ["text-wrap-mode", "wrap"],
          ["white-space-trim", "discard-before"],
        ],
      ],
      [
        "vertical-align",
        [
          ["baseline-source", "first"],
          ["alignment-baseline", "baseline"],
          ["baseline-shift", "0px"],
        ],
      ],
      [
        "list-style",
        [
          ["list-style-position", "inside"],
          ["list-style-image", "none"],
          ["list-style-type", "none"],
        ],
      ],
      [
        "text-decoration",
        [
          ["text-decoration-line", "underline"],
          ["text-decoration-thickness", "2px"],
          ["text-decoration-style", "solid"],
          ["text-decoration-color", "currentcolor"],
        ],
      ],
      [
        "background-repeat",
        [
          ["background-repeat-x", "space"],
          ["background-repeat-y", "round"],
        ],
      ],
    ] as const)
      sets.push([name, new Map(entries)]);
    sets.push([
      "transition",
      new Map([
        ["transition-duration", "0.25s, 0.25s"],
        ["transition-timing-function", "cubic-bezier(0.4, 0, 0.2, 1), ease"],
        ["transition-delay", "0s, 0s"],
        ["transition-behavior", "normal, normal"],
        ["transition-property", "background-color, opacity"],
      ]),
    ]);
    sets.push([
      "transition",
      new Map([
        ["transition-duration", "0.25s, 0.25s"],
        ["transition-timing-function", "ease"],
        ["transition-delay", "0s, 0s"],
        ["transition-behavior", "normal, normal"],
        ["transition-property", "background-color, opacity"],
      ]),
    ]);
    let accepted = 0;
    for (const [name, texts] of sets) {
      // When: the shorthand is serialized directly
      const direct = directShorthand(name, (child) => texts.get(child) ?? "");
      if (direct === undefined) continue;
      accepted++;
      // Then: it equals the reference serialization, specified and computed
      const label = [...texts.values()].join(" | ");
      expect(direct, label).toBe(referenceShorthand(name, texts));
      expect(direct, label).toBe(referenceShorthand(name, texts, true));
    }
    expect(accepted).toBeGreaterThan(400);
  });
});
