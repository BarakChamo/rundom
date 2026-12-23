// Compares selectors outside the direct grammar with jsdom: shadow hosts, logical lists, scopes, imports and nesting.
import { createRequire } from "node:module";
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";

const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

type Page = { markup: string; shadow?: string; css?: string };
type View = { colors: Record<string, string>; matches: (selector: string) => string[] | string };

/** Loads one page and reads the color of every element with an id, in both trees. */
function view(Constructor: typeof JSDOM, page: Page): View {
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
        return Array.from(document.querySelectorAll(selector), (element) => element?.id ?? "");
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

  it("inherits from the assigned slot, also after reassignment", () => {
    // Given: a slotted element and two slots of different colors
    for (const Constructor of [JSDOM, ReferenceJSDOM]) {
      const { window } = new Constructor('<!doctype html><div id="host"><b><i></i></b></div>');
      const { document } = window;
      const root = document.getElementById("host")?.attachShadow({ mode: "open" });
      if (!root) throw new Error("Expected a shadow host");
      root.innerHTML =
        '<slot name="other" style="color: green"></slot><slot style="color: red"></slot>';
      const leaf = document.querySelector("i");
      if (!leaf) throw new Error("Expected slotted content");
      expect(window.getComputedStyle(leaf).color).toBe(red);
      // When: the first slot starts taking the element
      root.querySelector("slot")?.removeAttribute("name");
      // Then: its color is inherited instead
      expect(window.getComputedStyle(leaf).color).toBe(green);
    }
  });

  it("resolves nested scopes against the scope around them", () => {
    const markup =
      '<div class="a" id="a"><div id="own"><style>CSS</style><div class="b" id="b"><i id="i"></i></div></div></div>';
    for (const [css, inside] of [
      ["@scope (.a) { @scope { @scope (> .b) { :scope { color: green } } } }", true],
      ["@scope (.a) { @scope (.b) { :scope { color: green } } }", true],
      ["@scope (.b) { @scope (.b) { :scope { color: green } } }", false],
      [".a { @scope (> div) { .b { color: green } } }", true],
      ["@scope (> .b) { :scope { color: green } }", false],
      ["@scope (.b) { @scope { :scope { color: green } } }", false],
    ] as const)
      // Given: scopes nested in a scope or style rule
      // When: colors are read
      // Then: relative and implicit starts select the same roots as in jsdom
      expectColors({ markup: markup.replace("CSS", css) }, { b: inside ? green : black });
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

describe("at-rules inside @scope", () => {
  it("accepts every stylesheet rule but imports and namespaces, unless a style rule is around", () => {
    // Given: at-rules parsed into, and inserted into, scopes with and without a style rule around
    const run = (Constructor: typeof JSDOM) => {
      const { window } = new Constructor("<!doctype html><style></style>");
      const style = window.document.querySelector("style");
      const outcomes: string[] = [];
      for (const [before, after] of [
        ["@scope (p) {", "}"],
        ["p { @scope (&) {", "}}"],
      ])
        for (const rule of [
          "@position-try --f { left: 0px; display: grid }",
          "@keyframes k { to { opacity: 0.5; animation-name: x } }",
          "@page { size: 100px 200px; margin-left: 7px; display: grid }",
          "@font-face { font-family: x }",
          "@layer a, b;",
          "@starting-style { p { color: red } }",
        ]) {
          if (!(style instanceof window.HTMLStyleElement))
            throw new Error("Expected a style element");
          // When: the rule is parsed inside the scope
          style.textContent = `${before}${rule}${after}`;
          let scope = style.sheet?.cssRules[0];
          if (scope instanceof window.CSSStyleRule) scope = scope.cssRules[0];
          if (!(scope instanceof window.CSSScopeRule)) throw new Error("Expected a scope");
          outcomes.push(
            Array.from(scope.cssRules, (entry) => entry?.cssText.replace(/\s+/g, " ")).join(),
          );
          // When: it is inserted
          try {
            scope.insertRule(rule);
            outcomes.push("inserted");
          } catch (error) {
            outcomes.push(error instanceof window.DOMException ? error.name : "unexpected");
          }
        }
      return outcomes;
    };
    // Then: the resulting rules and errors equal jsdom's
    expect(run(JSDOM)).toEqual(run(ReferenceJSDOM));
  });
});

describe("cascade of paired and generated values", () => {
  /** Reads `names` of `#c` in both engines and expects them to agree. */
  function read(html: string, names: readonly string[], pseudo?: string): string[] {
    const [actual, reference] = [JSDOM, ReferenceJSDOM].map((Constructor) => {
      const { window } = new Constructor(`<!doctype html>${html}`);
      const target = window.document.getElementById("c");
      if (!target) throw new Error("Expected the target");
      const style = window.getComputedStyle(target, pseudo);
      return names.map((name) => style.getPropertyValue(name));
    });
    expect(actual, html).toEqual(reference);
    return actual ?? [];
  }

  it("inherits flow-relative longhands from the parent's physical longhand", () => {
    // Given: a parent with physical margins and an rtl child
    const parent = "margin-left: 5px; margin-right: 9px";
    const child = "direction: rtl; margin-inline-start: inherit";
    // When: the child's margins are read, then the start margin is the parent's right one
    expect(
      read(`<div style="${parent}"><p id=c style="${child}"></p></div>`, [
        "margin-right",
        "margin-inline-start",
      ]),
    ).toEqual(["9px", "9px"]);
    expect(
      read(
        '<div style="width: 5px; height: 9px"><p id=c style="writing-mode: vertical-rl; inline-size: inherit"></p></div>',
        ["height"],
      ),
    ).toEqual(["9px"]);
  });

  it("rolls a flow-relative longhand and its physical pair back together", () => {
    const names = ["margin-left", "margin-inline-start"];
    for (const [css, value] of [
      [
        ".x { margin-left: 5px } @layer a, b; @layer a { .x { margin-inline-start: 7px } } @layer b { .x { margin-left: 9px; margin-inline-start: revert-layer } }",
        "5px",
      ],
      [
        "@layer a { .x { margin-left: 7px } } @layer b { .x { margin-left: 9px; margin-inline-start: revert-layer } }",
        "7px",
      ],
      [".x { margin-left: 5px } .x { margin-left: 9px; margin-inline-start: revert-rule }", "5px"],
      // The rolled back rule outranks a later one, which therefore has to be kept.
      ["p.x { margin-left: 9px; margin-inline-start: revert-rule } .x { margin-left: 5px }", "5px"],
      ["blockquote { margin: 0; margin-inline-start: revert }", "40px"],
    ] as const) {
      // Given: a rollback on one side of the pair
      const tag = css.startsWith("blockquote") ? "blockquote" : "p";
      // When: both sides are read, then neither keeps the rolled back declaration
      expect(read(`<style>${css}</style><${tag} id=c class=x></${tag}>`, names)).toEqual([
        value,
        value,
      ]);
    }
  });

  it("computes normal generated content to none and hides markers of other displays", () => {
    // Given: generated content that is, or substitutes to, `normal`
    for (const content of ["normal", "initial", "var(--n)"])
      expect(
        read(
          `<style>#c { --n: normal } #c::before { content: ${content} }</style><p id=c></p>`,
          ["content"],
          "::before",
        ),
      ).toEqual(["none"]);
    // When: a marker declares content, then only a list item shows it
    for (const [display, content] of [
      ["block", "none"],
      ["inline list-item", '"m"'],
    ])
      expect(
        read(
          `<style>#c { display: ${display} } #c::marker { content: "m" }</style><p id=c></p>`,
          ["content"],
          "::marker",
        ),
      ).toEqual([content]);
  });
});

describe("state pseudo-classes", () => {
  it("matches media, control and slot states", () => {
    // Given: media, controls and slots in several states
    const [actual, reference] = [JSDOM, ReferenceJSDOM].map((Constructor) => {
      const { window } = new Constructor(
        "<!doctype html><div id=host><b></b></div><input id=c type=checkbox><input id=r type=radio checked><input id=t><input id=button type=button><textarea id=ta></textarea><select id=multiple multiple><option id=o></select><audio id=a></audio><video id=v></video><p id=rtl dir=auto><svg dir=ltr><text>\u05d0</text></svg>abc</p>",
      );
      const { document } = window;
      const root = document.getElementById("host")?.attachShadow({ mode: "open" });
      if (!root) throw new Error("Expected a shadow host");
      root.innerHTML =
        "<slot id=filled></slot><slot id=empty name=x></slot><slot id=fallback name=y>text</slot>";
      const media = document.querySelector("video");
      if (media instanceof window.HTMLMediaElement) media.muted = true;
      const elements = [...document.querySelectorAll("[id]"), ...root.querySelectorAll("[id]")];
      // When: each state is matched
      return [
        ":unchecked",
        ":blank",
        ":muted",
        ":paused",
        ":playing",
        ":has-slotted",
        ":dir(rtl)",
        ":user-valid",
        ":user-invalid",
      ].map((state) =>
        elements.flatMap((element) => (element?.matches(state) ? [element.id] : [])),
      );
    });
    // Then: the same elements match as in jsdom
    expect(actual).toEqual(reference);
    expect(actual?.[2]).toEqual(["v"]);
    expect(actual?.[6]).toEqual(["rtl"]);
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
      (element) => element && window.getComputedStyle(element).color,
    );
    // Then: every one is the earlier layer's
    expect(new Set(colors)).toEqual(new Set([green]));
  });
});
