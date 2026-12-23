// Pins that every longhand of an element jsdom 31.3.0's default stylesheet styles computes as in jsdom, under author styles too.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");
type Window = JSDOM["window"];
type Element = InstanceType<Window["Element"]>;
type Options = ConstructorParameters<typeof JSDOM>[1];

// One element per distinct type subject of the sheet, created directly because the parser would move or swallow some.
const tags = [
  ..."area base basefont datalist link meta noembed noframes param rp script style template title".split(
    " ",
  ),
  ...[
    "address blockquote center dialog div figure figcaption footer form header hr legend listing main p plaintext pre search xmp slot",
    "cite dfn em i var b strong code kbd samp tt big small sub sup ruby rt mark ins u del s strike q br nobr wbr bdi bdo",
    "article aside h1 h2 h3 h4 h5 h6 hgroup nav section dir dd dl dt menu ol ul li",
    "button select option optgroup textarea fieldset iframe video img marquee meter progress details summary noscript a abbr acronym",
  ]
    .join(" ")
    .split(" "),
];
// Attribute, state and combinator subjects, each marked with data-k.
const markup = [
  "<div hidden data-k=hidden></div>",
  "<div hidden=until-found data-k=until-found></div>",
  "<embed hidden data-k=embed-hidden>",
  "<dialog open data-k=dialog-open></dialog>",
  "<div popover data-k=popover></div>",
  "<a href=x data-k=link>l</a>",
  "<area href=x data-k=area-link>",
  "<abbr title=t data-k=abbr-title>a</abbr>",
  "<nobr><wbr data-k=nobr-wbr></nobr>",
  "<div dir=ltr data-k=dir-ltr></div>",
  "<div dir=rtl data-k=dir-rtl></div>",
  "<div dir=auto data-k=dir-auto>x</div>",
  "<bdo dir=rtl data-k=bdo-dir>x</bdo>",
  "<pre dir=auto data-k=pre-auto>x</pre>",
  "<textarea dir=auto data-k=textarea-auto></textarea>",
  "<div headingoffset=1><h2 data-k=h2-offset>h</h2></div>",
  "<section><h1 data-k=section-h1>h</h1></section>",
  "<h1><small data-k=h1-small>s</small></h1>",
  "<ul><li data-k=ul-li>a<ul data-k=ul-ul><li>b<ol data-k=ul-ul-ol><li>c<ul data-k=ul-ul-ol-ul></ul></li></ol></li></ul></li></ul>",
  "<dl><dd><dl data-k=dl-dl></dl></dd></dl>",
  "<table data-k=table><caption data-k=caption>c</caption><colgroup data-k=colgroup><col data-k=col></colgroup><colgroup hidden data-k=colgroup-hidden></colgroup><thead data-k=thead><tr><th data-k=th>h</th></tr></thead><tbody data-k=tbody><tr data-k=tr><td data-k=td>d</td></tr><tr hidden data-k=tr-hidden><td>d</td></tr></tbody><tfoot data-k=tfoot><tr><td>f</td></tr></tfoot></table>",
  "<table rules=all frame=box data-k=table-rules><tbody><tr><td data-k=rules-td>d</td></tr></tbody></table>",
  "<legend align=left data-k=legend-left>l</legend><legend align=center data-k=legend-center>l</legend><legend align=right data-k=legend-right>l</legend>",
  "<img sizes=auto data-k=img-auto><img sizes='auto, 10px' data-k=img-auto-list>",
  "<details data-k=details-closed><summary data-k=summary-first>s</summary><summary data-k=summary-second>t</summary></details>",
  "<details open><summary data-k=summary-open>s</summary></details>",
  ..."text hidden file image range checkbox radio reset button submit color search email url tel"
    .split(" ")
    .map((type) => `<input type=${type} data-k=input-${type}>`),
  "<input dir=auto type=search data-k=input-search-auto>",
  "<svg data-k=svg><circle data-k=circle /><a href=x data-k=svg-a><text>t</text></a><title data-k=svg-title>t</title><g xml:space=preserve data-k=svg-space></g><foreignObject data-k=foreign><svg data-k=nested-svg></svg></foreignObject><svg data-k=inner-svg></svg></svg>",
  "<math><mi data-k=math-mi>x</mi><mtext data-k=math-mtext>y</mtext></math>",
  // Font sizes, em lengths, weights and inherited values computed from user-agent ancestors.
  "<h1><small data-k=h1-small-2><sub data-k=h1-small-sub>s</sub><big data-k=h1-small-big>b</big></small><p data-k=h1-p>p</p><hr data-k=h1-hr><dialog open data-k=h1-dialog>d</dialog></h1>",
  "<h2><fieldset data-k=h2-fieldset>f</fieldset><ul data-k=h2-ul><li>l</li></ul></h2><h4><p data-k=h4-p>p</p></h4><h6><blockquote data-k=h6-blockquote>q</blockquote></h6>",
  "<big><big data-k=big-big>b</big></big><small><small data-k=small-small>s</small></small><sup><sub data-k=sup-sub>s</sub></sup>",
  "<b><strong data-k=b-strong><b data-k=b-strong-b>b</b></strong></b><select><optgroup data-k=optgroup-in-select><option>o</option></optgroup></select>",
  "<table><thead data-k=thead-2><tr data-k=thead-tr><th data-k=thead-th>h</th></tr></thead></table><table><tr><td><a href=x><span data-k=td-link-span>s</span></a></td></tr></table>",
].join("");

