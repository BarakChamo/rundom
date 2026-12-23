// Runs the same scripts on RunDOM and the installed jsdom, so cheaper raw-node checks, symbol-keyed
// position hints, lazy string insertion and the shorter removal path cannot change what script sees.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const reference: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

type Window = JSDOM["window"];
type Node = InstanceType<Window["Node"]>;
type Records = ReturnType<InstanceType<Window["MutationObserver"]>["takeRecords"]>;

/** Runs `script` on both implementations and expects equal logs. */
function expectSameAsJsdom(script: (Constructor: typeof JSDOM) => unknown[]): unknown[] {
  const ours = script(JSDOM);
  expect(ours).toEqual(script(reference.JSDOM));
  return ours;
}

/** Runs `script` and returns the error name it throws, or its result. */
function attempt(script: () => unknown): unknown {
  try {
    const value = script();
    return value && typeof value === "object" && "nodeName" in value
      ? `node ${value.nodeName}`
      : value;
  } catch (cause) {
    return cause instanceof Error ? `throws ${cause.name}` : String(cause);
  }
}

const label = (node: Node | null): string =>
  node ? `${node.nodeName}:${node.textContent ?? ""}` : "-";

/** Summarises records as plain values so both implementations compare by content. */
function summary(records: Records): string[] {
  return records.map((record) =>
    [
      record.type,
      label(record.target),
      `+${Array.from(record.addedNodes, label).join(",")}`,
      `-${Array.from(record.removedNodes, label).join(",")}`,
      label(record.previousSibling),
      label(record.nextSibling),
    ].join(" "),
  );
}

/** Each child's sibling links and index, so a stale position hint shows up as a mismatch. */
function links(parent: Node): string[] {
  return Array.from(parent.childNodes, (child: Node, index) =>
    [
      index,
      label(child),
      label(child.previousSibling),
      label(child.nextSibling),
      Array.prototype.indexOf.call(parent.childNodes, child),
    ].join(" "),
  );
}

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

/** Allocates and drops enough nodes to run young-generation collections, plus a full one when exposed. */
function pressure(window: Window): void {
  for (let round = 0; round < 20; round++) {
    const drop = [];
    for (let index = 0; index < 500; index++)
      drop.push(window.document.createElement("div"), window.document.createTextNode("x"));
  }
  (globalThis as { gc?: () => void }).gc?.();
}

describe("Public objects", () => {
  it("should carry no own symbol keys after every internal path has run, unlike jsdom's two caches", () => {
    // Given: one sample of every public object kind, after sibling walks, lazy string appends,
    // removals and wrapping have stamped their private state on the raw nodes behind them
    // When: own symbols are listed through both reflection APIs
    // Then: RunDOM shows none, and jsdom shows only its two known internal caches
    const lists = (Constructor: typeof JSDOM) => {
      const { window } = new Constructor(
        "<!doctype html><p id=a class=k data-x=1 style='color:red'>t<!--c--></p><template id=t><b>x</b></template>",
        { url: "https://example.test/" },
      );
      const { document } = window;
      const p = document.getElementById("a") as InstanceType<Window["HTMLElement"]>;
      const list = document.createElement("ul");
      for (let index = 0; index < 40; index++)
        list.append(`${index}`, document.createElement("li"));
      for (let node = list.firstChild; node; node = node.nextSibling) void node.previousSibling;
      list.removeChild(list.lastChild as Node);
      list.removeChild(list.childNodes[5] as Node);
      p.append("s", "u");
      p.prepend("v");
      const host = document.createElement("div");
      const shadow = host.attachShadow({ mode: "open" });
      shadow.append("w", "x");
      const xml = new window.DOMParser().parseFromString(
        "<r><![CDATA[x]]><?pi d?></r>",
        "application/xml",
      );
      const template = document.getElementById("t") as InstanceType<Window["HTMLTemplateElement"]>;
      const sample: Record<string, object> = {
        element: p,
        text: p.firstChild as Node,
        appendedText: p.lastChild as Node,
        prependedText: p.firstChild as Node,
        listChild: list.childNodes[20] as Node,
        comment: p.childNodes[2] as Node,
        doctype: document.doctype as Node,
        fragment: document.createDocumentFragment(),
        document,
        shadow,
        shadowText: shadow.lastChild as Node,
        template: template.content,
        attr: p.getAttributeNode("id") as Node,
        cdata: xml.documentElement?.firstChild as Node,
        pi: xml.documentElement?.lastChild as Node,
        childNodes: p.childNodes,
        children: (document.body as InstanceType<Window["HTMLElement"]>).children,
        byTag: document.getElementsByTagName("p"),
        querySelectorAll: document.querySelectorAll("p"),
        classList: p.classList,
        dataset: p.dataset,
        attributes: p.attributes,
        style: p.style,
        computed: window.getComputedStyle(p),
        event: new window.Event("x"),
        mouseEvent: new window.MouseEvent("click"),
        range: document.createRange(),
        window,
      };
      const log = Object.entries(sample).map(([name, object]) => [
        name,
        Object.getOwnPropertySymbols(object).map(String),
        Reflect.ownKeys(object)
          .filter((key) => typeof key === "symbol")
          .map(String),
      ]);
      window.close();
      return log;
    };
    const ours = lists(JSDOM);
    const theirs = lists(reference.JSDOM);
    expect(ours.filter(([, symbols, keys]) => symbols?.length || keys?.length)).toEqual([]);
    expect(theirs.filter(([, symbols]) => symbols?.length)).toEqual([
      ["element", ["Symbol(SameObject caches)"], ["Symbol(SameObject caches)"]],
      [
        "window",
        ["Symbol([webidl2js] constructor registry)", "Symbol(destroy window)"],
        ["Symbol([webidl2js] constructor registry)", "Symbol(destroy window)"],
      ],
    ]);
  });
});

