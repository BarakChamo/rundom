// Structure changes shared by the differential lookup tests: every way a node enters, leaves or
// moves between trees, so incremental id and query indices are compared with jsdom after each kind.
import type { JSDOM } from "@run-dom/jsdom";

type Window = JSDOM["window"];
type Document = Window["document"];
type Element = InstanceType<Window["Element"]>;
type Node = InstanceType<Window["Node"]>;
type ParentNode = Document | Element | InstanceType<Window["DocumentFragment"]>;

export interface StructureScene {
  /** The queried document. */
  readonly document: Document;
  /** Another document of the same Window. */
  readonly other: Document;
  /** Another Window's document. */
  readonly foreign: Document;
}

export interface StructurePool {
  /** Markup inserted by HTML-parsing routes. */
  readonly snippets: readonly string[];
  /** Gives a newly created element the attributes the test reads. */
  readonly decorate: (element: Element, next: (limit: number) => number) => void;
}

const tags = ["li", "p", "span", "div"];

/** Every element under `root` in tree order, read through sibling pointers rather than queries. */
export function elementsWithin(root: ParentNode): Element[] {
  const found: Element[] = [];
  const visit = (node: ParentNode): void => {
    for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
      found.push(child);
      visit(child);
    }
  };
  visit(root);
  return found;
}

/** The structure change kinds, by name, each applied to `target` with a random choice source. */
export function structureChanges(
  scene: StructureScene,
  pool: StructurePool,
): Record<string, (target: Element, next: (limit: number) => number) => void> {
  const pick = <T>(items: readonly T[], next: (limit: number) => number): T => {
    const item = items[next(items.length)];
    if (item === undefined) throw new Error("Expected a non-empty choice");
    return item;
  };
  const create = (document: Document, next: (limit: number) => number): Element => {
    const element = document.createElement(pick(tags, next));
    pool.decorate(element, next);
    return element;
  };
  const body = (document: Document): Element => {
    if (!document.body) throw new Error("Expected a body");
    return document.body;
  };
  const owner = (target: Node): Document => target.ownerDocument ?? scene.document;
  const parentOf = (target: Element): Element => {
    const parent = target.parentElement;
    if (!parent) throw new Error("Expected a parent element");
    return parent;
  };
  /** A range over `target` and up to two following siblings. */
  const siblingRange = (target: Element, next: (limit: number) => number) => {
    const range = owner(target).createRange();
    range.setStartBefore(target);
    let last: Element = target;
    for (let count = next(3); count > 0 && last.nextElementSibling; count--)
      last = last.nextElementSibling;
    range.setEndAfter(last);
    return range;
  };
  const anyParent = (target: Element, next: (limit: number) => number): Element => {
    const bodies = [scene.document, scene.document, scene.other, scene.foreign].map(body);
    const parent = pick(elementsWithin(pick(bodies, next)), next);
    return parent && !target.contains(parent) ? parent : pick(bodies, next);
  };
  return {
    append: (target, next) => target.append(create(owner(target), next)),
    prepend: (target, next) => target.prepend(create(owner(target), next)),
    "insert before": (target, next) => target.before(create(owner(target), next)),
    "insert after": (target, next) => target.after(create(owner(target), next)),
    remove: (target) => target.remove(),
    "move within parent": (target, next) => {
      const parent = parentOf(target);
      parent.insertBefore(target, next(2) ? parent.firstChild : null);
    },
    "move across parents": (target, next) => {
      const parent = anyParent(target, next);
      parent.insertBefore(target, parent.childNodes[next(parent.childNodes.length + 1)] ?? null);
    },
    replaceChildren: (target, next) => {
      const kept = Array.from(target.children)
        .reverse()
        .slice(0, 3)
        .filter((child): child is Element => child !== undefined);
      target.replaceChildren(...kept, create(owner(target), next));
    },
    replaceWith: (target, next) => target.replaceWith(create(owner(target), next)),
    innerHTML: (target, next) => {
      target.innerHTML = pick(pool.snippets, next);
    },
    outerHTML: (target, next) => {
      target.outerHTML = pick(pool.snippets, next);
    },
    insertAdjacentHTML: (target, next) =>
      target.insertAdjacentHTML(
        pick(["beforebegin", "afterbegin", "beforeend", "afterend"] as const, next),
        pick(pool.snippets, next),
      ),
    "Range deleteContents": (target, next) => siblingRange(target, next).deleteContents(),
    "Range extractContents": (target, next) =>
      anyParent(target, next).append(siblingRange(target, next).extractContents()),
    "Range insertNode": (target, next) => {
      const range = owner(target).createRange();
      range.setStart(target, next(target.childNodes.length + 1));
      range.insertNode(create(owner(target), next));
    },
    "Range surroundContents": (target, next) => {
      const range = owner(target).createRange();
      range.selectNode(target);
      range.surroundContents(create(owner(target), next));
    },
    normalize: (target) => {
      const document = owner(target);
      target.append(document.createTextNode("a"), document.createTextNode(""));
      target.prepend(document.createTextNode("b"), document.createTextNode("c"));
      parentOf(target).normalize();
    },
    "text edit": (target, next) => {
      target.textContent = pick(["", "t"], next);
    },
    "adoptNode out and back": (target, next) => {
      body(scene.other).append(scene.other.adoptNode(target));
      if (next(2)) parentOf(target).before(scene.document.adoptNode(target));
    },
    "adoptNode from another Window": (target, next) => {
      const foreign = create(scene.foreign, next);
      body(scene.foreign).append(foreign);
      target.append(owner(target).adoptNode(foreign));
    },
    "importNode deep": (target, next) =>
      anyParent(target, next).append(owner(target).importNode(target, true)),
    "move from another Window": (target, next) => {
      const foreign = pick(elementsWithin(body(scene.foreign)), next);
      if (!foreign.contains(target)) target.after(foreign);
    },
    fragment: (target, next) => {
      const fragment = owner(target).createDocumentFragment();
      fragment.append(create(owner(target), next), create(owner(target), next));
      if (next(2)) fragment.append(target);
      body(scene.document).insertBefore(fragment, body(scene.document).firstChild);
    },
    "template content": (target, next) => {
      const template = owner(target).createElement("template");
      if (!("content" in template)) throw new Error("Expected a template");
      const content = template.content as ParentNode;
      content.append(target);
      if (next(2)) body(scene.document).append(content.cloneNode(true));
      else body(scene.document).append(template);
    },
    "shadow root": (target, next) => {
      const host = owner(target).createElement("div");
      body(scene.document).append(host);
      const shadow = host.attachShadow({ mode: "open" });
      shadow.append(target, create(owner(target), next));
      if (next(2)) body(scene.document).append(target);
    },
    "clone after": (target) => target.after(target.cloneNode(true)),
  };
}
