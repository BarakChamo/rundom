// Exercises mutation delivery, live child views, and Range adjustment.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

describe("DOM mutations", () => {
  it("reports a foreign observer callback error to its function's Window", async () => {
    const { window } = new JSDOM("<iframe></iframe><iframe></iframe>", {
      runScripts: "outside-only",
    });
    try {
      expect(
        await window.eval(`
        (async () => {
          const [owner, callbackWindow] = [frames[0], frames[1]];
          const reports = [];
          owner.onerror = () => { reports.push("owner"); return true; };
          callbackWindow.onerror = () => { reports.push("callback"); return true; };
          const callback = callbackWindow.Function("throw new parent.Error('foreign');");
          const observer = new owner.MutationObserver(callback);
          observer.observe(owner.document.body, { childList: true });
          owner.document.body.append("changed");
          await Promise.resolve();
          observer.disconnect();
          return reports;
        })()
      `),
      ).toEqual(["callback"]);
    } finally {
      window.close();
    }
  });

  it("delivers records in the observer realm across adoption and foreign observation", async () => {
    const left = new JSDOM("<main><b></b></main>");
    const right = new JSDOM("<aside></aside>");
    try {
      const child = left.window.document.querySelector("b");
      const target = right.window.document.querySelector("aside");
      if (!child || !target) throw new Error("Expected fixture nodes");
      const values: string[] = [];
      const observer = new left.window.MutationObserver((records) => {
        for (const record of records) {
          expect(record instanceof left.window.MutationRecord).toBe(true);
          values.push(record.attributeName ?? record.type);
        }
      });
      observer.observe(child, { attributes: true });
      observer.observe(target, { childList: true });
      target.appendChild(child);
      child.setAttribute("data-adopted", "yes");
      await Promise.resolve();
      expect(values).toEqual(["childList", "data-adopted"]);
      observer.disconnect();
      child.setAttribute("data-ignored", "yes");
      await Promise.resolve();
      expect(values).toEqual(["childList", "data-adopted"]);
    } finally {
      left.window.close();
      right.window.close();
    }
  });

  it("observes a removed subtree until the removal delivery", async () => {
    const { window } = new JSDOM("<main><section><b></b></section></main>");
    try {
      const main = window.document.querySelector("main");
      const section = main?.firstElementChild;
      const child = section?.firstElementChild;
      if (!main || !section || !child) throw new Error("Expected fixture nodes");
      const changes: string[] = [];
      const observer = new window.MutationObserver((records) => {
        changes.push(...records.map((record) => record.type));
      });
      observer.observe(main, { childList: true, attributes: true, subtree: true });
      section.remove();
      child.remove();
      child.setAttribute("data-before", "yes");
      await Promise.resolve();
      expect(changes).toEqual(["childList", "childList", "attributes"]);
      child.setAttribute("data-after", "yes");
      await Promise.resolve();
      expect(changes).toEqual(["childList", "childList", "attributes"]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("records fragment emptying and replacement with an existing child as single mutations", () => {
    const { window } = new JSDOM("<main></main>");
    try {
      const main = window.document.querySelector("main");
      if (!main) throw new Error("Expected a container");
      const fragment = window.document.createDocumentFragment();
      const first = window.document.createElement("b");
      const second = window.document.createElement("i");
      fragment.append(first, second);
      const observer = new window.MutationObserver(() => {});
      observer.observe(fragment, { childList: true });
      observer.observe(main, { childList: true });

      main.appendChild(fragment);
      const inserted = observer.takeRecords();
      expect(inserted.length).toBe(2);
      expect(inserted[0]?.target === fragment).toBe(true);
      expect(Array.from(inserted[0]?.removedNodes ?? [], (node) => node?.nodeName)).toEqual([
        "B",
        "I",
      ]);
      expect(inserted[1]?.target === main).toBe(true);

      main.replaceChildren(second);
      const replaced = observer.takeRecords();
      expect(replaced.length).toBe(1);
      expect(Array.from(replaced[0]?.removedNodes ?? [], (node) => node?.nodeName)).toEqual([
        "B",
        "I",
      ]);
      expect(replaced[0]?.addedNodes[0] === second).toBe(true);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("observes classList writes through the same live class attribute", () => {
    const { window } = new JSDOM('<div class=" a a b "></div>');
    try {
      const target = window.document.querySelector("div");
      if (!target) throw new Error("Expected a classed element");
      const classes = target.classList;
      expect(classes === target.classList).toBe(true);
      expect([...classes]).toEqual(["a", "b"]);
      const observer = new window.MutationObserver(() => {});
      observer.observe(target, { attributes: true, attributeOldValue: true });
      classes.add("a");
      classes.toggle("b", true);
      expect(target.className).toBe("a b");
      expect(observer.takeRecords().map((record) => record.oldValue)).toEqual([" a a b "]);
      target.className = "new";
      expect(classes[0]).toBe("new");
      expect(() => classes.add("ok", "bad token")).toThrow();
      expect(target.className).toBe("new");
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("keeps shadow roots separate and rejects host cycles", () => {
    const { window } = new JSDOM("<div></div>");
    try {
      const host = window.document.querySelector("div");
      if (!host) throw new Error("Expected the host");
      const shadow = host.attachShadow({ mode: "closed" });
      const paragraph = shadow.appendChild(window.document.createElement("p"));

      expect(host.shadowRoot).toBeNull();
      expect(shadow.querySelector("p")).toBe(paragraph);
      expect(window.document.querySelector("p")).toBeNull();
      expect(paragraph.getRootNode()).toBe(shadow);
      expect(paragraph.getRootNode({ composed: true })).toBe(window.document);
      expect(paragraph.isConnected).toBe(true);
      expect(() => shadow.appendChild(host)).toThrow();
      host.remove();
      expect(paragraph.isConnected).toBe(false);
    } finally {
      window.close();
    }
  });

  it("delivers ordered records with old attribute values and live child views", async () => {
    // Given: an observer on a parent and a retained child list.
    const { window } = new JSDOM('<div><p data-x="before"></p></div>');
    try {
      const parent = window.document.querySelector("div");
      const paragraph = window.document.querySelector("p");
      if (!parent || !paragraph) throw new Error("Expected the fixture nodes");
      const list = parent.childNodes;
      const delivered: unknown[] = [];
      const observer = new window.MutationObserver((records) => delivered.push(...records));
      observer.observe(parent, { subtree: true, attributeOldValue: true, childList: true });

      // When: an attribute changes and the paragraph is removed in the same turn.
      paragraph.setAttribute("data-x", "after");
      paragraph.remove();
      expect(parent.childNodes).toBe(list);
      expect(list.length).toBe(0);
      expect(delivered).toEqual([]);
      await Promise.resolve();

      // Then: both records arrive in order and the removal identifies the original node.
      expect(delivered).toMatchObject([
        { type: "attributes", attributeName: "data-x", oldValue: "before" },
        { type: "childList", removedNodes: { 0: paragraph } },
      ]);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("exposes MutationRecord members as jsdom's prototype accessors", () => {
    // Given: an observer that records a child insertion and an attribute change
    const { window } = new JSDOM("<div><i></i></div>");
    try {
      const parent = window.document.querySelector("div");
      const italic = window.document.querySelector("i");
      if (!parent || !italic) throw new Error("Expected the fixture nodes");
      const observer = new window.MutationObserver(() => {});
      observer.observe(parent, { childList: true, attributes: true, attributeOldValue: true });
      const bold = window.document.createElement("b");

      // When: the records are taken
      parent.append(bold);
      parent.setAttribute("data-x", "1");
      const [inserted, changed] = observer.takeRecords();
      if (!inserted || !changed) throw new Error("Expected two records");

      // Then: records have no own properties, stringify as MutationRecord and read through
      //   enumerable, configurable prototype getters in jsdom's order
      const prototype = window.MutationRecord.prototype;
      expect(Reflect.ownKeys(inserted)).toEqual([]);
      expect(Object.prototype.toString.call(inserted)).toBe("[object MutationRecord]");
      const names = [
        "type",
        "target",
        "addedNodes",
        "removedNodes",
        "previousSibling",
        "nextSibling",
        "attributeName",
        "attributeNamespace",
        "oldValue",
      ];
      expect(Object.keys(prototype)).toEqual(names);
      for (const name of names) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
        expect(descriptor).toMatchObject({ enumerable: true, configurable: true, set: undefined });
        expect(typeof descriptor?.get).toBe("function");
        expect(() => descriptor?.get?.call({})).toThrow("Illegal invocation");
      }
      expect(Object.getOwnPropertyDescriptor(prototype, Symbol.toStringTag)).toEqual({
        value: "MutationRecord",
        writable: false,
        enumerable: false,
        configurable: true,
      });
      // And: values match the change, and node lists are the same object on every read
      expect([
        inserted.type,
        inserted.target,
        inserted.previousSibling,
        inserted.nextSibling,
      ]).toEqual(["childList", parent, italic, null]);
      expect(inserted.addedNodes).toBe(inserted.addedNodes);
      expect([...inserted.addedNodes]).toEqual([bold]);
      expect(inserted.removedNodes.length).toBe(0);
      expect(inserted.addedNodes instanceof window.NodeList).toBe(true);
      expect([
        changed.type,
        changed.attributeName,
        changed.attributeNamespace,
        changed.oldValue,
      ]).toEqual(["attributes", "data-x", null, null]);
      expect(changed.addedNodes.length).toBe(0);
      observer.disconnect();
    } finally {
      window.close();
    }
  });

  it("adjusts selected node boundaries as siblings are inserted and removed", () => {
    // Given: a range that selects the second child.
    const { window } = new JSDOM("<div><i></i><b></b></div>");
    try {
      const parent = window.document.querySelector("div");
      const bold = window.document.querySelector("b");
      if (!parent || !bold) throw new Error("Expected the fixture nodes");
      const range = window.document.createRange();
      range.selectNode(bold);

      // When: another child is prepended and the selected child is removed.
      parent.prepend(window.document.createElement("em"));
      expect([range.startOffset, range.endOffset]).toEqual([2, 3]);
      bold.remove();

      // Then: the range collapses at the removed child's previous index.
      expect(range.startContainer).toBe(parent);
      expect(range.startOffset).toBe(2);
      expect(range.collapsed).toBe(true);
    } finally {
      window.close();
    }
  });
});

// Expected orders were recorded from jsdom 31.0.1, which notifies in observer creation order.
describe("MutationObserver delivery order", () => {
  /** Builds a Window whose body holds one element per tag, plus a callback log. */
  function fixture(...tags: string[]) {
    const { window } = new JSDOM(tags.map((tag) => `<${tag}></${tag}>`).join(""));
    const nodes = tags.map((tag) => {
      const node = window.document.querySelector(tag);
      if (!node) throw new Error(`Expected <${tag}>`);
      return node;
    });
    const log: string[] = [];
    const observer = (name: string) => new window.MutationObserver(() => log.push(name));
    return { window, nodes, log, observer };
  }

  it("invokes callbacks in creation order when records arrive in reverse order", async () => {
    // Given: observer A created before observer B, each watching its own element
    const { window, nodes, log, observer } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      observer("A").observe(a, { attributes: true });
      observer("B").observe(b, { attributes: true });

      // When: B's element changes first
      b.setAttribute("x", "1");
      a.setAttribute("x", "1");
      await Promise.resolve();

      // Then: A still runs first
      expect(log).toEqual(["A", "B"]);
    } finally {
      window.close();
    }
  });

  it("orders only the observers with records, skipping the ones without", async () => {
    // Given: three observers, of which only the first and third will get records
    const { window, nodes, log, observer } = fixture("a", "b", "i");
    const [a, b, i] = nodes;
    if (!a || !b || !i) throw new Error("Expected fixture nodes");
    try {
      observer("1").observe(a, { attributes: true });
      observer("2").observe(b, { attributes: true });
      observer("3").observe(i, { attributes: true });

      // When: the third observer's element changes before the first's
      i.setAttribute("x", "1");
      a.setAttribute("x", "1");
      await Promise.resolve();

      // Then: the first runs before the third and the second does not run
      expect(log).toEqual(["1", "3"]);
    } finally {
      window.close();
    }
  });

  it("orders by construction, not by the first observe call", async () => {
    // Given: A constructed before B, but B starts observing first
    const { window, nodes, log, observer } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      const first = observer("A");
      observer("B").observe(b, { attributes: true });
      first.observe(a, { attributes: true });

      // When: B's element changes first
      b.setAttribute("x", "1");
      a.setAttribute("x", "1");
      await Promise.resolve();

      // Then: A runs first
      expect(log).toEqual(["A", "B"]);
    } finally {
      window.close();
    }
  });

  it("restores creation order in every later delivery", async () => {
    // Given: A was already delivered once
    const { window, nodes, log, observer } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      observer("A").observe(a, { attributes: true });
      a.setAttribute("x", "1");
      await Promise.resolve();
      log.push("|");

      // When: a newer observer B gets a record before A in the next turn
      observer("B").observe(b, { attributes: true });
      b.setAttribute("x", "2");
      a.setAttribute("x", "2");
      await Promise.resolve();

      // Then: A again runs before B
      expect(log).toEqual(["A", "|", "A", "B"]);
    } finally {
      window.close();
    }
  });

  it("delivers records queued by a callback in a later microtask, in creation order", async () => {
    // Given: A's first callback changes B's element and then its own
    const { window, nodes, log } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      let first = true;
      new window.MutationObserver(() => {
        log.push("A");
        if (!first) return;
        first = false;
        b.setAttribute("y", "1");
        a.setAttribute("y", "1");
      }).observe(a, { attributes: true });
      new window.MutationObserver(() => log.push("B")).observe(b, { attributes: true });

      // When: A's element changes and another microtask is queued behind the delivery
      a.setAttribute("x", "1");
      queueMicrotask(() => log.push("microtask"));
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Then: the callback's records wait for a follow-up delivery that runs A before B
      expect(log).toEqual(["A", "microtask", "A", "B"]);
    } finally {
      window.close();
    }
  });

  it("skips an observer whose records were taken and still runs the others", async () => {
    // Given: two observers with pending records
    const { window, nodes, log, observer } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      const first = observer("A");
      first.observe(a, { attributes: true });
      observer("B").observe(b, { attributes: true });
      b.setAttribute("x", "1");
      a.setAttribute("x", "1");

      // When: A takes its records before delivery
      expect(first.takeRecords().length).toBe(1);
      await Promise.resolve();

      // Then: only B's callback runs
      expect(log).toEqual(["B"]);
    } finally {
      window.close();
    }
  });

  it("skips an observer disconnected before delivery", async () => {
    // Given: two observers with pending records
    const { window, nodes, log, observer } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      observer("A").observe(a, { attributes: true });
      const second = observer("B");
      second.observe(b, { attributes: true });
      b.setAttribute("x", "1");
      a.setAttribute("x", "1");

      // When: B disconnects before delivery
      second.disconnect();
      await Promise.resolve();

      // Then: only A's callback runs
      expect(log).toEqual(["A"]);
    } finally {
      window.close();
    }
  });

  it("orders observers of different Windows by one process-wide creation order", async () => {
    // Given: observers created in Window 1, then Window 2, then Window 1 again
    const left = fixture("a");
    const right = fixture("b");
    const [a] = left.nodes;
    const [b] = right.nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    const log: string[] = [];
    try {
      const first = new left.window.MutationObserver(() => log.push("1-A"));
      const second = new right.window.MutationObserver(() => log.push("2-B"));
      const third = new left.window.MutationObserver(() => log.push("1-C"));
      first.observe(a, { attributes: true });
      second.observe(b, { attributes: true });
      third.observe(a, { attributes: true });

      // When: Window 2's element changes first
      b.setAttribute("x", "1");
      a.setAttribute("x", "1");
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Then: callbacks interleave across Windows in creation order, as in jsdom
      expect(log).toEqual(["1-A", "2-B", "1-C"]);
    } finally {
      left.window.close();
      right.window.close();
    }
  });

  it("reports a throwing callback and still runs the later observers", async () => {
    // Given: A throws, and B was created after A
    const { window, nodes, log } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      window.addEventListener("error", (event) => {
        log.push(`error:${"message" in event ? String(event.message) : ""}`);
        event.preventDefault();
      });
      new window.MutationObserver(() => {
        log.push("A");
        throw new Error("boom");
      }).observe(a, { attributes: true });
      new window.MutationObserver(() => log.push("B")).observe(b, { attributes: true });

      // When: both elements change, B's first
      b.setAttribute("x", "1");
      a.setAttribute("x", "1");
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Then: A runs, its error is reported before B runs, and B still runs
      expect(log).toEqual(["A", "error:boom", "B"]);
    } finally {
      window.close();
    }
  });

  it("keeps queue order for one observer's records from several targets", async () => {
    // Given: one observer watching two elements
    const { window, nodes } = fixture("a", "b");
    const [a, b] = nodes;
    if (!a || !b) throw new Error("Expected fixture nodes");
    try {
      const seen: string[] = [];
      const observer = new window.MutationObserver((records) => {
        seen.push(...records.map((record) => `${record.target.nodeName}.${record.attributeName}`));
      });
      observer.observe(a, { attributes: true });
      observer.observe(b, { attributes: true });

      // When: the targets change alternately
      b.setAttribute("x", "1");
      a.setAttribute("y", "1");
      b.setAttribute("z", "1");
      await Promise.resolve();

      // Then: one callback receives the records in the order they were queued
      expect(seen).toEqual(["B.x", "A.y", "B.z"]);
    } finally {
      window.close();
    }
  });

  it("keeps queue order for mixed record types in one callback", async () => {
    // Given: an observer of every change type on a subtree
    const { window } = new JSDOM("<div>t</div>");
    try {
      const div = window.document.querySelector("div");
      const text = div?.firstChild;
      if (!div || !(text instanceof window.Text)) throw new Error("Expected fixture nodes");
      const seen: string[] = [];
      new window.MutationObserver((records) => {
        seen.push(...records.map((record) => record.type));
      }).observe(div, { attributes: true, childList: true, characterData: true, subtree: true });

      // When: text, attribute, child and text changes interleave
      text.data = "u";
      div.setAttribute("x", "1");
      div.append("v");
      text.data = "w";
      await Promise.resolve();

      // Then: the records keep that order
      expect(seen).toEqual(["characterData", "attributes", "childList", "characterData"]);
    } finally {
      window.close();
    }
  });
});