describe("Raw node kinds", () => {
  it("should keep every node kind's identity when Object.prototype has a tagName, like jsdom", () => {
    // Given: script that defines Object.prototype.tagName before creating nodes
    // When: nodes of every kind are created, branded, appended and serialized
    // Then: names, brands and results equal jsdom's (RunDOM used to brand them all as elements)
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor(
        "<!doctype html><p id=a>t<!--c--></p><template><i>x</i></template>",
      );
      const { document } = window;
      const log: unknown[] = [];
      const prototype = Object.prototype as { tagName?: string };
      prototype.tagName = "X";
      try {
        const xml = new window.DOMParser().parseFromString(
          "<r><![CDATA[x]]><?pi d?></r>",
          "application/xml",
        );
        const host = document.createElement("div");
        const nodes: Node[] = [
          document.createTextNode("x"),
          document.createComment("c"),
          document.createDocumentFragment(),
          document.doctype as Node,
          document,
          host.attachShadow({ mode: "open" }),
          (document.querySelector("template") as InstanceType<Window["HTMLTemplateElement"]>)
            .content,
          xml.documentElement?.firstChild as Node,
          xml.documentElement?.lastChild as Node,
          document.createElement("span"),
        ];
        for (const node of nodes)
          log.push([
            node.nodeName,
            node.nodeType,
            attempt(() => window.Element.prototype.getAttribute.call(node, "id")),
            attempt(() => window.Element.prototype.closest.call(node, "p")),
            attempt(() => node.parentElement),
            attempt(() => node.textContent),
          ]);
        const p = document.getElementById("a") as Node;
        p.append(nodes[0] as Node, nodes[1] as Node, "z");
        log.push([p.childNodes.length, p.textContent, document.body?.innerHTML]);
      } finally {
        delete prototype.tagName;
      }
      window.close();
      return log;
    });
  });
});

