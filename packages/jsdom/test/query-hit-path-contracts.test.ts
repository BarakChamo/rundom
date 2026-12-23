// Runs the same query and mutation histories on RunDOM and the installed jsdom, so the shortcuts on
// the remembered-query hit path (the Window document's direct result slot, the early id holder, the
// dropped document get trap and the per-view collection handler) never answer stale or differently.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];
type Element = InstanceType<Window["Element"]>;
type ParentNode =
  | Document
  | InstanceType<Window["Element"]>
  | InstanceType<Window["DocumentFragment"]>;

const markup = `<!doctype html><body><ul id=u><li id=l1 class=a>one</li><li id=l2 class="a b"></li><li id=l3>three</li></ul><div id=d><p id=p1 class=b>text</p></div></body>`;
const quirksMarkup = markup.replace("<!doctype html>", "");
const xml = `<root><item id="x1" class="a"/><item id="x2"><Item/></item></root>`;

// Spellings differ only in whitespace or case, so each must be remembered under its own string.
// No class or id case variants: jsdom matches those without regard to case in a template's
// contents document (as in quirks mode) and RunDOM does not.
const selectors = [".a", " .a", ".a ", "li", "LI", "li.a", "#l1", "[id=l1]", "*", "p", ":empty"];
const xmlSelectors = ["item", "Item", ".a", "#x1", " item", "*"];

/** Labels nodes by first sight, so equal histories label equally in both implementations. */
function labeller(): (node: unknown) => unknown {
  const serials = new WeakMap<object, string>();
  let next = 0;
  return (node) => {
    if (node === null || node === undefined || typeof node !== "object") return node ?? null;
    let serial = serials.get(node);
    if (serial === undefined) {
      serial = `${String(Reflect.get(node, "nodeName"))}${next++}`;
      serials.set(node, serial);
    }
    return serial;
  };
}

const attempt = (run: () => unknown): unknown => {
  try {
    return run();
  } catch (error) {
    return `throws ${error instanceof Error ? error.name : String(error)}`;
  }
};

interface Scene {
  readonly window: Window;
  readonly document: Document;
  readonly roots: readonly ParentNode[];
  readonly label: (node: unknown) => unknown;
  readonly note: (value: unknown) => void;
  /** Every selector from every root, all matches then first match, labelled. */
  readonly read: (pool?: readonly string[]) => unknown;
}

function bodyOf(document: Document): Element {
  if (!document.body) throw new Error("Expected a body");
  return document.body;
}

/** Roots that share selector strings: the Window document, an element, a fragment, a template's
 * content, a shadow root, another document of the Window and another Window's document. */
function rootsOf(window: Window, foreign: Window): ParentNode[] {
  const { document } = window;
  const roots: ParentNode[] = [document];
  const list = document.getElementById("u");
  if (list) roots.push(list);
  if (document.documentElement?.namespaceURI !== "http://www.w3.org/1999/xhtml") {
    roots.push(document.documentElement as InstanceType<Window["Element"]>);
    return roots;
  }
  const fragment = document.createDocumentFragment();
  fragment.append(document.createRange().createContextualFragment(markup));
  const template = document.createElement("template");
  template.innerHTML = "<li id=l1 class=a></li><p></p>";
  const host = document.createElement("div");
  document.body?.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = "<li id=l1 class=a></li>";
  if (!(template instanceof window.HTMLTemplateElement)) throw new Error("Expected a template");
  const other = document.implementation.createHTMLDocument("other");
  bodyOf(other).innerHTML = "<ul><li id=l1 class=a></li></ul>";
  bodyOf(foreign.document).innerHTML = "<li id=l1 class=a></li><li class=a></li>";
  roots.push(fragment, template.content, shadow, other, foreign.document);
  return roots;
}

function trace(
  Constructor: typeof JSDOM,
  script: (scene: Scene) => void | Promise<void>,
  source = markup,
  options: { contentType?: string } = {},
): Promise<unknown[]> | unknown[] {
  const { window } = new Constructor(source, options);
  const foreign = new Constructor("<!doctype html><body></body>").window;
  const log: unknown[] = [];
  const label = labeller();
  const roots = rootsOf(window, foreign);
  const read = (pool: readonly string[] = selectors): unknown =>
    pool.map((selector) =>
      roots.map((root) => [
        attempt(() => Array.from(root.querySelectorAll(selector), label)),
        attempt(() => label(root.querySelector(selector))),
      ]),
    );
  const close = (): unknown[] => {
    foreign.close();
    window.close();
    return log;
  };
  const scene = {
    window,
    document: window.document,
    roots,
    label,
    note: (value: unknown) => void log.push(value),
    read,
  };
  const result = script(scene);
  return result instanceof Promise ? result.then(close) : close();
}

