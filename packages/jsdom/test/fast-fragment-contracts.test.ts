// Runs the same fragment-parsing calls on RunDOM and the installed jsdom, so markup the one-pass
// scanner accepts (or abandons part-way) keeps jsdom's trees, records, effects and reactions.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Node = InstanceType<Window["Node"]>;
type Element = InstanceType<Window["Element"]>;

/** Markup inside the scanner's subset, then markup that leaves it late, after many accepted tags. */
const accepted = [
  '<div class="card" data-testid="c1"><h2>Title</h2><button type="button">Save</button></div>',
  "<p>one<p>two<ul><li>a</li><li>b</li></ul>",
  '<p>Tom &amp; Jerry &lt;3 &rsquo;s &#169; &#x2014; a & b a < b</p><a href="/x?a=1&amp;b=2">x</a>',
  "<dl><dt>Term</dt><dd>Def</dd></dl><hr><br/><img src=a.png alt=A><input id=i value=v>",
  "<details open><summary>s</summary><p>body</p></details>",
  '<form name="f" id="f"><input name="q"><button>Go</button></form><img name="pic">',
  "<style>p { color: red }</style><p id=styled>red</p><script>window.ran = 1</script>",
  "<x-widget id=w1 data-a=1></x-widget><x-widget id=w2></x-widget><span id=s>after</span>",
  "<div\n  class='multi'\n  title=\"line\nbreak\"\n  hidden\n>text</div><!-- comment -->",
  '<b><i>nested</i></b> <em>em</em><code>a=b</code><a id=link href="#">link</a>',
  "<DIV CLASS=Upper ID=Up><SPAN>case</SPAN></DIV>",
  "<p a=1 a=2 b = 3 c='4'd=\"5\">attributes</p>",
];
const late = accepted.map((markup) => `${markup}${"<p>filler</p>".repeat(20)}<table><td>x`);
const declined = [
  "<ul><li>a<li>b</ul>",
  "<b><i>misnested</b></i>",
  "<pre>\ncode</pre>",
  "<svg><path d=M0/></svg>",
  "<template><p>t</p></template>",
  "a\r\nb&notin c",
];
const markups = [...accepted, ...late, ...declined];

/** Context paths below the body; the leading names are created in order. */
const contexts = [
  ["div"],
  ["p"],
  ["span"],
  ["td"],
  ["li"],
  ["button"],
  ["form"],
  ["form", "section", "div"],
  ["x-host"],
  ["template"],
  ["table"],
  ["select"],
] as const;

/** Nodes as comparable values, attributes and template contents included. */
function dump(node: Node): unknown {
  const element = node as Element;
  const content = Reflect.get(node, "content");
  return [
    node.nodeName,
    node.nodeType === 3 || node.nodeType === 8 ? Reflect.get(node, "data") : null,
    node.nodeType === 1
      ? Array.from(element.attributes, (attribute) => [attribute?.name, attribute?.value])
      : null,
    node.nodeType === 1 ? element.namespaceURI : null,
    Array.from(node.childNodes, dump),
    content && typeof content === "object" ? dump(content as Node) : null,
  ];
}

/** Runs `script` on a fresh Window of both implementations and asserts equal logs. */
function expectSameAsJsdom(
  script: (dom: JSDOM, note: (value: unknown) => void, Constructor: typeof JSDOM) => void,
  options: { runScripts?: "dangerously"; contentType?: string } = {},
  markup = "<!doctype html><html><head></head><body></body></html>",
): void {
  const run = (Constructor: typeof JSDOM): unknown[] => {
    const dom = new Constructor(markup, options);
    try {
      const log: unknown[] = [];
      script(dom, (value) => void log.push(value), Constructor);
      return log;
    } finally {
      dom.window.close();
    }
  };
  const ours = run(JSDOM);
  const theirs = run(reference.JSDOM);
  const index = ours.findIndex((entry, at) => JSON.stringify(entry) !== JSON.stringify(theirs[at]));
  expect(index === -1 ? null : [index, ours[index], theirs[index]]).toEqual(null);
  expect(ours.length).toBe(theirs.length);
}

