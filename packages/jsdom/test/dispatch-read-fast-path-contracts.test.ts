// Runs the same event and collection scripts on RunDOM and the installed jsdom, so the dispatch and live-collection read shortcuts never change what a page observes.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM; VirtualConsole: typeof VirtualConsole } = require("jsdom");

type Window = JSDOM["window"];
type Trace = unknown[];
type DomEvent = InstanceType<Window["Event"]>;
type Collection = InstanceType<Window["HTMLCollection"]> | InstanceType<Window["NodeList"]>;

const fixture = `<!doctype html><body><main id=m><section id=s><p id=t class="a">t</p><p id=u class=a>u</p></section><aside id=x></aside></main>
<form id=f><input id=cb type=checkbox><input id=r1 type=radio name=g checked><input id=r2 type=radio name=g>
<label id=l for=cb>label</label><button id=b>go</button></form><a id=a href="#here">link</a></body>`;

/** Runs script in a fresh Window of each implementation and returns both traces. */
function both(script: (window: Window, trace: Trace) => void): { ours: Trace; theirs: Trace } {
  const run = (Implementation: { JSDOM: typeof JSDOM; VirtualConsole: typeof VirtualConsole }) => {
    const { window } = new Implementation.JSDOM(fixture, {
      virtualConsole: new Implementation.VirtualConsole(),
    });
    const trace: Trace = [];
    try {
      script(window, trace);
    } finally {
      window.close();
    }
    return trace;
  };
  return { ours: run({ JSDOM, VirtualConsole }), theirs: run(reference) };
}

function expectSame(script: (window: Window, trace: Trace) => void): Trace {
  const { ours, theirs } = both(script);
  expect(ours).toEqual(theirs);
  return ours;
}

/** A readable name for a path entry: an element id, or the Window and Document. */
function nameOf(window: Window, target: unknown): string {
  if (target === null) return "null";
  if (target === window) return "window";
  if (target === window.document) return "document";
  if (target instanceof window.ShadowRoot) return "shadow";
  if (target instanceof window.Element) return target.id || target.localName;
  return typeof target;
}

/** Records every phase of type on each listed target, with what a listener sees. */
function listenAll(window: Window, trace: Trace, type: string, ids: string[]): void {
  const targets = [window, window.document, ...ids.map((id) => window.document.getElementById(id))];
  for (const target of targets) {
    for (const capture of [true, false]) {
      target?.addEventListener(
        type,
        (event) => {
          trace.push(
            `${capture ? "capture" : "bubble"}@${nameOf(window, event.currentTarget)}` +
              ` phase=${event.eventPhase} target=${nameOf(window, event.target)}` +
              ` path=${event
                .composedPath()
                .map((item) => nameOf(window, item))
                .join(",")}`,
          );
        },
        capture,
      );
    }
  }
}

function settle(window: Window, event: DomEvent, result: boolean): string {
  return (
    `result=${result} target=${nameOf(window, event.target)} current=${nameOf(window, event.currentTarget)}` +
    ` phase=${event.eventPhase} prevented=${event.defaultPrevented} path=${event.composedPath().length}` +
    ` bubble=${event.cancelBubble}`
  );
}

