// Differential contract for the one-pass fragment scanner: every fragment it accepts must equal
// parse5's own fragment exactly, over a realistic corpus, every context kind and seeded mutants.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { html, parseFragment, type DefaultTreeAdapterTypes as Raw } from "parse5";
import { scanFragment } from "../src/fast-fragment.js";
import { createOwnedElementAdapter, parseOwnedHTMLFragment } from "../src/html-fragment.js";
import { rawTreeAdapter as tree } from "../src/raw-nodes.js";

const corpusFile: { framework: string[]; tests: string[] } = JSON.parse(
  readFileSync(new URL("./fixtures/fragment-corpus.json", import.meta.url), "utf8"),
);

/** Realistic generated markup; `variant` keeps each copy unique. */
function component(variant: string): string {
  return `<div class="card" data-testid="card${variant}"><header class="card-header"><h2 class="title">Title ${variant}</h2><button type="button" class="btn btn-close" aria-label="Close">x</button></header><div class="body"><p>Some <strong>bold</strong> text and <a href="/link/${variant}">a link</a>.</p><ul class="list"><li class="item">One</li><li class="item">Two</li><li class="item">Three</li></ul><label for="in${variant}">Name</label><input id="in${variant}" type="text" name="name" value="hello"></div><footer><button type="submit" class="btn primary">Save</button><button type="button" class="btn">Cancel</button></footer></div>`;
}
function page(variant: string): string {
  let markup = `<header class="site">\n  <nav aria-label="Main">\n    <ul>\n`;
  for (let index = 0; index < 8; index++)
    markup += `      <li><a href="/s/${index}" class="nav-link">Section ${index}</a></li>\n`;
  markup += `    </ul>\n  </nav>\n</header>\n<main id="main${variant}">\n`;
  for (let index = 0; index < 100; index++)
    markup += `  <article class="post" data-id="${index}">\n    <h3>Post ${index} &amp; more</h3>\n    <p class="meta">By <span class="author">Ann</span> on <time datetime="2026-01-0${(index % 9) + 1}">Jan ${(index % 9) + 1}</time></p>\n    <p>Lorem ipsum dolor sit amet, <em>consectetur</em> adipiscing elit.</p>\n    <button type="button" class="like" aria-pressed="false">Like</button>\n  </article>\n`;
  return markup + `</main>\n<footer><p>&copy; 2026</p></footer>`;
}
const generated = [component("1"), page("1")];
const corpus = [...corpusFile.framework, ...generated, ...corpusFile.tests];

const body = () => tree.createElement("div", html.NS.HTML, []);