type Context = {
  readonly head?: string;
  readonly wrap?: (body: string) => string;
  readonly inline?: string;
};
const contexts: Record<string, Context> = {
  "without an author stylesheet": {},
  "under an unrelated author stylesheet": { head: "<style>.unused { color: red }</style>" },
  "under an author rule overriding user-agent properties": {
    head: "<style>[data-k] { display: inline-flex; margin-top: 3px; color: rgb(1, 2, 3); list-style-type: lower-roman }</style>",
  },
  "under an important author rule": {
    head: "<style>[data-k] { display: block !important; padding-left: 2px !important; overflow-x: scroll !important }</style>",
  },
  "with inline style overrides": {
    inline: "display: inline; text-align: right; white-space: normal",
  },
  "under a parent setting inherited properties": {
    wrap: (body) =>
      `<div id=parent style="color: green; font-size: 20px; font-weight: 300; font-style: oblique; text-align: right; white-space: pre-line; cursor: move; list-style-type: square; letter-spacing: 2px; line-height: 3">${body}</div>`,
  },
};

function present<T>(value: T | null): T {
  if (value === null) throw new Error("Expected a fixture node");
  return value;
}

function names(window: Window): string[] {
  const style = window.getComputedStyle(present(window.document.documentElement));
  return Array.from({ length: style.length }, (_, index) => style.item(index));
}

function readAll(window: Window, targets: readonly (readonly [string, Element, string?])[]) {
  const longhands = names(window);
  const values = new Map<string, string>();
  for (const [key, element, pseudo] of targets) {
    const style = window.getComputedStyle(element, pseudo);
    for (const name of longhands)
      values.set(`${key}${pseudo ?? ""} ${name}`, style.getPropertyValue(name));
  }
  return values;
}

function fixtureReads(Constructor: typeof JSDOM, context: Context) {
  const content = context.wrap ? context.wrap(markup) : markup;
  const { window } = new Constructor(
    `<!doctype html><html><head>${context.head ?? ""}</head><body>${content}</body></html>`,
  );
  try {
    const { document } = window;
    const body = present(document.body);
    const parent = document.getElementById("parent") ?? body;
    for (const tag of tags) {
      const element = parent.appendChild(document.createElement(tag));
      element.setAttribute("data-k", tag);
      if (!/^(?:style|script)$/.test(tag)) element.textContent = "x";
    }
    const host = document.createElement("div");
    body.append(host);
    host.attachShadow({ mode: "open" }).innerHTML =
      "<p data-k=shadow-p>s</p><a href=x data-k=shadow-a>a</a><ul><li data-k=shadow-li>l</li></ul>";
    const math = body.appendChild(
      document.createElementNS("http://www.w3.org/1998/Math/MathML", "p"),
    );
    math.setAttribute("data-k", "mathml-p");
    const targets: [string, Element, string?][] = [
      ...[
        ...document.querySelectorAll("[data-k]"),
        ...(host.shadowRoot?.querySelectorAll("[data-k]") ?? []),
      ].map((element): [string, Element] => [element.getAttribute("data-k") ?? "", element]),
      ["html", present(document.documentElement)],
      ["body", body],
      ["head", present(document.head)],
    ];
    if (context.inline)
      for (const [, element] of targets) element.setAttribute("style", context.inline);
    const pseudo = (key: string, name: string) => {
      const element = targets.find(([target]) => target === key)?.[1];
      if (element) targets.push([key, element, name]);
    };
    pseudo("q", "::before");
    pseudo("q", "::after");
    pseudo("ul-li", "::marker");
    pseudo("dialog-open", "::backdrop");
    pseudo("input-file", "::file-selector-button");
    return readAll(window, targets);
  } finally {
    window.close();
  }
}