// The shadow tests come last: once any Window links a shadow root, the process keeps the full path walk.
describe("dispatch shortcuts without shadow roots", () => {
  it("should report the same final state for events of types nobody listens to", () => {
    // Given: no listener of the dispatched types anywhere
    // When: events are dispatched, re-dispatched, canceled before dispatch and stopped early
    // Then: return values, targets, phases and paths match jsdom
    expectSame((window, trace) => {
      const target = window.document.getElementById("t");
      const event = new window.Event("quiet", { bubbles: true, cancelable: true });
      trace.push(settle(window, event, target!.dispatchEvent(event)));
      trace.push(settle(window, event, window.document.body!.dispatchEvent(event)));
      const canceled = new window.Event("quiet", { cancelable: true });
      canceled.preventDefault();
      trace.push(settle(window, canceled, target!.dispatchEvent(canceled)));
      const stopped = new window.Event("quiet", { bubbles: true });
      stopped.stopPropagation();
      trace.push(settle(window, stopped, target!.dispatchEvent(stopped)));
      trace.push(settle(window, stopped, window.dispatchEvent(stopped)));
      const custom = new window.CustomEvent("quiet", { detail: 3 });
      trace.push(settle(window, custom, window.document.dispatchEvent(custom)), custom.detail);
    });
  });

  it("should deliver to a listener added after the type was unobserved, and stop after removal", () => {
    // Given: a type dispatched first with no listener, then with one, then with it removed
    // When: the same node dispatches it each time
    // Then: delivery and final state match jsdom at every step
    expectSame((window, trace) => {
      const target = window.document.getElementById("t")!;
      const section = window.document.getElementById("s")!;
      const listener = (event: DomEvent) =>
        trace.push(`heard ${nameOf(window, event.currentTarget)}`);
      const fire = () => {
        const event = new window.Event("toggle-type", { bubbles: true });
        trace.push(settle(window, event, target.dispatchEvent(event)));
      };
      fire();
      section.addEventListener("toggle-type", listener);
      fire();
      section.removeEventListener("toggle-type", listener);
      fire();
      section.addEventListener("toggle-type", listener, { once: true });
      fire();
      fire();
      const controller = new window.AbortController();
      section.addEventListener("toggle-type", listener, { signal: controller.signal });
      fire();
      controller.abort();
      fire();
    });
  });

  it("should follow the current tree when a node dispatches again after every kind of move", () => {
    // Given: listeners on every ancestor and the Window
    // When: the same target dispatches between moves, removal, reinsertion and replacement
    // Then: each path is the tree at dispatch time, as in jsdom
    expectSame((window, trace) => {
      listenAll(window, trace, "walk", ["m", "s", "x", "t", "f"]);
      const target = window.document.getElementById("t")!;
      const fire = (label: string) => {
        trace.push(label);
        const event = new window.Event("walk", { bubbles: true });
        trace.push(settle(window, event, target.dispatchEvent(event)));
      };
      fire("initial");
      fire("repeat");
      window.document.getElementById("x")!.append(target);
      fire("moved");
      target.remove();
      fire("detached");
      window.document.getElementById("f")!.prepend(target);
      fire("reinserted");
      window.document.getElementById("s")!.replaceWith(window.document.createElement("div"));
      fire("ancestor replaced");
      const other = new window.DOMParser().parseFromString("<div id=o></div>", "text/html");
      other.getElementById("o")!.append(window.document.adoptNode(target));
      fire("adopted");
      window.document.body!.append(target);
      fire("returned");
      window.document.body!.innerHTML = "";
      fire("body cleared");
    });
  });

  it("should run listeners in order across capture, target and bubble while they change", () => {
    // Given: listeners that add, remove, stop and cancel during dispatch
    // When: one event is dispatched twice
    // Then: order and outcome match jsdom
    expectSame((window, trace) => {
      const target = window.document.getElementById("t")!;
      const section = window.document.getElementById("s")!;
      const main = window.document.getElementById("m")!;
      const late = () => trace.push("late");
      const removed = () => trace.push("removed (must not run)");
      main.addEventListener(
        "order",
        () => {
          trace.push("main capture");
          section.addEventListener("order", late);
          section.removeEventListener("order", removed);
        },
        true,
      );
      section.addEventListener("order", () => trace.push("section bubble 1"));
      section.addEventListener("order", removed);
      target.addEventListener(
        "order",
        (event) => {
          trace.push("target passive");
          event.preventDefault();
        },
        { passive: true },
      );
      target.addEventListener("order", {
        handleEvent: (event: DomEvent) => trace.push(`handleEvent ${event.eventPhase}`),
      });
      main.addEventListener("order", (event) => {
        trace.push("main bubble, stop immediate");
        event.stopImmediatePropagation();
      });
      main.addEventListener("order", () => trace.push("main bubble after stop (must not run)"));
      window.document.body!.addEventListener("order", () => trace.push("body (must not run)"));
      const event = new window.Event("order", { bubbles: true, cancelable: true });
      trace.push(settle(window, event, target.dispatchEvent(event)));
      trace.push(settle(window, event, target.dispatchEvent(event)));
    });
  });

  it("should report listener errors and keep dispatching, and run onX handlers in place", () => {
    // Given: a throwing listener, a property handler and an attribute handler
    // When: click and a custom event are dispatched
    // Then: errors reach the Window error event and later listeners still run
    expectSame((window, trace) => {
      window.addEventListener("error", (event) => {
        trace.push(
          `error ${(event as InstanceType<Window["ErrorEvent"]>).message.includes("boom")}`,
        );
        event.preventDefault();
      });
      const target = window.document.getElementById("u") as InstanceType<Window["HTMLElement"]>;
      target.addEventListener("ping", () => {
        throw new Error("boom");
      });
      target.addEventListener("ping", () => trace.push("after throw"));
      target.onclick = () => trace.push("onclick property");
      target.addEventListener("click", () => trace.push("click listener"));
      target.setAttribute("onclick", "void 0");
      target.dispatchEvent(new window.Event("ping"));
      target.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      target.onclick = null;
      target.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      trace.push(typeof target.onclick);
    });
  });

  it("should dispatch re-entrantly and refuse to re-dispatch an event in flight", () => {
    // Given: a listener that dispatches another event, and one that re-dispatches its own
    // When: the outer event is dispatched
    // Then: nesting order and the InvalidStateError match jsdom
    expectSame((window, trace) => {
      const target = window.document.getElementById("t")!;
      const section = window.document.getElementById("s")!;
      section.addEventListener("outer", (event) => {
        trace.push(`outer at ${nameOf(window, event.currentTarget)}`);
        const inner = new window.Event("inner", { bubbles: true });
        trace.push(settle(window, inner, target.dispatchEvent(inner)));
        try {
          target.dispatchEvent(event);
        } catch (error) {
          trace.push((error as DOMException).name);
        }
        trace.push(
          `outer resumes phase=${event.eventPhase} target=${nameOf(window, event.target)}`,
        );
      });
      section.addEventListener("inner", () => trace.push("inner at section"));
      const outer = new window.Event("outer", { bubbles: true });
      trace.push(settle(window, outer, target.dispatchEvent(outer)));
    });
  });

  it("should run default actions and their cancellation for checkbox, radio, label, submit and anchor", () => {
    // Given: controls with and without canceling click listeners
    // When: each is clicked
    // Then: checkedness, input/change/submit events and outcomes match jsdom
    expectSame((window, trace) => {
      const byId = (id: string) =>
        window.document.getElementById(id) as InstanceType<Window["HTMLInputElement"]>;
      for (const type of ["input", "change", "submit"])
        window.document.addEventListener(type, (event) => {
          trace.push(`${type}@${nameOf(window, event.target)} trusted=${event.isTrusted}`);
          if (type === "submit") event.preventDefault();
        });
      const states = () => trace.push(["cb", "r1", "r2"].map((id) => byId(id).checked).join(","));
      byId("cb").click();
      states();
      byId("cb").click();
      states();
      const cancel = (event: DomEvent) => event.preventDefault();
      byId("cb").addEventListener("click", cancel);
      byId("cb").click();
      states();
      byId("cb").removeEventListener("click", cancel);
      byId("r2").click();
      states();
      byId("r1").addEventListener("click", cancel);
      byId("r1").click();
      states();
      byId("l").click();
      states();
      byId("b").click();
      const anchor = byId("a");
      anchor.addEventListener("click", cancel);
      anchor.click();
      trace.push(window.location.hash);
    });
  });

  it("should fire activation input and change events to exactly the listeners present when each fires", () => {
    // Given: checkbox, radio and label activations with input and change listeners added and removed
    // When: the controls are clicked between each change of listeners
    // Then: which events arrive, in which order, and checkedness match jsdom
    expectSame((window, trace) => {
      const document = window.document;
      const byId = (id: string) =>
        document.getElementById(id) as InstanceType<Window["HTMLInputElement"]>;
      const states = () => trace.push(["cb", "r1", "r2"].map((id) => byId(id).checked).join(","));
      const heard = (event: DomEvent) =>
        trace.push(`${event.type}@${nameOf(window, event.currentTarget)}`);
      byId("cb").click();
      states();
      document.addEventListener("input", heard);
      byId("cb").click();
      states();
      // A listener for input adds the first change listener; change fires right after input.
      const addChange = () => window.addEventListener("change", heard);
      document.addEventListener("input", addChange, { once: true });
      byId("cb").click();
      states();
      document.removeEventListener("input", heard);
      window.removeEventListener("change", heard);
      byId("r2").click();
      states();
      byId("cb").onchange = heard;
      byId("cb").click();
      byId("l").click();
      states();
      byId("cb").onchange = null;
      byId("r1").oninput = heard;
      byId("r1").click();
      byId("r1").click();
      states();
      byId("r1").oninput = null;
      byId("cb").setAttribute("onchange", "void 0");
      byId("cb").click();
      states();
    });
  });

  it("should walk the current tree after unobserved dispatches between moves", () => {
    // Given: a target that dispatches a type nobody listens to between observed dispatches
    // When: the target and its ancestors move in between
    // Then: each observed path is the tree at dispatch time, as in jsdom
    expectSame((window, trace) => {
      const document = window.document;
      const target = document.getElementById("t")!;
      const quiet = (composed: boolean) => {
        const event = new window.Event("never-heard", { bubbles: true, composed });
        trace.push(settle(window, event, target.dispatchEvent(event)));
      };
      const loud = (label: string) => {
        trace.push(label);
        const event = new window.Event("heard", { bubbles: true });
        trace.push(settle(window, event, target.dispatchEvent(event)));
      };
      quiet(false);
      listenAll(window, trace, "heard", ["m", "s", "x", "t", "f"]);
      loud("first");
      quiet(true);
      document.getElementById("x")!.append(target);
      quiet(false);
      loud("moved");
      quiet(true);
      loud("again");
      document.getElementById("m")!.remove();
      quiet(false);
      loud("ancestor removed");
      document.body!.append(target);
      loud("reinserted");
    });
  });

  // jsdom 31.3.0 gap, not yet ported: a click on interactive content inside a label.
  it.fails("should run every activation behaviour, its cancellation in each phase and click re-entrancy", () => {
    // Given: labels, form buttons, an image input, summary, anchors and disabled controls
    // When: each is clicked plainly, with preventDefault in each phase, and re-entrantly
    // Then: events, form state, details state and checkedness match jsdom (jsdom applies the
    // anchor's fragment navigation in a later task and RunDOM at once, so the hash is not read)
    expectSame((window, trace) => {
      const document = window.document;
      const extra = document.createElement("div");
      extra.innerHTML = `<label id=nl><span id=ns>nested</span><span id=nt tabindex=0>focusable</span><input id=nested type=checkbox></label>
        <form id=f2><button id=sub>submit</button><button id=res type=reset>reset</button>
        <input id=txt value=start><input id=img type=image alt=go></form>
        <button id=loose>loose</button><button id=loosereset type=reset>loose reset</button>
        <input id=loosesubmit type=submit>
        <details id=d><summary id=sm>summary</summary>body</details>
        <input id=file type=file><input id=color type=color><input id=dis type=checkbox disabled>
        <button id=disb disabled form=f2>disabled</button><a id=a2 href="#two">two</a><a id=noref>none</a>`;
      document.body!.append(extra);
      const byId = (id: string) =>
        document.getElementById(id) as InstanceType<Window["HTMLInputElement"]>;
      for (const type of ["click", "submit", "reset", "input", "change"])
        document.addEventListener(type, (event) => {
          trace.push(
            `${type}@${nameOf(window, event.target)} phase=${event.eventPhase} prevented=${event.defaultPrevented}`,
          );
          if (type === "submit") event.preventDefault();
        });
      const state = (label: string) =>
        trace.push(
          `${label}: nested=${byId("nested").checked} cb=${byId("cb").checked} dis=${byId("dis").checked}` +
            ` txt=${byId("txt").value} open=${byId("d").hasAttribute("open")}`,
        );
      byId("ns").click();
      state("nested label text");
      byId("nl").click();
      state("nested label");
      byId("nt").click();
      state("interactive content in label");
      byId("txt").value = "edited";
      byId("res").click();
      state("reset");
      byId("sub").click();
      byId("img").click();
      byId("loose").click();
      byId("loosereset").click();
      byId("loosesubmit").click();
      state("buttons");
      byId("sm").click();
      state("summary");
      byId("sm").click();
      state("summary again");
      byId("file").click();
      byId("color").click();
      byId("dis").click();
      byId("disb").click();
      state("inert controls");
      byId("a2").click();
      byId("noref").click();
      state("anchors");
      const cancel = (event: DomEvent) => event.preventDefault();
      for (const [target, capture] of [
        [document, true],
        [byId("cb"), false],
        [document.body!, false],
      ] as const) {
        target.addEventListener("click", cancel, capture);
        byId("cb").click();
        byId("l").click();
        byId("sm").click();
        state(`canceled at ${nameOf(window, target)} capture=${capture}`);
        target.removeEventListener("click", cancel, capture);
      }
      const again = () => {
        trace.push("re-entered");
        byId("cb").click();
        byId("nested").click();
      };
      byId("cb").addEventListener("click", again);
      byId("cb").click();
      state("re-entrant");
      byId("cb").removeEventListener("click", again);
    });
  });
});