async function expectSameAsJsdom(
  script: (scene: Scene) => void | Promise<void>,
  source?: string,
  options?: { contentType?: string },
): Promise<void> {
  const ours = (await trace(JSDOM, script, source, options)) as unknown[];
  const theirs = (await trace(reference.JSDOM, script, source, options)) as unknown[];
  const first = ours.findIndex(
    (entry, index) => JSON.stringify(entry) !== JSON.stringify(theirs[index]),
  );
  expect(first === -1 ? null : [first, ours[first]]).toEqual(
    first === -1 ? null : [first, theirs[first]],
  );
  expect(ours.length).toBe(theirs.length);
}

/** Edits every root so a remembered result for any of them would go stale. */
function editRoots(scene: Scene, round: number): void {
  for (const root of scene.roots) {
    const owner = "createElement" in root ? root : (root.ownerDocument as Document);
    const item = owner.createElement("li");
    item.className = round % 2 ? "a" : "c";
    item.id = round % 3 ? "l1" : `n${round}`;
    const parent =
      root.nodeType === 9 ? ((root as Document).body ?? (root as Document).documentElement) : root;
    parent?.prepend(item);
  }
  scene.document.getElementById("l2")?.classList.toggle("a");
}

describe("remembered query results on the hit path", () => {
  it("should match jsdom when one selector string is asked from many roots in alternating order", async () => {
    // Given: seven roots across documents and Windows. When: every selector is asked from every
    // root, three rounds in alternating orders with edits between. Then: every answer matches.
    await expectSameAsJsdom((scene) => {
      for (let round = 0; round < 4; round++) {
        scene.note(scene.read());
        scene.note(scene.read([...selectors].reverse()));
        editRoots(scene, round);
      }
    });
  });

  it("should keep held NodeLists static and hand out a fresh view per call", async () => {
    // Given: lists held from repeated identical queries. When: the tree changes. Then: each held
    // list keeps its members, each call returns a new object, and indexed reflection matches jsdom.
    await expectSameAsJsdom((scene) => {
      const { document, label, note } = scene;
      for (const selector of ["li", ".a", "#l1"]) {
        const first = document.querySelectorAll(selector);
        const second = document.querySelectorAll(selector);
        note([first === second, document.querySelector(selector) === first[0]]);
        document.getElementById("u")?.append(document.createElement("li"));
        document.getElementById("l1")?.remove();
        const third = document.querySelectorAll(selector);
        note([
          Array.from(first, label),
          Array.from(third, label),
          first.length,
          label(first.item(0)),
          label(first[0]),
          first[99],
          Object.keys(first),
          "0" in first,
          Reflect.ownKeys(first).map(String),
          attempt(() => {
            const descriptor = Object.getOwnPropertyDescriptor(first, "0");
            return descriptor && { ...descriptor, value: label(descriptor.value) };
          }),
          Reflect.deleteProperty(first, "0"),
          Reflect.defineProperty(first, "0", { value: 1 }),
          Reflect.set(first, "0", 1),
          Reflect.preventExtensions(first),
          Array.from(first.keys()),
          (() => {
            const seen: unknown[] = [];
            first.forEach((node, index) => seen.push([label(node), index]));
            return seen;
          })(),
        ]);
      }
    });
  });

  it("should match jsdom for queries inside MutationObserver callbacks", async () => {
    // Given: an observer that queries in its callback. When: edits run and the callback is
    // delivered. Then: what the callback sees equals jsdom's.
    await expectSameAsJsdom(async (scene) => {
      const { window, document, label, note } = scene;
      const observer = new window.MutationObserver(() => {
        note(["observer", scene.read(["li", ".a", "#l1"])]);
        note(["id", label(document.getElementById("l1"))]);
      });
      observer.observe(bodyOf(document), {
        subtree: true,
        childList: true,
        attributes: true,
      });
      for (let round = 0; round < 3; round++) {
        note(scene.read(["li", ".a"]));
        editRoots(scene, round);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      observer.disconnect();
    });
  });

  it("should match jsdom for queries inside custom element reactions", async () => {
    // Given: a custom element whose reactions query the document. When: it is inserted, edited and
    // removed. Then: every reaction's answers equal jsdom's.
    await expectSameAsJsdom((scene) => {
      const { window, document, label, note } = scene;
      const ask = (where: string): void =>
        note([where, scene.read(["li", ".a", "x-q"]), label(document.getElementById("l1"))]);
      class Probe extends window.HTMLElement {
        static observedAttributes = ["class"];
        connectedCallback(): void {
          ask("connected");
        }
        disconnectedCallback(): void {
          ask("disconnected");
        }
        attributeChangedCallback(): void {
          ask("attribute");
        }
      }
      window.customElements.define("x-q", Probe);
      for (let round = 0; round < 3; round++) {
        ask("before");
        const probe = document.createElement("x-q");
        document.getElementById("u")?.append(probe);
        probe.className = "a";
        probe.id = "l1";
        ask("inserted");
        probe.remove();
      }
    });
  });

  it("should match jsdom in a quirks-mode document", async () => {
    // Quirks mode: jsdom matches ids and classes without regard to case and RunDOM does not, so the
    // pool here keeps exact-case id and class selectors.
    await expectSameAsJsdom((scene) => {
      const pool = [".a", " .a", "li", "LI", "#l1", "[id=l1]", "*"];
      for (let round = 0; round < 3; round++) {
        scene.note([scene.document.compatMode, scene.read(pool)]);
        editRoots(scene, round);
      }
    }, quirksMarkup);
  });

  it("should match jsdom in an XML document", async () => {
    // Given: an XML document, where names keep their case. When: items are added and renamed.
    // Then: remembered answers from the document and its root element match.
    await expectSameAsJsdom(
      (scene) => {
        const { document } = scene;
        for (let round = 0; round < 3; round++) {
          scene.note(scene.read(xmlSelectors));
          const item = document.createElementNS(null, round % 2 ? "Item" : "item");
          item.setAttribute("id", "x1");
          item.setAttribute("class", "a");
          document.documentElement?.prepend(item);
          document.getElementById("x2")?.setAttribute("class", "a");
        }
      },
      xml,
      { contentType: "application/xml" },
    );
  });
});

describe("Document.getElementById on the remembered holder", () => {
  it("should match jsdom when an early holder is removed, moved, renamed or preceded", async () => {
    // Given: lookups past the first few, answered from the early holder. When: it is removed,
    // reinserted, renamed, or another element with its id goes before it. Then: lookups match.
    await expectSameAsJsdom(({ document, label, note }) => {
      const look = (): void =>
        note(["l1", "l3", "absent"].map((id) => label(document.getElementById(id))));
      for (let index = 0; index < 6; index++) look();
      const holder = document.getElementById("l1");
      holder?.remove();
      look();
      if (holder) document.getElementById("d")?.append(holder);
      look();
      if (holder) holder.id = "renamed";
      look();
      if (holder) holder.id = "l1";
      look();
      const earlier = document.createElement("p");
      earlier.id = "l1";
      document.body?.prepend(earlier);
      look();
      document.body?.replaceChildren();
      look();
    });
  });

  it("should match jsdom when only one id is looked up, so every lookup uses the early holder", async () => {
    // Given: one id looked up past the first few, so no full index is built. When: its holder is
    // removed, reinserted, renamed, preceded by another holder or its parent is emptied.
    // Then: every lookup matches jsdom.
    await expectSameAsJsdom(({ document, label, note }) => {
      const look = (): void => note(label(document.getElementById("l3")));
      const edits: (() => void)[] = [
        () => document.getElementById("l3")?.remove(),
        () => document.getElementById("u")?.insertAdjacentHTML("beforeend", "<li id=l3></li>"),
        () => {
          const holder = document.getElementById("l3");
          if (holder) holder.id = "x";
        },
        () => document.querySelector("#x")?.setAttribute("id", "l3"),
        () => document.body?.insertAdjacentHTML("afterbegin", "<p id=l3></p>"),
        () => document.body?.firstElementChild?.remove(),
        () => document.getElementById("u")?.replaceChildren(),
        () =>
          document
            .getElementById("d")
            ?.append(Object.assign(document.createElement("i"), { id: "l3" })),
        () => (document.body ? (document.body.innerHTML = "<b id=l3></b>") : undefined),
      ];
      for (let index = 0; index < 5; index++) look();
      for (const edit of edits) {
        edit();
        look();
        look();
      }
    });
  });
});

describe("document named properties after the index is found empty", () => {
  it("should match jsdom when named elements appear and leave after empty reads", async () => {
    // Given: a document with no named elements, read so its index is known empty. When: forms,
    // images and objects with names and ids come and go. Then: named reads, `in`, descriptors and
    // overridden built-ins match jsdom, in the Window's document and another of its documents.
    await expectSameAsJsdom(({ window, document, label, note }) => {
      const other = document.implementation.createHTMLDocument("other");
      for (const target of [document, other]) {
        const body = bodyOf(target);
        const look = (): void =>
          note(
            ["f", "getElementById", "o", "n", "i", "title"].map((key) => [
              key,
              typeof Reflect.get(target, key),
              label(typeof Reflect.get(target, key) === "object" ? Reflect.get(target, key) : null),
              key in target,
              Boolean(Object.getOwnPropertyDescriptor(target, key)),
            ]),
          );
        look();
        look();
        body.insertAdjacentHTML("beforeend", "<form name=f></form>");
        look();
        body.insertAdjacentHTML("beforeend", "<img name=getElementById>");
        look();
        body.lastElementChild?.remove();
        look();
        body.insertAdjacentHTML("beforeend", "<object id=o></object><img id=i name=n>");
        look();
        body.querySelector("form")?.setAttribute("name", "g");
        look();
        body.replaceChildren();
        look();
        look();
      }
      note(typeof window.document.getElementById);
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

describe("hit-path shortcuts under random histories", () => {
  it("should match jsdom after every one of 1,500 random steps", async () => {
    // Given: seven roots and held lists. When: random queries, id lookups, named reads and edits
    // interleave. Then: every answer, including every held list re-read, equals jsdom's.
    await expectSameAsJsdom(({ window, document, roots, label, note }) => {
      // A named element may shadow the method, as in jsdom, so the lookup goes through the prototype.
      const byId = (id: string): unknown =>
        window.Document.prototype.getElementById.call(document, id);
      const next = random(0x51a7);
      const ids = ["l1", "l2", "l3", "p1", "n0", "absent"];
      const held: { list: ArrayLike<unknown>; members: unknown[] }[] = [];
      for (let step = 0; step < 1_500; step++) {
        const root = roots[next(roots.length)] as ParentNode;
        const selector = selectors[next(selectors.length)] as string;
        const choice = next(8);
        if (choice < 3) {
          const list = root.querySelectorAll(selector);
          const members = Array.from(list, label);
          if (held.length < 16) held.push({ list, members });
          note([step, members, label(root.querySelector(selector))]);
        } else if (choice === 3) {
          note([step, label(byId(ids[next(ids.length)] as string))]);
        } else if (choice === 4) {
          note([step, typeof Reflect.get(document, next(2) ? "f" : "getElementById")]);
        } else {
          const all = document.querySelectorAll("li, p, form, img");
          const target = all[next(all.length || 1)];
          const edit = next(6);
          if (!target) document.body?.insertAdjacentHTML("beforeend", "<li id=l1 class=a></li>");
          else if (edit === 0) target.remove();
          else if (edit === 1) target.id = ids[next(ids.length)] as string;
          else if (edit === 2) target.classList.toggle("a");
          else if (edit === 3) target.setAttribute("name", next(2) ? "f" : "getElementById");
          else if (edit === 4)
            document.body?.insertAdjacentHTML(
              "afterbegin",
              next(2) ? "<form name=f></form>" : "<li class=a></li>",
            );
          else target.textContent = next(2) ? "" : "t";
        }
        const sample = held[next(held.length || 1)];
        if (sample)
          note([
            step,
            JSON.stringify(Array.from(sample.list, label)) === JSON.stringify(sample.members),
          ]);
      }
    });
  }, 120_000);
});