function build(dom: JSDOM, path: readonly string[]): Element {
  const { document } = dom.window;
  let host: Element = document.body as Element;
  for (const name of path) host = host.appendChild(document.createElement(name));
  return host;
}

describe("fragment parsing through the one-pass scanner", () => {
  it("should build jsdom's tree for innerHTML in every context", () => {
    // Given: each context with old children. When: each markup is written. Then: trees equal jsdom's.
    expectSameAsJsdom((dom, note) => {
      for (const path of contexts)
        for (const markup of markups) {
          const target = build(dom, path);
          target.append("old", dom.window.document.createElement("b"));
          target.innerHTML = markup;
          note([path.join(">"), markup.slice(0, 30), dump(target), target.innerHTML]);
          (dom.window.document.body as Element).textContent = "";
        }
    });
  });

  it("should build jsdom's tree for insertAdjacentHTML at every position", () => {
    // Given: a target between siblings. When: markup goes in at each position. Then: trees equal.
    expectSameAsJsdom((dom, note) => {
      const body = dom.window.document.body as Element;
      for (const path of [["div"], ["li"], ["x-host"]] as const)
        for (const position of ["beforebegin", "afterbegin", "beforeend", "afterend"])
          for (const markup of markups) {
            const target = build(dom, path);
            target.append("inside");
            target.insertAdjacentHTML(position, markup);
            note([path.join(">"), position, markup.slice(0, 30), dump(body)]);
            body.textContent = "";
          }
    });
  });

  it("should build jsdom's fragments for createContextualFragment and JSDOM.fragment", () => {
    // Given: ranges in several contexts. When: each markup is parsed. Then: fragments equal jsdom's.
    expectSameAsJsdom((dom, note, Constructor) => {
      const { document } = dom.window;
      for (const path of [["div"], ["p"], ["form", "div"], ["td"]] as const)
        for (const markup of markups) {
          const range = document.createRange();
          range.selectNodeContents(build(dom, path));
          const fragment = range.createContextualFragment(markup);
          note([path.join(">"), markup.slice(0, 30), dump(fragment)]);
          (document.body as Element).textContent = "";
        }
      for (const markup of markups) note(dump(Constructor.fragment(markup)));
    });
  });

  it("should queue jsdom's mutation records and keep scripts inert", () => {
    // Given: an observed subtree in a script-enabled Window.
    // When: accepted and late-bailing markup is written with innerHTML and insertAdjacentHTML.
    // Then: records equal jsdom's, and neither implementation runs the parsed scripts.
    expectSameAsJsdom(
      (dom, note) => {
        const { window } = dom;
        const target = build(dom, ["div"]);
        const observer = new window.MutationObserver(() => undefined);
        observer.observe(window.document.body as Element, {
          childList: true,
          subtree: true,
          attributes: true,
        });
        for (const markup of [accepted[6], late[6], accepted[0], ""]) {
          target.innerHTML = markup ?? "";
          target.insertAdjacentHTML("beforeend", markup ?? "");
        }
        note(
          observer
            .takeRecords()
            .map((record) => [
              record.type,
              record.target.nodeName,
              Array.from(record.addedNodes, (node) => node?.nodeName),
              Array.from(record.removedNodes, (node) => node?.nodeName),
              record.previousSibling?.nodeName ?? null,
              record.nextSibling?.nodeName ?? null,
            ]),
        );
        note(Reflect.get(window, "ran") ?? null);
      },
      { runScripts: "dangerously" },
    );
  });

  it("should upgrade custom elements and run reactions as jsdom does", () => {
    // Given: a defined element observing an attribute, and one defined only after parsing.
    // When: markup creates both, connected and disconnected, then they are inserted.
    // Then: constructors, callbacks and their order equal jsdom's.
    expectSameAsJsdom((dom, note) => {
      const { window } = dom;
      const { document } = window;
      class Widget extends window.HTMLElement {
        static observedAttributes = ["data-a"];
        constructor() {
          super();
          note(`construct ${this.id} ${this.isConnected}`);
        }
        connectedCallback(): void {
          note(`connected ${this.id}`);
        }
        disconnectedCallback(): void {
          note(`disconnected ${this.id}`);
        }
        attributeChangedCallback(name: string, old: string | null, value: string | null): void {
          note(`attribute ${this.id} ${name} ${old} ${value}`);
        }
      }
      window.customElements.define("x-widget", Widget);
      const connected = build(dom, ["div"]);
      connected.innerHTML = accepted[7] ?? "";
      // Replacing connected custom elements is left out: RunDOM disconnects the old ones before
      // constructing the new ones and jsdom after, with or without the scanner.
      build(dom, ["div"]).innerHTML = `${accepted[7]}<table>`;
      const detached = document.createElement("div");
      detached.innerHTML = accepted[7] ?? "";
      note(Array.from(detached.children, (child) => child instanceof Widget));
      (document.body as Element).append(detached);
      connected.insertAdjacentHTML("afterbegin", "<x-later id=l1></x-later>");
      const range = document.createRange();
      range.selectNodeContents(connected);
      const fragment = range.createContextualFragment("<x-widget id=f1></x-widget>");
      note(fragment.firstChild instanceof Widget);
      connected.append(fragment);
      class Later extends window.HTMLElement {
        connectedCallback(): void {
          note(`later ${this.id}`);
        }
      }
      window.customElements.define("x-later", Later);
      note(dump(document.body as Element));
    });
  });

  it("should expose ids, names, forms, details toggles and styles as jsdom does", async () => {
    // Given: markup with ids, named images and forms, an open details element and a style sheet.
    // When: it is written with innerHTML. Then: lookups, events and computed styles equal jsdom's.
    const trace = async (Constructor: typeof JSDOM) => {
      const dom = new Constructor("<!doctype html><body><div id=host></div>");
      const { window } = dom;
      const { document } = window;
      const log: unknown[] = [];
      const host = document.getElementById("host") as Element;
      document.addEventListener("toggle", (event) => log.push(`toggle ${event.target}`), true);
      host.innerHTML = `${accepted[4]}${accepted[5]}${accepted[6]}<span id=dup></span><i id=dup></i>`;
      log.push([
        document.getElementById("f")?.nodeName,
        document.getElementById("dup")?.nodeName,
        document.forms.length,
        Reflect.get(window, "pic")?.nodeName ?? null,
        Reflect.get(document, "f")?.nodeName ?? null,
        window.getComputedStyle(document.getElementById("styled") as Element).color,
        document.styleSheets.length,
      ]);
      await new Promise((resolve) => setTimeout(resolve, 10));
      host.innerHTML = "<p>cleared</p>";
      log.push([document.getElementById("f"), document.forms.length, document.styleSheets.length]);
      window.close();
      return log;
    };
    expect(await trace(JSDOM)).toEqual(await trace(reference.JSDOM));
  });

  it("should match jsdom on seeded random token sequences", () => {
    // Given: seeded sequences of tags, text and references in and around the subset.
    const tokens = [
      "<p>",
      "</p>",
      "<div>",
      "</div>",
      "<b>",
      "</b>",
      "<i>",
      "</i>",
      "<a href=x>",
      "</a>",
      "<li>",
      "</li>",
      "<ul>",
      "</ul>",
      "<h1>",
      "</h1>",
      "<h2>",
      "<button>",
      "</button>",
      "<form>",
      "</form>",
      "<br>",
      "<hr>",
      "<input>",
      "<pre>",
      "</pre>",
      "<script>",
      "</script>",
      "<!--c-->",
      "<table>",
      "<td>",
      "<svg>",
      "<select>",
      "<dd>",
      "text",
      " ",
      "\n",
      "&amp;",
      "&nbsp;",
      "&#39;",
      "&",
      "<",
      "<x-a id=a>",
      "</x-a>",
    ];
    const next = random(0xf4a6);
    const inputs = Array.from({ length: 300 }, () => {
      let markup = "";
      for (let length = 1 + next(16); length > 0; length--) markup += tokens[next(tokens.length)];
      return markup;
    });
    // When: each is written with innerHTML. Then: trees and serializations equal jsdom's.
    expectSameAsJsdom((dom, note) => {
      const target = build(dom, ["div"]);
      for (const markup of inputs) {
        target.innerHTML = markup;
        note([markup, dump(target), target.innerHTML]);
      }
    });
  });
});

/** A seeded generator, so both implementations take the same random path. */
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
