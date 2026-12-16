// Pins how `once` listeners and listeners removed or added during dispatch behave, against jsdom.
import { createRequire } from "node:module";
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";
const { JSDOM: Reference }: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

type TestWindow = JSDOM["window"];
type TestTarget = InstanceType<TestWindow["EventTarget"]>;
type TestElement = InstanceType<TestWindow["Element"]>;
type TestEvent = InstanceType<TestWindow["Event"]>;
type TestEventInit = ConstructorParameters<TestWindow["Event"]>[1];

function withWindow(Constructor: typeof JSDOM, run: (window: TestWindow) => void): void {
  const { window } = new Constructor("<main id=m><p id=p></p></main>", {
    runScripts: "dangerously",
  });
  try {
    run(window);
  } finally {
    window.close();
  }
}

function target(window: TestWindow, id: string): TestElement {
  const found = window.document.getElementById(id);
  if (!found) throw new Error(`Expected #${id}`);
  return found;
}

function fire(window: TestWindow, node: TestTarget, type = "x", init: TestEventInit = {}): boolean {
  return node.dispatchEvent(new window.Event(type, init));
}

describe.each([
  { name: "RunDOM", Constructor: JSDOM },
  { name: "jsdom", Constructor: Reference },
])("$name EventTarget once listeners", ({ Constructor }) => {
  it("runs a once listener that re-adds itself only once per dispatch", () => {
    // Given: a once listener that registers itself again while it runs.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      let calls = 0;
      const listener = () => {
        calls++;
        p.addEventListener("x", listener, { once: true });
      };
      p.addEventListener("x", listener, { once: true });
      // When: the event fires twice.
      fire(window, p);
      const afterFirst = calls;
      fire(window, p);
      // Then: each dispatch runs the listener exactly once.
      expect([afterFirst, calls]).toEqual([1, 2]);
    });
  });

  it("skips a later once listener that an earlier listener removes", () => {
    // Given: the first listener removes a later once listener.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const log: string[] = [];
      const later = () => log.push("later");
      p.addEventListener("x", () => {
        log.push("first");
        p.removeEventListener("x", later);
      });
      p.addEventListener("x", later, { once: true });
      // When: the event fires twice.
      fire(window, p);
      fire(window, p);
      // Then: the removed listener never runs.
      expect(log).toEqual(["first", "first"]);
    });
  });

  it("defers a listener added during dispatch to the next dispatch", () => {
    // Given: a once listener that adds another listener while it runs.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const log: string[] = [];
      p.addEventListener(
        "x",
        () => {
          log.push("once");
          p.addEventListener("x", () => log.push("added"));
        },
        { once: true },
      );
      // When: the event fires twice.
      fire(window, p);
      log.push("|");
      fire(window, p);
      // Then: the added listener runs only in the second dispatch.
      expect(log).toEqual(["once", "|", "added"]);
    });
  });

  it("treats one function registered once for capture and bubble as two registrations", () => {
    // Given: the same function registered once in both phases on an ancestor.
    withWindow(Constructor, (window) => {
      const main = target(window, "m");
      const p = target(window, "p");
      const phases: number[] = [];
      const listener = (event: TestEvent) => phases.push(event.eventPhase);
      main.addEventListener("x", listener, { once: true, capture: true });
      main.addEventListener("x", listener, { once: true });
      // When: a bubbling event fires twice below it.
      fire(window, p, "x", { bubbles: true });
      fire(window, p, "x", { bubbles: true });
      // Then: each registration runs once, in its own phase.
      expect(phases).toEqual([1, 3]);
    });
  });

  it("skips a later once listener whose signal aborts during dispatch", () => {
    // Given: a listener that aborts the signal of itself and of a later once listener.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const controller = new window.AbortController();
      const log: string[] = [];
      p.addEventListener(
        "x",
        () => {
          log.push("first");
          controller.abort();
        },
        { once: true, signal: controller.signal },
      );
      p.addEventListener("x", () => log.push("later"), {
        once: true,
        signal: controller.signal,
      });
      p.addEventListener("x", () => log.push("plain"));
      // When: the event fires twice.
      fire(window, p);
      fire(window, p);
      // Then: only the first and unsignalled listeners ran.
      expect(log).toEqual(["first", "plain", "plain"]);
    });
  });

  it("ignores preventDefault in a passive once listener", () => {
    // Given: a passive once listener that tries to cancel.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      let calls = 0;
      p.addEventListener(
        "x",
        (event) => {
          calls++;
          event.preventDefault();
        },
        { once: true, passive: true },
      );
      // When: a cancelable event fires twice.
      const results = [
        fire(window, p, "x", { cancelable: true }),
        fire(window, p, "x", { cancelable: true }),
      ];
      // Then: neither dispatch is canceled and the listener ran once.
      expect({ results, calls }).toEqual({ results: [true, true], calls: 1 });
    });
  });

  it("runs a once listener once across nested dispatch of the same type", () => {
    // Given: an ordinary listener that re-dispatches once, followed by a once listener and a plain one.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const log: string[] = [];
      let depth = 0;
      p.addEventListener("x", () => {
        log.push(`outer${depth}`);
        if (depth > 0) return;
        depth++;
        fire(window, p);
        depth--;
      });
      const once = () => log.push(`once${depth}`);
      p.addEventListener("x", once, { once: true });
      p.addEventListener("x", () => log.push(`plain${depth}`));
      // When: the event fires, then the once listener is re-added and the event fires again.
      fire(window, p);
      log.push("|");
      p.addEventListener("x", once, { once: true });
      fire(window, p);
      log.push("|");
      fire(window, p);
      // Then: the once listener runs in the nested dispatch only, in both rounds.
      expect(log).toEqual([
        "outer0",
        "outer1",
        "once1",
        "plain1",
        "plain0",
        "|",
        "outer0",
        "outer1",
        "plain1",
        "once1",
        "plain0",
        "|",
        "outer0",
        "outer1",
        "plain1",
        "plain0",
      ]);
    });
  });

  it("runs a nested dispatch from inside a once listener without rerunning it", () => {
    // Given: a once listener that dispatches the same type on its own target.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const log: string[] = [];
      p.addEventListener(
        "x",
        () => {
          log.push("once");
          fire(window, p);
        },
        { once: true },
      );
      p.addEventListener("x", () => log.push("plain"));
      // When: the event fires.
      fire(window, p);
      // Then: the once listener ran once and the plain listener ran in both dispatches.
      expect(log).toEqual(["once", "plain", "plain"]);
    });
  });

  it("treats a remove then add during dispatch as a new registration", () => {
    // Given: a listener that removes, re-adds, and in later dispatches removes a later once listener.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const log: string[] = [];
      const later = () => log.push("later");
      let round = 0;
      p.addEventListener("x", () => {
        round++;
        log.push(`first${round}`);
        if (round === 1) {
          p.removeEventListener("x", later);
          p.addEventListener("x", later, { once: true });
        }
        if (round === 3) {
          p.removeEventListener("x", later);
          p.addEventListener("x", later, { once: true });
          p.removeEventListener("x", later);
        }
      });
      p.addEventListener("x", later, { once: true });
      // When: the event fires four times, re-adding once more before the third.
      fire(window, p);
      fire(window, p);
      p.addEventListener("x", later, { once: true });
      fire(window, p);
      fire(window, p);
      // Then: the re-added registration waits for the next dispatch, and the final remove wins.
      expect(log).toEqual(["first1", "first2", "later", "first3", "first4"]);
    });
  });

  it("removes a throwing once listener and keeps dispatching", () => {
    // Given: a once listener that throws, followed by a plain listener.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const log: string[] = [];
      window.addEventListener("error", (event) => {
        log.push(`error:${event instanceof window.ErrorEvent ? event.message : "?"}`);
        event.preventDefault();
      });
      p.addEventListener(
        "x",
        () => {
          log.push("once");
          throw new Error("boom");
        },
        { once: true },
      );
      p.addEventListener("x", () => log.push("plain"));
      // When: the event fires twice.
      fire(window, p);
      fire(window, p);
      // Then: the error is reported once and the plain listener runs each time.
      expect(log).toEqual(["once", "error:boom", "plain", "plain"]);
    });
  });

  it("runs once listeners on window, document and an element once each", () => {
    // Given: once listeners on every node of a bubbling path.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const log: string[] = [];
      window.addEventListener("x", () => log.push("window"), { once: true });
      window.document.addEventListener("x", () => log.push("document"), { once: true });
      p.addEventListener("x", () => log.push("p"), { once: true });
      // When: a bubbling event fires twice.
      fire(window, p, "x", { bubbles: true });
      fire(window, p, "x", { bubbles: true });
      // Then: each listener ran once, in path order.
      expect(log).toEqual(["p", "document", "window"]);
    });
  });

  it("keeps event handlers in registration order around once listeners", () => {
    // Given: once listeners registered around an onclick attribute and an onclick property.
    withWindow(Constructor, (window) => {
      const p = target(window, "p");
      const main = target(window, "m");
      const log: string[] = [];
      Reflect.set(window, "log", log);
      p.addEventListener("click", () => log.push("before"), { once: true });
      p.setAttribute("onclick", "log.push('attribute')");
      p.addEventListener("click", () => log.push("after"), { once: true });
      main.addEventListener("click", () => log.push("main-once"), { once: true });
      Reflect.set(main, "onclick", () => log.push("main-handler"));
      // When: a bubbling click fires twice.
      fire(window, p, "click", { bubbles: true });
      log.push("|");
      fire(window, p, "click", { bubbles: true });
      // Then: handlers keep their slot and run every time; once listeners run once.
      expect(log).toEqual([
        "before",
        "attribute",
        "after",
        "main-once",
        "main-handler",
        "|",
        "attribute",
        "main-handler",
      ]);
    });
  });

  it("closes the window from inside a once listener", () => {
    // Given: a once listener that closes its window while later listeners are pending.
    const { window } = new Constructor("<p id=p></p>");
    const p = target(window, "p");
    const log: string[] = [];
    p.addEventListener(
      "x",
      () => {
        log.push("once");
        window.close();
      },
      { once: true },
    );
    p.addEventListener("x", () => log.push("plain"), { once: true });
    // When: the event fires.
    fire(window, p);
    // Then: dispatch finishes, and the listeners captured before closing still run.
    expect(log).toEqual(["once", "plain"]);
  });
});