function differences(ours: Map<string, string>, theirs: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [key, value] of theirs) {
    const mine = ours.get(key);
    if (mine !== value) found.push(`${key}: ${String(mine)} jsdom ${value}`);
  }
  return found;
}

// Differences outside this contract's cause, each named.
const known = new Set<string>([
  // jsdom computes ::marker content as none once the originating element is no longer a list item; RunDOM keeps normal (as before this contract).
  "ul-li::marker content: normal jsdom none",
]);

describe("getComputedStyle under jsdom's default stylesheet", () => {
  for (const [name, context] of Object.entries(contexts)) {
    it(`should compute every longhand of every user-agent subject ${name} as jsdom does`, () => {
      // Given: one element per selector subject of jsdom's sheet, in RunDOM and in jsdom
      // When: every longhand of each element (and q's, li's, dialog's and input's pseudo-elements) is read
      const ours = fixtureReads(JSDOM, context);
      const theirs = fixtureReads(ReferenceJSDOM, context);
      // Then: every value is jsdom's
      expect(ours.size).toBe(theirs.size);
      expect(differences(ours, theirs).filter((entry) => !known.has(entry))).toEqual([]);
    }, 120_000);
  }

  it("should compute user-agent rules on detached elements and in XML documents as jsdom does", () => {
    // Given: detached HTML elements and elements of XHTML and plain XML documents
    const read = (Constructor: typeof JSDOM) => {
      const reads: string[] = [];
      const take = (markup: string, options: Options, select: (window: Window) => Element) => {
        const { window } = new Constructor(markup, options);
        try {
          const style = window.getComputedStyle(select(window));
          for (const name of names(window)) reads.push(`${name}=${style.getPropertyValue(name)}`);
        } finally {
          window.close();
        }
      };
      const byId = (window: Window) => {
        const element = window.document.getElementById("t");
        if (!element) throw new Error("Expected a target element");
        return element;
      };
      take("", {}, (window) => window.document.createElement("p"));
      take("", {}, (window) => {
        const link = window.document.createElement("a");
        link.setAttribute("href", "x");
        return link;
      });
      take(
        "<root xmlns='http://www.w3.org/1999/xhtml'><ul><li id='t'>x</li></ul></root>",
        { contentType: "application/xhtml+xml" },
        byId,
      );
      take("<root><p id='t'>x</p></root>", { contentType: "application/xml" }, byId);
      return reads;
    };
    // When: every longhand is read
    // Then: each matches jsdom
    expect(read(JSDOM)).toEqual(read(ReferenceJSDOM));
  });

  for (const [markup, property, value, bundles] of [
    ["<div id=t>x</div>", "display", "block", ["css-property-names.cjs"]],
    ["<a id=t href=x>x</a>", "display", "inline", ["css-property-names.cjs"]],
    ["<a id=t href=x>x</a>", "color", "rgb(0, 0, 255)", ["css-property-names.cjs"]],
    [
      "<div id=t>x</div>",
      "transform",
      "none",
      ["css-property-names.cjs", "css-reference-properties.cjs"],
    ],
    [
      "<a id=t href=x>x</a>",
      "transform",
      "none",
      ["css-property-names.cjs", "css-reference-properties.cjs"],
    ],
  ] as const) {
    it(`should read ${property} of ${markup} first without declarations, lexer forks or other bundles`, () => {
      // Given: a fresh process with no author stylesheet, counting declarations, lexer forks and loaded bundles
      const runtime = fileURLToPath(new URL("../../dom/dist/css-runtime.cjs", import.meta.url));
      const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));
      const output = execFileSync(
        process.execPath,
        [
          "--input-type=commonjs",
          "-e",
          `
          const runtime = require(${JSON.stringify(runtime)});
          const counts = { declarations: 0, forks: 0 };
          const tree = Object.getOwnPropertyDescriptor(runtime, "cssTree");
          Object.defineProperty(runtime, "cssTree", { get() {
            const real = tree.get.call(this);
            if (!real.counted) { const fork = real.fork; real.fork = function (...args) { counts.forks++; return fork.apply(this, args); }; real.counted = true; }
            return real;
          } });
          const style = Object.getOwnPropertyDescriptor(runtime, "cssStyle");
          let counted;
          Object.defineProperty(runtime, "cssStyle", { get() {
            const real = style.get.call(this);
            class Counted extends real.CSSStyleDeclaration { constructor(...args) { super(...args); counts.declarations++; } }
            return (counted ??= new Proxy(real, { get: (target, key) => key === "CSSStyleDeclaration" ? Counted : Reflect.get(target, key) }));
          } });
          const { JSDOM } = require(${JSON.stringify(entry)});
          const { window } = new JSDOM(${JSON.stringify(markup)});
          const before = new Set(Object.keys(require.cache));
          // When: one computed value is read for the first time
          const value = window.getComputedStyle(window.document.getElementById("t")).getPropertyValue(${JSON.stringify(property)});
          const bundles = Object.keys(require.cache).filter((key) => !before.has(key)).map((key) => key.replace(/.*[\\/]/, ""));
          process.stdout.write(JSON.stringify({ value, counts, bundles }));
          `,
        ],
        { encoding: "utf8", timeout: 30000 },
      );
      // Then: the value is jsdom's, nothing was parsed and only the bundles loaded before the user-agent origin load
      expect(JSON.parse(output)).toEqual({ value, counts: { declarations: 0, forks: 0 }, bundles });
    });
  }
});