describe("live collection reads", () => {
  const indexKeys = [
    "0",
    "1",
    "2",
    "5",
    "01",
    "1.5",
    "-1",
    "-0",
    "4294967294",
    "4294967295",
    "length",
    "item",
    "namedItem",
    "t",
    "u",
    "missing",
  ];

  /** Reads every observable surface of a collection. */
  function readCollection(window: Window, collection: Collection, trace: Trace): void {
    const names = (items: Iterable<unknown>) =>
      [...items].map((item) => nameOf(window, item)).join(",");
    trace.push(collection.length, names(collection), Object.keys(collection).join(","));
    for (const key of indexKeys) {
      const value: unknown = Reflect.get(collection, key);
      trace.push(
        `${key}:${key in collection}:${typeof value === "function" ? "fn" : nameOf(window, value ?? null)}`,
      );
    }
    trace.push(nameOf(window, collection.item(1)), nameOf(window, collection.item(99)));
    if ("namedItem" in collection) trace.push(nameOf(window, collection.namedItem("u")));
  }

  it("should read held collections the same way across mutation kinds", () => {
    // Given: held children, tag, class and childNodes collections
    // When: the tree changes in every common way between reads
    // Then: every surface reads as in jsdom
    expectSame((window, trace) => {
      const document = window.document;
      const section = document.getElementById("s")!;
      const held: Collection[] = [
        section.children,
        document.getElementsByTagName("p"),
        document.getElementsByClassName("a"),
        section.childNodes,
        document.body!.children,
      ];
      const steps: (() => void)[] = [
        () => {},
        () => section.append(document.createElement("p")),
        () => document.getElementById("t")!.setAttribute("class", "b"),
        () => document.getElementById("t")!.setAttribute("data-k", "1"),
        () => document.getElementById("u")!.remove(),
        () => section.prepend(document.createTextNode("text")),
        () => document.getElementById("t")!.classList.add("a"),
        () => document.getElementById("x")!.append(document.getElementById("t")!),
        () => (document.getElementById("t")!.id = "renamed"),
        () => (section.innerHTML = "<p id=t class=a>new</p><p id=u>new</p>"),
        () => section.replaceChildren(),
      ];
      for (const step of steps) {
        step();
        for (const collection of held) readCollection(window, collection, trace);
      }
    });
  });

  it("should answer out-of-range indices from the prototype chain only past the end", () => {
    // Given: Object.prototype carries indexed and named properties
    // When: collections are indexed in and past their range
    // Then: values match jsdom
    expectSame((window, trace) => {
      // Without scripts the Window shares the host's Object, as in jsdom.
      const objects: ObjectConstructor = Reflect.get(window, "Object");
      const prototype = objects.prototype as Record<string, unknown>;
      prototype["1"] = "inherited one";
      prototype["7"] = "inherited seven";
      prototype.extra = "inherited name";
      try {
        const section = window.document.getElementById("s")!;
        for (const collection of [section.children, window.document.getElementsByTagName("p")])
          trace.push(
            nameOf(window, collection[0]),
            String(Reflect.get(collection, "1") instanceof window.Element),
            String(Reflect.get(collection, "7")),
            String(Reflect.get(collection, "extra")),
          );
      } finally {
        delete prototype["1"];
        delete prototype["7"];
        delete prototype.extra;
      }
    });
  });

  it("should return the same memoized collection per argument until the subtree changes", () => {
    // Given: tag, class and namespace queries interleaved on one root
    // When: they repeat, the subtree changes, and they repeat again
    // Then: identity matches jsdom at every step
    expectSame((window, trace) => {
      const document = window.document;
      const ask = () => [
        document.getElementsByTagName("p"),
        document.getElementsByClassName("a"),
        document.getElementsByTagNameNS("http://www.w3.org/1999/xhtml", "p"),
        document.getElementsByTagName("P"),
        document.getElementsByClassName("p"),
        document.getElementsByTagName("a"),
      ];
      const first = ask();
      const second = ask();
      trace.push(first.map((collection, index) => collection === second[index]).join(","));
      document.getElementById("t")!.setAttribute("title", "x");
      const third = ask();
      trace.push(first.map((collection, index) => collection === third[index]).join(","));
      trace.push(third.map((collection) => collection.length).join(","));
    });
  });

  it("should return a held collection's own length getter and own property overrides", () => {
    // Given: a page that shadows length on one collection and replaces the prototype getter
    // When: lengths are read
    // Then: the overrides win, as in jsdom
    expectSame((window, trace) => {
      const document = window.document;
      const tags = document.getElementsByTagName("p");
      trace.push(tags.length);
      const descriptor = Object.getOwnPropertyDescriptor(
        window.HTMLCollection.prototype,
        "length",
      )!;
      Object.defineProperty(window.HTMLCollection.prototype, "length", {
        configurable: true,
        get: () => 42,
      });
      trace.push(tags.length, document.body!.children.length);
      Object.defineProperty(window.HTMLCollection.prototype, "length", descriptor);
      trace.push(tags.length);
    });
  });
});

