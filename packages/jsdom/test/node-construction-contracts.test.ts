// Runs the same scripts on RunDOM and the installed jsdom, so cheaper node and wrapper construction cannot change identity, expandos, constructors, custom element order or argument conversion.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM; VirtualConsole: typeof VirtualConsole } = require("jsdom");

const markup = `<!doctype html><body><main id=m><p id=a class=k>one<b>two</b>three</p><!--c--><p id=b>four</p><svg id=s><rect id=r /></svg><input id=i></main></body>`;

/** Helpers every script sees: a log, a prototype-chain name and a thrown error's name. */
const prelude = `
  const log = [];
  const note = (...values) => log.push(values);
  const chain = (object) => {
    const names = [];
    for (let proto = Object.getPrototypeOf(object); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto))
      names.push(Object.getOwnPropertyDescriptor(proto, "constructor")?.value?.name ?? "?");
    return names.join(">");
  };
  const describeNode = (node) => [node.nodeName, node.constructor.name, Object.prototype.toString.call(node), chain(node), node.ownerDocument === document, node.parentNode === null];
  const thrown = (run) => { try { const value = run(); return ["ok", value && typeof value === "object" ? describeNode(value) : value]; } catch (error) { return [error.name]; } };
`;

/** Evaluates one script in a fresh Window of each implementation and returns both results. */
async function compare(body: string, async = false): Promise<{ ours: unknown; theirs: unknown }> {
  const run = async (Implementation: {
    JSDOM: typeof JSDOM;
    VirtualConsole: typeof VirtualConsole;
  }) => {
    const dom = new Implementation.JSDOM(markup, {
      runScripts: "outside-only",
      virtualConsole: new Implementation.VirtualConsole(),
    });
    try {
      const source = async
        ? `(async () => { ${prelude} ${body}; return log; })()`
        : `(() => { ${prelude} ${body}; return log; })()`;
      return JSON.parse(JSON.stringify(await dom.window.eval(source))) as unknown;
    } finally {
      dom.window.close();
    }
  };
  return { ours: await run({ JSDOM, VirtualConsole }), theirs: await run(reference) };
}

async function expectSameAsJsdom(body: string, async = false): Promise<unknown> {
  const { ours, theirs } = await compare(body, async);
  expect(ours).toEqual(theirs);
  return ours;
}