describe("shared user-agent rule matches", () => {
  it.each([1, 2, 3, 4])("should follow every edit those rules can see, seed %i", (seed) => {
    // Given: the same page in both implementations, with likely shared matches between siblings
    const page = `<!doctype html><main>${"<section><h1>a</h1><h2>b</h2><ul><li>c<ul><li>d</li></ul></li><li>e</li></ul><a>f</a><details><summary>g</summary></details><table><tr><td>h</td></tr></table><p>i</p></section>".repeat(3)}</main>`;
    const windows = [new JSDOM(page).window, new ReferenceJSDOM(page).window];
    const attributes: [name: string, values: string[]][] = [
      ["hidden", ["", "until-found"]],
      ["href", ["x"]],
      ["dir", ["rtl", "auto", "ltr"]],
      ["headingoffset", ["1", "2"]],
      ["headingreset", [""]],
      ["rules", ["all"]],
      ["open", [""]],
      ["class", ["one", "two"]],
      ["id", ["same"]],
      ["popover", ["auto"]],
    ];
    const properties = ["display", "font-size", "margin-top", "color", "list-style-type"];
    let state = seed;
    const random = (limit: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % limit;
    };
    const steps: string[] = [];
    // When: random attribute writes and moves are each followed by reads of other elements
    for (let step = 0; step < 250; step++) {
      const [name, values] = attributes[random(attributes.length)] ?? ["id", []];
      const value = values[random(values.length + 1)];
      const [move, from, to, ...reads] = Array.from({ length: 8 }, () => random(1000));
      steps.push(`${name}=${value} ${move} ${from} ${to}`);
      const [actual, expected] = windows.map((window) => {
        const elements = [...window.document.querySelectorAll("main, main *")];
        const pick = (index = 0) => elements[index % elements.length];
        const target = pick(from);
        const parent = pick(to);
        if (!target || !parent) throw new Error("Expected elements");
        if ((move ?? 0) % 4 === 0 && target.parentElement && !target.contains(parent))
          parent.append(target);
        else if (value === undefined) target.removeAttribute(name);
        else target.setAttribute(name, value);
        return reads.map((index) => {
          const element = pick(index);
          if (!element) throw new Error("Expected an element");
          const style = window.getComputedStyle(element);
          return `${element.localName} ${properties.map((each) => style.getPropertyValue(each)).join()}`;
        });
      });
      // Then: every read equals jsdom's
      expect(actual, steps.slice(-3).join("\n")).toEqual(expected);
    }
    for (const window of windows) window.close();
  });
});