describe("Node position hints", () => {
  it("should keep sibling links exact for hinted and unhinted nodes across collections and Windows", () => {
    // Given: two long lists, one walked (hinted) and one never read, in two Windows
    // When: nodes move between the lists and Windows around allocation pressure
    // Then: every link and index equals jsdom's
    expectSameAsJsdom((Constructor) => {
      const first = new Constructor("<!doctype html><ul id=l></ul>").window;
      const second = new Constructor("<!doctype html><ol id=o></ol>").window;
      const hinted = first.document.getElementById("l") as Node;
      const unhinted = second.document.getElementById("o") as Node;
      for (let index = 0; index < 40; index++) {
        hinted.appendChild(first.document.createElement("li")).textContent = `a${index}`;
        unhinted.appendChild(second.document.createElement("li")).textContent = `b${index}`;
      }
      for (let node = hinted.firstChild; node; node = node.nextSibling) void node.previousSibling;
      const log: unknown[] = [];
      pressure(first);
      for (let step = 0; step < 12; step++) {
        const moving = hinted.childNodes[(step * 7) % hinted.childNodes.length] as Node;
        unhinted.insertBefore(
          second.document.adoptNode(moving),
          unhinted.childNodes[step * 3] ?? null,
        );
        const back = unhinted.childNodes[(step * 5 + 1) % unhinted.childNodes.length] as Node;
        hinted.insertBefore(first.document.adoptNode(back), hinted.childNodes[step] ?? null);
        if (step % 4 === 0) pressure(second);
        log.push(links(hinted), links(unhinted));
      }
      first.close();
      second.close();
      return log;
    });
  });
});

describe("ParentNode string insertion", () => {
  it("should convert, insert, record and expose strings like jsdom in every container kind", async () => {
    // Given: elements, a fragment, a shadow root, template contents, another document and an
    // element of another Window, each observed
    // When: append, prepend and replaceChildren receive strings mixed with nodes
    // Then: the children, records, owner documents and identity of nodes read later equal jsdom's
    const run = async (Constructor: typeof JSDOM) => {
      const { window } = new Constructor(
        "<!doctype html><div id=a>x</div><template id=t>y</template>",
      );
      const other = new Constructor("<!doctype html><p id=o>z</p>").window;
      const { document } = window;
      const shadowHost = document.createElement("section");
      const containers: [string, Node][] = [
        ["element", document.getElementById("a") as Node],
        ["detached", document.createElement("span")],
        ["fragment", document.createDocumentFragment()],
        ["shadow", shadowHost.attachShadow({ mode: "open" })],
        [
          "template",
          (document.getElementById("t") as InstanceType<Window["HTMLTemplateElement"]>).content,
        ],
        ["created document", document.implementation.createHTMLDocument("").body as Node],
        ["other window", other.document.getElementById("o") as Node],
      ];
      const log: unknown[] = [];
      const observer = new window.MutationObserver(() => undefined);
      for (const [, container] of containers)
        observer.observe(container, { childList: true, subtree: true, characterData: true });
      for (const [name, container] of containers) {
        const parent = container as InstanceType<Window["Element"]>;
        const moving = document.createElement("b");
        parent.append("one");
        parent.append("two", moving, 3 as unknown as string);
        parent.prepend("zero");
        parent.prepend();
        const first = parent.firstChild;
        if (first) (first as unknown as { mark: number }).mark = 1;
        log.push([
          name,
          Array.from(parent.childNodes, label),
          parent.firstChild === first,
          (parent.firstChild as unknown as { mark?: number } | null)?.mark,
          parent.lastChild?.ownerDocument === parent.ownerDocument,
          parent.lastChild?.constructor === parent.ownerDocument?.defaultView?.Text,
          summary(observer.takeRecords()),
        ]);
        parent.replaceChildren("r", "s");
        log.push([name, Array.from(parent.childNodes, label), summary(observer.takeRecords())]);
        parent.replaceChildren("only");
        log.push([
          name,
          Array.from(parent.childNodes, label),
          parent.firstChild?.parentNode === parent,
        ]);
        log.push([
          name,
          attempt(() => parent.append(Symbol("s") as unknown as string)),
          attempt(() =>
            parent.append("kept", {
              toString() {
                throw new RangeError("conversion");
              },
            } as unknown as string),
          ),
          Array.from(parent.childNodes, label),
        ]);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      observer.disconnect();
      window.close();
      other.close();
      return log;
    };
    expect(await run(JSDOM)).toEqual(await run(reference.JSDOM));
  });
});

describe("Node removal", () => {
  it("should remove last and middle children with observers, ranges and iterators like jsdom", () => {
    // Given: a list with a live range, a NodeIterator parked on a child and an observer
    // When: the last child, a middle child and the newest child go by removeChild, remove and replaceChild
    // Then: links, records, range boundaries and iterator results equal jsdom's
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor("<!doctype html><ul id=l></ul>");
      const { document } = window;
      const list = document.getElementById("l") as Node;
      for (let index = 0; index < 24; index++)
        list.appendChild(document.createTextNode(`${index}`));
      const range = document.createRange();
      range.setStart(list, 20);
      range.setEnd(list, 24);
      const iterator = document.createNodeIterator(list, window.NodeFilter.SHOW_TEXT);
      for (let index = 0; index < 23; index++) iterator.nextNode();
      const observer = new window.MutationObserver(() => undefined);
      observer.observe(list, { childList: true });
      const log: unknown[] = [];
      list.removeChild(list.lastChild as Node);
      (list.childNodes[10] as InstanceType<Window["Text"]>).remove();
      list.appendChild(document.createElement("i"));
      list.removeChild(list.lastChild as Node);
      list.replaceChild(document.createElement("b"), list.lastChild as Node);
      (list.lastChild as InstanceType<Window["Element"]>).remove();
      log.push(
        links(list),
        summary(observer.takeRecords()),
        [range.startOffset, range.endOffset, label(range.startContainer)],
        label(iterator.nextNode()),
        label(iterator.previousNode()),
      );
      observer.disconnect();
      window.close();
      return log;
    });
  });

  it("should agree with jsdom through a seeded sequence of insertions and removals", () => {
    // Given: a walked list in a document with an observed root
    // When: 600 seeded steps append, insert, remove (often the last child) and replace with strings
    // Then: every 50 steps the links and records equal jsdom's
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor("<!doctype html><div id=r></div>");
      const { document } = window;
      const root = document.getElementById("r") as InstanceType<Window["Element"]>;
      const observer = new window.MutationObserver(() => undefined);
      observer.observe(root, { childList: true, subtree: true });
      const next = random(0x5eed);
      const log: unknown[] = [];
      for (let step = 0; step < 600; step++) {
        const children = root.childNodes;
        const pick = () => children[next(children.length)] ?? null;
        switch (next(7)) {
          case 0:
            root.append(`t${step}`);
            break;
          case 1:
            root.appendChild(document.createElement(step % 2 ? "i" : "b"));
            break;
          case 2:
            root.insertBefore(document.createTextNode(`n${step}`), pick());
            break;
          case 3:
          case 4:
            if (root.lastChild) root.removeChild(root.lastChild);
            break;
          case 5:
            (pick() as InstanceType<Window["Element"]> | null)?.remove();
            break;
          default: {
            const old = pick();
            if (old) root.replaceChild(document.createComment(`c${step}`), old);
          }
        }
        if (step % 50 === 49) log.push(links(root), summary(observer.takeRecords()));
      }
      observer.disconnect();
      window.close();
      return log;
    });
  });
});