/** Each route reaches one node twice: the second reach must be the same object carrying the first one's expando. */
const routes: Readonly<Record<string, string>> = {
  parser: `const first = document.getElementById("a"); const second = document.querySelector("#a");`,
  "text by traversal": `const first = document.getElementById("a").firstChild; const second = document.getElementById("a").childNodes[0];`,
  "comment by sibling": `const first = document.getElementById("a").nextSibling; const second = document.getElementById("b").previousSibling;`,
  "element child": `const first = document.getElementById("m").firstElementChild; const second = document.getElementById("m").children[0];`,
  "parent and last child": `const first = document.querySelector("b").parentNode; const second = document.getElementById("m").firstChild;`,
  "last child": `const first = document.getElementById("a").lastChild; const second = document.querySelector("b").nextSibling;`,
  collections: `const first = document.getElementsByTagName("p")[1]; const second = document.querySelectorAll("p").item(1);`,
  "live collection item": `const list = document.getElementsByClassName("k"); const first = list[0]; const second = document.getElementById("m").children.namedItem("a");`,
  svg: `const first = document.getElementById("r"); const second = document.getElementById("s").firstChild;`,
  innerHTML: `const host = document.getElementById("b"); host.innerHTML = "<i>x</i>y<!--z-->"; const first = host.firstChild; const second = host.childNodes[0];`,
  "innerHTML text": `const host = document.getElementById("b"); host.innerHTML = "<i>x</i>y"; const first = host.lastChild; const second = host.firstChild.nextSibling;`,
  "deep clone": `const clone = document.getElementById("a").cloneNode(true); const first = clone.childNodes[1]; const second = clone.querySelector("b");`,
  "deep clone text": `const clone = document.getElementById("a").cloneNode(true); const first = clone.firstChild; const second = clone.childNodes[0];`,
  "import from parsed document": `const other = new DOMParser().parseFromString("<p><em>e</em>t</p>", "text/html"); const copy = document.importNode(other.body.firstChild, true); const first = copy.firstChild; const second = copy.children[0];`,
  adopt: `const other = document.implementation.createHTMLDocument(); const first = other.createElement("span"); other.body.append(first); first.mark = 1; document.adoptNode(first); const second = first; document.body.append(first);`,
  "event target": `const target = document.createTextNode("t"); document.body.append(target); let second; document.body.addEventListener("x", (event) => { second = event.target; }); const first = target; first.dispatchEvent(new Event("x", { bubbles: true }));`,
  "composed path": `const node = document.getElementById("b"); let second; node.addEventListener("x", (event) => { second = event.composedPath()[0]; }); const first = node; first.dispatchEvent(new Event("x"));`,
  "range container": `const text = document.getElementById("a").firstChild; const range = document.createRange(); range.setStart(text, 1); range.setEnd(document.querySelector("b").firstChild, 1); const first = range.startContainer; const second = text;`,
  "range ancestor": `const range = document.createRange(); range.setStart(document.getElementById("a").firstChild, 0); range.setEnd(document.querySelector("b").firstChild, 1); const first = range.commonAncestorContainer; const second = document.getElementById("a");`,
  "tree walker": `const walker = document.createTreeWalker(document.getElementById("a"), NodeFilter.SHOW_TEXT); walker.nextNode(); const first = walker.nextNode(); const second = document.querySelector("b").firstChild;`,
  "node iterator": `const iterator = document.createNodeIterator(document.getElementById("m"), NodeFilter.SHOW_COMMENT); const first = iterator.nextNode(); const second = document.getElementById("a").nextSibling;`,
  "fresh text appended": `const first = document.createTextNode("f"); document.getElementById("b").append(first); const second = document.getElementById("b").lastChild;`,
  "string argument": `document.getElementById("b").append("s"); const first = document.getElementById("b").lastChild; const second = document.getElementById("b").childNodes[1];`,
  "split text": `const text = document.getElementById("b").firstChild; const first = text.splitText(2); const second = text.nextSibling;`,
  "data write": `const first = document.getElementById("b").firstChild; first.mark = 1; first.data = "changed"; const second = document.getElementById("b").firstChild;`,
};

describe("Node wrapper identity", () => {
  it.each(Object.keys(routes))(
    "should keep one wrapper and its expandos via %s like jsdom",
    async (name) => {
      // Given: a node reached once and marked. When: the route reaches it again. Then: same object, same expando.
      const log = await expectSameAsJsdom(`
      ${routes[name]}
      first.mark ??= 1;
      note(first === second, second.mark, describeNode(second));
    `);
      expect(log).toEqual([[true, 1, expect.any(Array)]]);
    },
  );

  it("should keep expandos on nodes nobody holds through allocation pressure like jsdom", async () => {
    // Given: marked nodes reached only through the tree.
    // When: many nodes are created and dropped. Then: reaching them again finds the marks.
    const log = await expectSameAsJsdom(`
      const host = document.getElementById("b");
      host.innerHTML = "<i>1</i>2<!--3-->";
      for (const node of host.childNodes) node.mark = node.nodeName;
      document.getElementById("a").firstChild.mark = "held";
      for (let round = 0; round < 40; round++) {
        const drop = [];
        for (let index = 0; index < 500; index++) drop.push(document.createElement("div"), document.createTextNode("x"));
        host.append(document.createElement("span"));
        host.lastChild.remove();
      }
      note([...host.childNodes].map((node) => node.mark), document.getElementById("a").firstChild.mark);
    `);
    expect(log).toEqual([[["I", "#text", "#comment"], "held"]]);
  });

  it("should replace the only text child on every textContent write like jsdom", async () => {
    // Given: an element whose only child is a held Text node.
    // When: textContent is written, also with the same value. Then: a new node each time, the old one detached.
    await expectSameAsJsdom(
      `
      const host = document.getElementById("b");
      const records = [];
      new MutationObserver((list) => records.push(...list)).observe(host, { childList: true, characterData: true, subtree: true });
      const held = host.firstChild;
      held.mark = 1;
      host.textContent = "four";
      const second = host.firstChild;
      host.textContent = "four";
      note(held === second, held.parentNode, held.data, held.mark, second === host.firstChild, host.firstChild.data);
      host.textContent = "";
      note(host.firstChild, second.parentNode);
      await new Promise((resolve) => setTimeout(resolve, 0));
      note(records.length, records.map((record) => [record.type, record.addedNodes.length, record.removedNodes.length]));
      note(records[0].removedNodes[0] === held, records[0].addedNodes[0] === second, records[1].removedNodes[0] === second, records[0].removedNodes[0].mark);
    `,
      true,
    );
  });
});

