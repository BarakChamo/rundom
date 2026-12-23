// Compares selectors outside the direct grammar with jsdom: shadow hosts, logical lists, scopes, imports and nesting.
import { JSDOM as ReferenceJSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { JSDOM } from "../src/jsdom.js";

type Page = { markup: string; shadow?: string; css?: string };
type View = { colors: Record<string, string>; matches: (selector: string) => string[] | string };

/** Loads one page and reads the color of every element with an id, in both trees. */
function view(Constructor: typeof JSDOM | typeof ReferenceJSDOM, page: Page): View {
  const { window } = new Constructor(
    `<!doctype html><style>${page.css ?? ""}</style><main>${page.markup}</main>`,
  );
  const { document } = window;
  const host = document.getElementById("host");
  const root = page.shadow === undefined ? undefined : host?.attachShadow({ mode: "open" });
  if (root) root.innerHTML = page.shadow ?? "";
  const colors: Record<string, string> = {};
  for (const tree of [document, root])
    for (const element of tree?.querySelectorAll("[id]") ?? [])
      colors[element.id] = window.getComputedStyle(element).color;
  return {
    colors,
    matches(selector) {
      try {
        return Array.from(document.querySelectorAll(selector), (element) => element.id);
      } catch (error) {
        return error instanceof Error || error instanceof window.DOMException
          ? error.name
          : "unknown";
      }
    },
  };
}

function expectColors(page: Page, expected: Record<string, string>): void {
  const actual = view(JSDOM, page).colors;
  expect(actual).toEqual(view(ReferenceJSDOM, page).colors);
  expect(actual).toMatchObject(expected);
}

const red = "rgb(255, 0, 0)";
const green = "rgb(0, 128, 0)";
const black = "rgb(0, 0, 0)";

describe("selectors outside the direct grammar", () => {
  it("matches the featureless host only through :host at any logical depth", () => {
    for (const [selector, matches] of [
      [":host", true],
      [":is(:host)", true],
      [":where(:host(.a), p)", true],
      [":host(:not(.b))", true],
      [":is(.a, :host(.b))", false],
      [".a", false],
      ["*", false],
      [":not(p)", false],
    ] as const)
      // Given: a shadow tree whose only rule names its host
      // When: the host's color is read
      // Then: only selectors that allow the featureless host reach it
      expectColors(
        {
          markup: '<div id="host" class="a"></div>',
          shadow: `<style>${selector} { color: green }</style>`,
        },
        { host: matches ? green : black },
      );
  });

  it("climbs from shadow content to its host and looks inside it with :has()", () => {
    // Given: descendant and relational rules anchored at the host
    // When: colors are read
    // Then: they equal jsdom's
    expectColors(
      {
        markup: '<div id="host" class="a"><b id="light"></b></div>',
        shadow:
          '<style>:host(.a) > p { color: green } .a > p { color: red } :host:has(p) { background: red; color: red }</style><p id="inner"></p><slot></slot>',
      },
      { inner: green, host: red },
    );
  });

  it("matches slotted elements by logical compounds and exposes parts to the outer tree", () => {
    // Given: a slotted element and two parts
    // When: ::slotted() and ::part() rules apply
    // Then: compounds, part lists and trailing pseudo-classes match as in jsdom
    expectColors(
      {
        css: "#host::part(a b) { color: green } #host::part(c):nth-child(1) { color: red }",
        markup: '<div id="host"><b id="light" class="x"></b></div>',
        shadow:
          '<style>::slotted(:is(.x, .y)) { color: green }</style><p id="both" part="b a"></p><p id="one" part="a"></p><slot></slot>',
      },
      { light: green, both: green, one: black },
    );
  });

  it("agrees with jsdom on query results and errors", () => {
    // Given: languages, siblings, attributes and nested lists
    const page = {
      markup:
        '<section id="s" lang="en-GB"><p id="p1" class="x" DATA-v="One"></p><p id="p2"></p><i id="i1" lang="fr" class="x"></i></section><div id="d" lang=""><b id="b"></b></div>',
    };
    const actual = view(JSDOM, page);
    const reference = view(ReferenceJSDOM, page);
    for (const selector of [
      ":lang(en)",
      ':lang("*-GB", fr)',
      ':lang("")',
      "section:has(> .x + p)",
      "p:has(~ i)",
      ":has(:scope)",
      ":nth-child(2 of .x)",
      ":nth-last-child(odd of p, i)",
      '[data-v="one" i]',
      '[data-v="one" s]',
      "[*|lang]",
      ":not(:is(p, i), main *)",
      ":is(:nope, .x)",
      ":is()",
      "& p",
      "p::before",
      ":not(:nope)",
      "> p",
      "p:has()",
      ":has(:has(p))",
      "p /* note */ ~ i",
      "\\70",
    ])
      // When: the document is queried
      // Then: ids, or the thrown error, equal jsdom's
      expect(actual.matches(selector), selector).toEqual(reference.matches(selector));
  });

  it("drops a forgiven branch whose :not() is invalid", () => {
    // Given: a forgiving list holding :not() with an unknown pseudo-class
    // (jsdom keeps such a branch and matches everything with it)
    const { matches } = view(JSDOM, { markup: '<p id="p"></p><a id="a"></a>' });
    // When: elements are matched
    // Then: only the valid branch counts
    expect(matches(":where(:not(:nope), a)")).toEqual(["a"]);
  });

  it("folds id and class case in quirks mode for direct and general selectors", () => {
    // Given: a document without a doctype
    for (const Constructor of [JSDOM, ReferenceJSDOM]) {
      const { document } = new Constructor('<p id="One" class="Two x"></p>').window;
      const element = document.querySelector("p");
      // When: selectors differ from the attributes in ASCII case
      // Then: ids and classes match and attribute values do not
      for (const selector of ["#ONE", ".two", "p.TWO.X", ".two:first-child", ".two:lang(en), #oNe"])
        expect(element?.matches(selector), selector).toBe(true);
      expect(element?.matches('[id="ONE"]')).toBe(false);
    }
  });

  it("bounds scoped and nested rules by their roots, limits and proximity", () => {
    // Given: nested scopes, a limit, relative and implicit-root selectors
    const css =
      ".outer { & > p { color: red } @scope (.in) to (.stop) { p { color: green } :scope { color: green } > i { color: red } } } " +
      "@scope (.near) { b { color: green } } @scope (.far) { b { color: red } }";
    expectColors(
      {
        css,
        markup:
          '<div class="outer far"><p id="direct"></p><div class="in near" id="root"><p id="in"></p><i id="child"></i><b id="b"></b><div class="stop" id="stop"><p id="out"></p></div></div></div>',
      },
      // Then: the nearest scope wins and nothing below the limit matches
      { direct: red, in: green, child: red, b: green, root: green },
    );
  });

  it("applies the scoping root of an owner element to an @scope without a prelude", () => {
    // Given: a style element inside the element it scopes
    expectColors(
      {
        markup:
          '<div id="own"><style>@scope { :scope { color: red } p { color: green } }</style><p id="in"></p></div><p id="out"></p>',
      },
      { own: red, in: green, out: black },
    );
  });
});

describe("computed frames under grouped rules", () => {
  it("rereads layered, nested and scoped styles after CSSOM edits", () => {
    // Given: siblings that share computed frames under layers, @supports and nesting
    const { window } = new JSDOM(
      "<!doctype html><style>@layer a, b; @layer b { .x { color: red; & i { color: red } } } @layer a { .x { color: green } } @supports (color: red) { @scope (main) { .y { color: green } } }</style><main><p class=x><i></i></p><p class=x><i></i></p><p class=y></p></main>",
    );
    const { document } = window;
    const read = () =>
      Array.from(
        document.querySelectorAll("main *"),
        (element) => element && window.getComputedStyle(element).color,
      );
    expect(read()).toEqual([red, red, red, red, green]);
    const [layer] = Array.from(document.styleSheets[0]?.cssRules ?? []).slice(1);
    // When: the winning layered rule is deleted through the CSSOM
    if (!(layer instanceof window.CSSGroupingRule)) throw new Error("Expected a layer block");
    layer.deleteRule(0);
    // Then: the lower layer shows through on every sibling
    expect(read()).toEqual([green, green, green, green, green]);
  });

  it("rolls back through layers for every sibling of a large list", () => {
    // Given: many like siblings whose winning declaration reverts its layer
    const items = "<li class=x></li>".repeat(300);
    const { window } = new JSDOM(
      `<!doctype html><style>@layer { .x { color: green } } @layer { .x { color: red; color: revert-layer } }</style><ul>${items}</ul>`,
    );
    // When: each color is read
    const colors = Array.from(
      window.document.querySelectorAll("li"),
      (element) => window.getComputedStyle(element).color,
    );
    // Then: every one is the earlier layer's
    expect(new Set(colors)).toEqual(new Set([green]));
  });
});