describe("dispatch with shadow roots", () => {
  for (const mode of ["open", "closed"] as const) {
    it(`should retarget and report composedPath through a ${mode} shadow root`, () => {
      // Given: a shadow tree under the section with listeners inside and outside
      // When: composed and uncomposed events are dispatched from inside, with and without listeners
      // Then: targets, paths and final state match jsdom
      expectSame((window, trace) => {
        const host = window.document.getElementById("s")!;
        const shadow = host.attachShadow({ mode });
        shadow.innerHTML = "<div id=inner><slot></slot></div>";
        const inner = shadow.firstElementChild!;
        listenAll(window, trace, "shadowed", ["m", "s", "t"]);
        for (const composed of [true, false]) {
          for (const from of [inner, window.document.getElementById("t")!]) {
            const quiet = new window.Event("nobody-listens", { bubbles: true, composed });
            trace.push(settle(window, quiet, from.dispatchEvent(quiet)));
            const event = new window.Event("shadowed", { bubbles: true, composed });
            trace.push(settle(window, event, from.dispatchEvent(event)));
          }
        }
        inner.addEventListener("shadowed", (event) =>
          trace.push(
            `inner sees ${event.composedPath().length} target=${nameOf(window, event.target)}`,
          ),
        );
        const event = new window.Event("shadowed", { bubbles: true, composed: true });
        trace.push(settle(window, event, inner.dispatchEvent(event)));
      });
    });

    it(`should run checkbox activation and related targets through a ${mode} shadow root`, () => {
      // Given: a checkbox and label inside a shadow tree, with change listeners inside and outside
      // When: they are clicked and a mouse event with a related target is dispatched across the boundary
      // Then: targets, related targets, paths and checkedness match jsdom
      expectSame((window, trace) => {
        const host = window.document.getElementById("x")!;
        const shadow = host.attachShadow({ mode });
        shadow.innerHTML =
          "<input id=sc type=checkbox><label id=sl for=sc>in</label><span id=sp>s</span>";
        const box = shadow.getElementById("sc") as InstanceType<Window["HTMLInputElement"]>;
        const report = (event: DomEvent) =>
          trace.push(
            `${event.type}@${nameOf(window, event.currentTarget)} target=${nameOf(window, event.target)}` +
              ` related=${nameOf(window, (event as InstanceType<Window["MouseEvent"]>).relatedTarget ?? null)}` +
              ` path=${event.composedPath().length}`,
          );
        box.click();
        trace.push(box.checked);
        window.document.addEventListener("change", report);
        shadow.addEventListener("change", report);
        (shadow.getElementById("sl") as InstanceType<Window["HTMLElement"]>).click();
        trace.push(box.checked);
        for (const type of ["mouseover", "mouseout"]) {
          window.document.addEventListener(type, report);
          shadow.addEventListener(type, report);
        }
        const outside = window.document.getElementById("t")!;
        shadow.getElementById("sp")!.dispatchEvent(
          new window.MouseEvent("mouseover", {
            bubbles: true,
            composed: true,
            relatedTarget: outside,
          }),
        );
        outside.dispatchEvent(
          new window.MouseEvent("mouseout", { bubbles: true, composed: true, relatedTarget: box }),
        );
      });
    });
  }
});