describe("Node direct constructors", () => {
  it("should construct, brand and convert like jsdom", async () => {
    // Given: every direct node constructor and conversion edge. When: called. Then: same results.
    await expectSameAsJsdom(`
      for (const run of [
        () => new Text(), () => new Text("a"), () => new Text(undefined), () => new Text(null), () => new Text(5),
        () => new Text(Symbol()), () => Text("a"), () => new Comment(), () => new Comment("c"), () => new Comment(Symbol()),
        () => Comment("c"), () => new DocumentFragment(), () => DocumentFragment(), () => new CharacterData(), () => new Node(),
        () => new Element(), () => new HTMLElement(), () => new HTMLDivElement(),
        () => document.createTextNode(Symbol()), () => document.createComment(Symbol()), () => document.createElement(Symbol()),
        () => document.createTextNode(), () => document.createTextNode({ toString: () => "o" }).data,
      ]) note(thrown(run));
      class Sub extends Text { constructor() { super("sub"); this.extra = 1; } }
      const sub = new Sub();
      note(sub instanceof Sub, sub instanceof Text, sub.constructor === Sub, sub.data, sub.extra, chain(sub));
      const text = new Text("t");
      note(text instanceof Node, text instanceof EventTarget, text instanceof CharacterData, text.constructor === Text, Object.getPrototypeOf(text) === Text.prototype);
      const fragment = new DocumentFragment();
      fragment.append(text);
      note(fragment.firstChild === text, text.parentNode === fragment, Object.keys(text), Object.getOwnPropertyNames(text));
    `);
  });

  it("should create every element kind and reject bad names like jsdom", async () => {
    // Given: names in mixed case across HTML, XML and XHTML documents, interleaved so a repeated name follows each kind.
    // When: createElement and createElementNS run. Then: names, namespaces, interfaces and errors match.
    await expectSameAsJsdom(`
      const xml = document.implementation.createDocument(null, "r");
      const xhtml = document.implementation.createDocument("http://www.w3.org/1999/xhtml", "html");
      const html = document.implementation.createHTMLDocument();
      const names = ["div", "DIV", "Div", "div", "span", "p", "input", "INPUT", "x-el", "X-El", "svg", "math", "template", "h1", "td", "foo:bar", "a1", "élément", "", "1a", " a", "a b", "<a", "div", "Div"];
      for (const owner of [document, xml, xhtml, html, document, xml])
        for (const name of names) {
          const result = thrown(() => owner.createElement(name));
          let element;
          try { element = owner.createElement(name); } catch {}
          note(name, result, element && [element.tagName, element.localName, element.namespaceURI, element.ownerDocument === owner]);
        }
      // The same name in an XML document and then an HTML one: XML keeps the case, HTML lowers it.
      for (const name of names)
        for (const owner of [xml, document, xml, html, xhtml, document])
          note(name, thrown(() => owner.createElement(name).localName));
      for (const [namespace, name] of [["http://www.w3.org/2000/svg", "rect"], ["http://www.w3.org/2000/svg", "svg"], ["http://www.w3.org/2000/svg", "s:g"], ["http://www.w3.org/1999/xhtml", "div"], ["http://www.w3.org/1999/xhtml", "DIV"], [null, "x"], [null, "x:y"], ["urn:x", "x:y"], ["http://www.w3.org/1998/Math/MathML", "mi"], ["urn:x", "1x"], [undefined, "xmlns"], ["http://www.w3.org/2000/xmlns/", "xmlns"]])
        for (const owner of [document, xml]) {
          const result = thrown(() => owner.createElementNS(namespace, name));
          let element;
          try { element = owner.createElementNS(namespace, name); } catch {}
          note(namespace, name, result, element && [element.tagName, element.localName, element.prefix, element.namespaceURI]);
        }
      for (const owner of [document, xml, html]) {
        for (const make of [() => owner.createTextNode("t"), () => owner.createComment("c"), () => owner.createDocumentFragment()]) {
          const node = make();
          note(describeNode(node), node.ownerDocument === owner);
        }
      }
    `);
  });
});