/** Returns a description of the first difference in shape, own-key order, values or parent links. */
function difference(actual: object, expected: object, path = "fragment"): string | undefined {
  const actualKeys = Reflect.ownKeys(actual).map(String).join();
  const expectedKeys = Reflect.ownKeys(expected).map(String).join();
  if (actualKeys !== expectedKeys) return `${path}: keys ${actualKeys} vs ${expectedKeys}`;
  const left = actual as Record<string, unknown>;
  const right = expected as Record<string, unknown>;
  for (const key of Object.keys(left)) {
    const a = left[key];
    const b = right[key];
    if (key === "parentNode") continue;
    if (key === "childNodes" || key === "attrs") {
      if (!Array.isArray(a) || !Array.isArray(b)) return `${path}.${key}: not arrays`;
      if (a.length !== b.length) return `${path}.${key}: length ${a.length} vs ${b.length}`;
      for (let index = 0; index < a.length; index++) {
        const child = a[index] as Record<string, unknown>;
        if (key === "childNodes" && child.parentNode !== actual)
          return `${path}.${key}[${index}]: parent link`;
        const found = difference(child, b[index] as object, `${path}.${key}[${index}]`);
        if (found) return found;
      }
      continue;
    }
    if (a !== b) return `${path}.${key}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
  }
  return undefined;
}

/** Scans `markup` and, when accepted, returns its difference from parse5 (empty when equal). */
function compare(markup: string, context: () => Raw.Element = body) {
  const scannedTags: string[] = [];
  const scanned = scanFragment({
    context: context(),
    markup,
    onElement: (node) => scannedTags.push(node.tagName),
  });
  if (!scanned) return { accepted: false, difference: undefined };
  const expectedTags: string[] = [];
  const expected = parseFragment(context(), markup, {
    scriptingEnabled: false,
    treeAdapter: {
      ...tree,
      createElement(...args: Parameters<typeof tree.createElement>) {
        const node = tree.createElement(...args);
        expectedTags.push(node.tagName);
        return node;
      },
    },
  });
  // parse5 also creates its private document mock and root; neither reaches the fragment.
  expect(expectedTags.slice(0, 2)).toEqual(["documentmock", "html"]);
  expectedTags.splice(0, 2);
  const found =
    difference(scanned, expected) ??
    (scannedTags.join() === expectedTags.join()
      ? undefined
      : `callbacks ${scannedTags.join()} vs ${expectedTags.join()}`);
  return { accepted: true, difference: found };
}

/** A seeded generator, so a failing mutant is reproducible from the seed. */
function random(seed: number): (limit: number) => number {
  // mulberry32: unlike a plain LCG, its low bits do not cycle with a short period.
  let state = seed >>> 0;
  return (limit) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

// Fragments that aim at every bail rule and every boundary of the supported subset.
const mutationTokens = [
  "<",
  ">",
  "/",
  '"',
  "'",
  "=",
  "&",
  ";",
  "!",
  "-",
  " ",
  "\n",
  "\r",
  "\0",
  "\t",
  "\f",
  "a",
  "Z",
  "1",
  "`",
  "?",
  "<?x>",
  "<!doctype html>",
  "😀",
  "\uD800",
  "\u0001",
  "<p>",
  "</p>",
  "<P>",
  "</P>",
  "<p/>",
  "<li>",
  "</li>",
  "<dd>",
  "<dt>",
  "</dd>",
  "<a>",
  "</a>",
  "<a href=x>",
  "<b>",
  "</b>",
  "<i>",
  "</i>",
  "<em>",
  "</em>",
  "<u>",
  "<s>",
  "<div>",
  "</div>",
  "<DIV class=x>",
  "<span>",
  "</span>",
  "<section>",
  "</section>",
  "<h1>",
  "<h2>",
  "</h1>",
  "<button>",
  "</button>",
  "<pre>",
  "<listing>",
  "<hr>",
  "<br>",
  "</br>",
  "<br/>",
  "<input>",
  "</input>",
  "<x-y>",
  "</x-y>",
  "<ul>",
  "</ul>",
  "<ol>",
  "<form>",
  "</form>",
  "<style>",
  "</style>",
  "</STYLE>",
  "</style >",
  "<script>",
  "</script>",
  "</script/>",
  "<!--",
  "-->",
  "<!---->",
  "<!--->",
  "<!-->",
  "<!-- -- -->",
  "--!>",
  "<table>",
  "<td>",
  "<tr>",
  "<select>",
  "<option>",
  "<math>",
  "<svg>",
  "<image>",
  "<template>",
  "<textarea>",
  "<title>",
  "<nobr>",
  "<object>",
  "<body>",
  "<html>",
  "&amp;",
  "&nbsp",
  "&nbsp;",
  "&lt;",
  "&rsquo;",
  "&notin;",
  "&not",
  "&#39;",
  "&#x27;",
  "&#128;",
  "&#10;",
  "&#x0A;",
  "&#0;",
  "&#13;",
  "&#xD800;",
  "&#1114111;",
  "&#;",
  "&#x;",
  " id=a",
  ' x="y"',
  " x='y'",
  " x=y/",
  " x = y",
  ' x="1"y="2"',
  " X=1",
  " x=1 x=2",
  " [x]=1",
  " @click=a",
  " :a=b",
  " a<b=1",
  ' "q=1',
  " =x",
  " x=",
  " x=&amp;",
  " x=a&b",
];

describe("scanFragment", () => {
  it("should equal parse5 for every accepted corpus input and accept most framework output", () => {
    // Given: realistic markup from the repository's tests, framework renderers and generators.
    // When: each input is scanned in a div context.
    const results = corpus.map((markup) => ({ markup, ...compare(markup) }));
    // Then: no accepted input differs, and the accepted share proves the scanner is not a no-op.
    expect(results.filter((result) => result.difference)).toEqual([]);
    const accepted = results.filter((result) => result.accepted).length;
    expect(accepted / corpus.length).toBeGreaterThan(0.5);
    const framework = [...corpusFile.framework, ...generated];
    expect(framework.filter((markup) => compare(markup).accepted).length).toBeGreaterThan(
      framework.length / 2,
    );
  });

  it.each([
    ["div", true],
    ["p", true],
    ["span", true],
    ["a", true],
    ["body", true],
    ["head", true],
    ["td", true],
    ["th", true],
    ["li", true],
    ["button", true],
    ["form", true],
    ["option", true],
    ["frame", true],
    ["x-custom", true],
    ["html", false],
    ["table", false],
    ["tbody", false],
    ["tr", false],
    ["caption", false],
    ["colgroup", false],
    ["select", false],
    ["template", false],
    ["frameset", false],
    ["title", false],
    ["textarea", false],
    ["style", false],
    ["script", false],
    ["xmp", false],
    ["iframe", false],
    ["noembed", false],
    ["noframes", false],
    ["noscript", false],
    ["plaintext", false],
  ] as const)("should equal parse5 in a %s context or decline it", (name, isBodyLike) => {
    // Given: markup inside the subset, parsed in a context of each insertion-mode kind.
    const context = () => tree.createElement(name, html.NS.HTML, []);
    const markups = [
      "<p>one<b>two</b></p><ul><li>a</li></ul>x &amp; y",
      "<section><input name=a></section><style>p{}</style><script>a</script>",
      "plain <i>text</i><!--c-->",
    ];
    for (const markup of markups) {
      // When: the scanner runs. Then: it declines other modes and equals parse5 in body-like ones.
      const result = compare(markup, context);
      expect(result).toEqual({ accepted: isBodyLike, difference: undefined });
    }
  });

  it("should decline foreign contexts and form starts under a form ancestor", () => {
    // Given: SVG and MathML contexts, and a div whose ancestor holds parse5's form pointer.
    for (const namespace of [html.NS.SVG, html.NS.MATHML]) {
      const context = () => tree.createElement("div", namespace, []);
      expect(compare("<p>x</p>", context).accepted).toBe(false);
    }
    const insideForm = () => {
      const form = tree.createElement("form", html.NS.HTML, []);
      const section = tree.createElement("section", html.NS.HTML, []);
      tree.appendChild(form, section);
      const div = tree.createElement("div", html.NS.HTML, []);
      tree.appendChild(section, div);
      return div;
    };
    // When/Then: a form start tag there is ignored by parse5, so the scanner declines it.
    expect(compare("<form><input></form>", insideForm).accepted).toBe(false);
    expect(compare("<form><input></form><form></form>")).toEqual({
      accepted: true,
      difference: undefined,
    });
    expect(compare("<p><input></p>", insideForm)).toEqual({
      accepted: true,
      difference: undefined,
    });
  });

  it("should equal parse5 when list items and paragraphs close implicitly", () => {
    // Given: hand-written markup that leaves p, li, dd and dt for later tags to close.
    const implied = [
      "<ul><li>a<li>b</ul>after",
      "<div><p>one<p>two</div>three",
      "<dl><dt>a<dd>b<dt>c</dl>",
      "<li><p>x<li>y</li>",
      "<section><ul><li><p>deep</ul></section>",
    ];
    // When/Then: each is accepted and equals parse5.
    for (const markup of implied)
      expect(compare(markup)).toEqual({ accepted: true, difference: undefined });
  });

  it("should decline every construct whose parse5 rule lies outside the subset", () => {
    // Given: one input per bail rule; each would differ if built naively.
    const declined = [
      "<table><tr><td>x</table>",
      "<svg><path/></svg>",
      "<template><p></template>",
      "<a><a>x</a></a>",
      "<button><button>",
      "<b><p>x</b>",
      "<p><b><div>x",
      "<li><b>a<li>b",
      "<dd><i>a<dt>b",
      "<div><b>x</div>",
      "<li><ul><p>x</li>",
      "<form><p>x</form>",
      "<h1><h2>x",
      "<pre>\nx</pre>",
      "<pre>&#10;x</pre>",
      "a\r\nb",
      "a\0b",
      "&notit;",
      "&not",
      "&#128;",
      "<!-->",
      "<!--->",
      "<!--a--!>",
      "<form><form>",
      "<script><!--<script></script>",
      "<style>a</style >",
      "<style>unterminated",
      "<?pi?>",
      "</p>",
      "<div></span></div>",
    ];
    // When/Then: the scanner declines each, leaving it to parse5.
    expect(declined.filter((markup) => compare(markup).accepted)).toEqual([]);
  });

  it("should equal parse5 on seeded mutants of the corpus", () => {
    // Given: a few thousand seeded mutants of small corpus inputs (FAST_FRAGMENT_MUTANTS runs more).
    const count = Number(process.env.FAST_FRAGMENT_MUTANTS ?? 3000);
    const next = random(0x5eed);
    const small = corpus.filter((markup) => markup.length < 3000);
    const failures: { markup: string; difference: string }[] = [];
    let accepted = 0;
    for (let mutant = 0; mutant < count; mutant++) {
      // One in four mutants is a fresh token sequence, which nests the supported tags more deeply.
      const isSequence = next(4) === 0;
      let markup = isSequence ? "" : (small[next(small.length)] ?? "");
      if (isSequence)
        for (let length = 1 + next(24); length > 0; length--)
          markup += mutationTokens[next(mutationTokens.length)] ?? "";
      const edits = isSequence ? 0 : 1 + next(4);
      for (let edit = 0; edit < edits; edit++) {
        const at = next(markup.length + 1);
        const token = mutationTokens[next(mutationTokens.length)] ?? "";
        const operation = next(10);
        if (operation < 5) markup = markup.slice(0, at) + token + markup.slice(at);
        else if (operation < 8) markup = markup.slice(0, at) + markup.slice(at + 1 + next(4));
        else markup = markup.slice(0, at) + token + markup.slice(at + token.length);
      }
      // When: each mutant is scanned.
      const result = compare(markup);
      if (result.accepted) accepted++;
      if (result.difference && failures.length < 5)
        failures.push({ markup, difference: result.difference });
    }
    // Then: no accepted mutant differs from parse5, and enough are accepted to exercise the scanner.
    expect(failures).toEqual([]);
    expect(accepted).toBeGreaterThan(count / 10);
  });
});

describe("parseOwnedHTMLFragment", () => {
  it("should report scanned elements to owned adapter callbacks once, in parse5's order", () => {
    // Given: two stacked owned callbacks, as the details and replacement-effect adapters stack.
    const calls: string[] = [];
    const inner = createOwnedElementAdapter({
      adapter: tree,
      onElement: (node) => calls.push(`inner:${node.tagName}`),
    });
    const outer = createOwnedElementAdapter({
      adapter: inner,
      onElement: (node) => calls.push(`outer:${node.tagName}`),
    });
    // When: a scanned and a late-bailing input are parsed.
    for (const markup of ["<details open><p>x</p></details>", "<details open><p>x</p><table>"])
      parseOwnedHTMLFragment({ context: body(), markup, options: { treeAdapter: outer } });
    // Then: each element is reported once per callback, inner first, with no duplicate from the bail.
    const once = ["inner:details", "outer:details", "inner:p", "outer:p"];
    const parserRoots = ["documentmock", "html"].flatMap((name) => [
      `inner:${name}`,
      `outer:${name}`,
    ]);
    expect(calls).toEqual([...once, ...parserRoots, ...once, "inner:table", "outer:table"]);
  });
});