describe("Style source invalidation", () => {
  it("should update sheets of plain, prefixed and SVG style elements on child edits like jsdom", () => {
    // Given: style elements whose names end in "style" with and without a prefix, in HTML and SVG
    // When: their children are appended, removed and replaced
    // Then: sheet rules and computed colors equal jsdom's after each edit
    expectSameAsJsdom((Constructor) => {
      const { window } = new Constructor("<!doctype html><p id=p>x</p><svg id=s></svg>");
      const { document } = window;
      const p = document.getElementById("p") as InstanceType<Window["Element"]>;
      const styles = [
        document.createElement("style"),
        document.createElementNS(XHTML, "h:style"),
        document.createElementNS(SVG, "style"),
        document.createElementNS(XHTML, "nostyle"),
      ];
      document.head?.append(styles[0] as Node, styles[1] as Node, styles[3] as Node);
      (document.getElementById("s") as Node).appendChild(styles[2] as Node);
      const log: unknown[] = [];
      const read = () =>
        log.push([
          Array.from(document.styleSheets, (sheet) =>
            Array.from(sheet?.cssRules ?? [], (rule) => rule?.cssText),
          ),
          window.getComputedStyle(p).color,
        ]);
      read();
      for (const [index, style] of styles.entries()) {
        const text = document.createTextNode(`#p { color: rgb(${index}, 1, 2) }`);
        style.appendChild(text);
        read();
        style.append(" #p { color: rgb(9, 9, 9) }");
        read();
        style.removeChild(style.lastChild as Node);
        read();
        style.replaceChild(document.createTextNode("#p { color: rgb(7, 7, 7) }"), text);
        read();
        style.textContent = "";
        read();
      }
      window.close();
      return log;
    });
  });
});