/** Defines custom elements whose callbacks log, so construction and upgrade order can be compared. */
const definitions = `
  const order = [];
  const state = (element) => [element.localName, element.isConnected, element.parentNode === null, element.attributes.length, element.childNodes.length];
  class XA extends HTMLElement {
    static observedAttributes = ["data-x"];
    constructor() { super(); order.push(["construct", ...state(this)]); }
    connectedCallback() { order.push(["connected", this.id]); }
    disconnectedCallback() { order.push(["disconnected", this.id]); }
    adoptedCallback() { order.push(["adopted", this.id]); }
    attributeChangedCallback(name, before, after) { order.push(["attribute", name, before, after]); }
  }
  class XThrow extends HTMLElement { constructor() { super(); order.push(["throwing"]); throw new Error("boom"); } }
  class XChild extends HTMLElement { constructor() { super(); this.append("child"); } }
  class XOther extends HTMLElement { constructor() { super(); return document.createElement("x-a"); } }
  class XB extends HTMLButtonElement { constructor() { super(); order.push(["builtin", this.localName, this.getAttribute("is")]); } }
  window.addEventListener("error", (event) => order.push(["error", event.error?.name]));
`;

/** Every route that can create a custom element; each logs the result's interface. */
const customRoutes: Readonly<Record<string, string>> = {
  createElement: `const made = document.createElement("x-a");`,
  "createElement uppercase": `const made = document.createElement("X-A");`,
  createElementNS: `const made = document.createElementNS("http://www.w3.org/1999/xhtml", "x-a");`,
  constructor: `const made = new XA();`,
  "connected innerHTML": `document.body.innerHTML = '<x-a id=n data-x=1><x-a id=m></x-a></x-a>'; const made = document.body.firstChild;`,
  "detached innerHTML": `const host = document.createElement("div"); host.innerHTML = '<x-a id=n data-x=1></x-a>'; const made = host.firstChild; order.push(["before connect"]); document.body.append(host);`,
  "template content": `const host = document.createElement("template"); host.innerHTML = '<x-a id=t></x-a>'; const made = host.content.firstChild; order.push(["cloning"]); document.body.append(host.content.cloneNode(true));`,
  cloneNode: `const source = new XA(); source.setAttribute("data-x", "2"); order.push(["cloning"]); const made = source.cloneNode(true);`,
  importNode: `const other = new DOMParser().parseFromString('<x-a id=p data-x=3></x-a>', "text/html"); const made = document.importNode(other.body.firstChild, true);`,
  "parsed document": `const made = new DOMParser().parseFromString('<x-a id=p></x-a>', "text/html").body.firstChild;`,
  "other document": `const other = document.implementation.createHTMLDocument(); const made = other.createElement("x-a"); order.push(["adopting"]); document.body.append(made);`,
  insertAdjacentHTML: `document.body.insertAdjacentHTML("beforeend", '<x-a id=q data-x=4></x-a>'); const made = document.body.lastChild;`,
  "throwing constructor": `const made = document.createElement("x-throw");`,
  "throwing parse": `document.body.innerHTML = '<x-throw id=z></x-throw>'; const made = document.body.firstChild;`,
  "constructor adds a child": `const made = document.createElement("x-child");`,
  "constructor returns another element": `const made = document.createElement("x-other");`,
  "customized built-in": `const made = document.createElement("button", { is: "x-b" });`,
  "customized built-in by string option": `const made = document.createElement("button", "x-b");`,
  "customized built-in mismatched tag": `const made = document.createElement("div", { is: "x-b" });`,
  "customized built-in parsed": `document.body.innerHTML = '<button is=x-b id=w></button>'; const made = document.body.firstChild;`,
  "undefined is value": `const made = document.createElement("button", { is: "x-none" });`,
};

describe("Custom element construction", () => {
  it.each(Object.keys(customRoutes))("should construct via %s in jsdom's order", async (name) => {
    // Given: logged definitions. When: the route creates an element. Then: same callbacks, order and interface.
    await expectSameAsJsdom(
      `
      ${definitions}
      for (const [tag, constructor, options] of [["x-a", XA], ["x-throw", XThrow], ["x-child", XChild], ["x-other", XOther], ["x-b", XB, { extends: "button" }]])
        customElements.define(tag, constructor, options);
      ${customRoutes[name]}
      await Promise.resolve();
      note(order, describeNode(made), made instanceof HTMLUnknownElement, made instanceof XA, made instanceof XB, made.outerHTML);
    `,
      true,
    );
  });

  it("should upgrade elements created before definition in jsdom's order", async () => {
    // Given: custom elements created connected, detached and inside a template before define.
    // When: the definition arrives, then the detached one connects. Then: same upgrade order and identity.
    await expectSameAsJsdom(`
      ${definitions}
      const connected = document.createElement("x-a");
      connected.id = "c";
      document.body.append(connected);
      const detached = document.createElement("x-a");
      detached.id = "d";
      const parsed = document.body.appendChild(document.createElement("div"));
      parsed.innerHTML = '<x-a id=e data-x=5></x-a>';
      const inner = parsed.firstChild;
      inner.mark = 1;
      order.push(["define"]);
      customElements.define("x-a", XA);
      note(connected instanceof XA, detached instanceof XA, inner instanceof XA, inner === parsed.firstChild, inner.mark);
      document.body.append(detached);
      customElements.upgrade(detached);
      note(order, detached instanceof XA, describeNode(detached));
    `);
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

const tags = ["div", "span", "p", "input", "x-a", "svg", "b"];

/** One random step as script source, over a pool of held nodes; it logs identity and structure. */
function randomStep(next: (limit: number) => number): string {
  const pick = `pool[${next(64)} % pool.length]`;
  const other = `pool[${next(64)} % pool.length]`;
  switch (next(12)) {
    case 0:
      return `pool.push(document.createElement(${JSON.stringify(tags[next(tags.length)])}));`;
    case 1:
      return `pool.push(document.createTextNode("t${next(9)}"));`;
    case 2:
      return `pool.push(document.createComment("c${next(9)}"));`;
    case 3:
      return `try { ${pick}.appendChild(${other}); note("append", true); } catch (error) { note("append", error.name); }`;
    case 4:
      return `{ const node = ${pick}; if (node.nodeType === 1) { node.textContent = "w${next(4)}"; pool.push(node.firstChild); } }`;
    case 5:
      return `{ const node = ${pick}; if (node.nodeType !== 1) node.data = "d${next(4)}"; }`;
    case 6:
      return `${pick}.remove?.();`;
    case 7:
      return `{ const node = ${pick}; if (node.nodeType === 1) { node.innerHTML = "<i>h</i>${next(3)}<!--x-->"; pool.push(...node.childNodes); } }`;
    case 8:
      return `{ const node = ${pick}; pool.push(node.cloneNode(true)); }`;
    case 9:
      // Allocation pressure: many nodes created and dropped.
      return `for (let index = 0; index < 300; index++) document.createElement("div").append("x");`;
    case 10:
      return `{ const node = ${pick}; node.mark ??= "m" + pool.indexOf(node); }`;
    default:
      return `{ const node = ${pick}; const parent = node.parentNode; note("reach", parent ? [...parent.childNodes].includes(node) && parent.childNodes[[...parent.childNodes].indexOf(node)] === node : null, node.mark ?? null); }`;
  }
}

describe("Node construction seeded steps", () => {
  it.each([1, 2, 3, 4, 5, 6])("should match jsdom over random steps with seed %i", async (seed) => {
    // Given: a pool of held nodes. When: random creation, insertion, writes, removal and pressure run.
    // Then: every identity check, expando and the final structure match jsdom.
    const next = random(seed);
    const steps = Array.from({ length: 160 }, () => randomStep(next)).join("\n");
    await expectSameAsJsdom(`
      customElements.define("x-a", class extends HTMLElement {});
      const pool = [document.body, document.getElementById("a"), document.getElementById("b").firstChild];
      ${steps}
      const roots = new Set(pool.map((node) => { let root = node; while (root.parentNode) root = root.parentNode; return root; }));
      for (const node of pool) {
        const parent = node.parentNode;
        note(node.nodeName, node.mark ?? null, parent ? parent.childNodes[[...parent.childNodes].indexOf(node)] === node : null);
      }
      note(roots.size, document.documentElement.outerHTML);
    `);
  });
});
