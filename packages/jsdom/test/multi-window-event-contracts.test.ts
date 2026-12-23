// Runs events across two Windows of one process on RunDOM and the installed jsdom: event state lives in one record shape shared by every Window, so a record must never answer for another event or another interface.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Transcript = unknown[];

/** Labels objects by role so transcripts from two implementations compare structurally. */
function labeller(names: Map<unknown, string>) {
  return (value: unknown): unknown =>
    typeof value === "object" && value !== null
      ? (names.get(value) ?? Object.prototype.toString.call(value))
      : value;
}

function attempt(run: () => unknown, label: (value: unknown) => unknown): unknown {
  try {
    return label(run());
  } catch (error) {
    return `throws ${(error as Error).name}`;
  }
}

/** Each scenario gets two fresh Windows in sequence, as Jest or Vitest without isolation would create. */
function inTwoWindows(Dom: typeof JSDOM, scenario: (a: Window, b: Window) => Transcript) {
  const a = new Dom(`<div id=outer><button id=t>a</button></div>`).window;
  const b = new Dom(`<section id=outer><p id=t>b</p></section>`).window;
  try {
    return scenario(a, b);
  } finally {
    a.close();
    b.close();
  }
}

function expectSameAsJsdom(scenario: (a: Window, b: Window) => Transcript) {
  const expected = inTwoWindows(reference.JSDOM, scenario);
  expect(inTwoWindows(JSDOM, scenario)).toEqual(expected);
  return expected;
}

/** Reads every state member a listener can see, through the event's own prototype chain. */
function snapshot(event: object, label: (value: unknown) => unknown) {
  const view = event as unknown as Record<string, unknown>;
  return [
    "type",
    "bubbles",
    "cancelable",
    "composed",
    "defaultPrevented",
    "eventPhase",
    "target",
    "currentTarget",
    "detail",
    "view",
    "which",
    "clientX",
    "screenY",
    "button",
    "buttons",
    "ctrlKey",
    "shiftKey",
    "relatedTarget",
    "pointerId",
    "pressure",
    "pointerType",
  ].map((name) => (name in view ? [name, label(view[name])] : [name, "absent"]));
}

function names(a: Window, b: Window): Map<unknown, string> {
  return new Map<unknown, string>([
    [a, "window a"],
    [b, "window b"],
    [a.document.getElementById("t"), "a#t"],
    [a.document.getElementById("outer"), "a#outer"],
    [b.document.getElementById("t"), "b#t"],
    [b.document.getElementById("outer"), "b#outer"],
  ]);
}

describe("Events across Windows", () => {
  it("dispatches subclass events from two Windows on one target with each event's own state", () => {
    // Given: subclass instances with distinct state created in Window a and Window b.
    // When: all are dispatched, in alternation, on one target of Window a.
    // Then: every listener read sees exactly the event's own state, as in jsdom.
    const transcript = expectSameAsJsdom((a, b) => {
      const label = labeller(names(a, b));
      const target = a.document.getElementById("t")!;
      const log: Transcript = [];
      for (const type of ["click", "custom", "ui"]) {
        target.parentNode!.addEventListener(type, (event) => {
          log.push(snapshot(event, label));
          event.preventDefault();
        });
      }
      const make = (w: Window, n: number) => [
        new w.MouseEvent("click", {
          bubbles: true,
          cancelable: n === 1,
          clientX: n * 10,
          screenY: n * 7,
          button: n,
          buttons: n,
          ctrlKey: n === 1,
          shiftKey: n === 2,
          detail: n,
          view: w,
        }),
        new w.PointerEvent("click", {
          bubbles: true,
          composed: n === 2,
          pointerId: n * 3,
          pressure: n / 4,
          pointerType: n === 1 ? "pen" : "touch",
          relatedTarget: w.document.getElementById("outer"),
        }),
        new w.CustomEvent("custom", { bubbles: true, cancelable: true, detail: { n } }),
        new w.UIEvent("ui", { bubbles: true, detail: n * 5, view: w }),
        new w.Event("click", { bubbles: n === 1 }),
      ];
      const fromA = make(a, 1);
      const fromB = make(b, 2);
      fromA.forEach((event, index) => {
        log.push(target.dispatchEvent(event));
        log.push(target.dispatchEvent(fromB[index]!));
      });
      log.push(fromA.concat(fromB).map((event) => snapshot(event, label)));
      log.push(
        fromA.concat(fromB).map((event) => (event as unknown as { detail: unknown }).detail),
      );
      return log;
    });
    expect(transcript.length).toBeGreaterThan(20);
  });

  it("keeps event state when the target node is adopted into another Window", () => {
    expectSameAsJsdom((a, b) => {
      const label = labeller(names(a, b));
      const moved = b.document.getElementById("t")!;
      const log: Transcript = [];
      moved.addEventListener("click", (event) => log.push(snapshot(event, label)));
      a.document
        .getElementById("outer")!
        .addEventListener("click", (event) =>
          log.push(["ancestor", label(event.currentTarget), label(event.target)]),
        );
      const early = new b.MouseEvent("click", { bubbles: true, clientX: 4 });
      a.document.getElementById("outer")!.append(a.document.adoptNode(moved));
      log.push(moved.dispatchEvent(early));
      log.push(moved.dispatchEvent(new a.MouseEvent("click", { bubbles: true, clientX: 9 })));
      log.push(moved.dispatchEvent(new b.PointerEvent("click", { bubbles: true, pointerId: 5 })));
      (moved as unknown as { click(): void }).click();
      return log;
    });
  });

  it("reinitializes and cancels another Window's events through this Window's members", () => {
    expectSameAsJsdom((a, b) => {
      const label = labeller(names(a, b));
      const event = new b.Event("x", { cancelable: true });
      a.Event.prototype.initEvent.call(event, "y", true, true);
      a.Event.prototype.preventDefault.call(event);
      const custom = new b.CustomEvent("x");
      a.CustomEvent.prototype.initCustomEvent.call(custom, "z", true, false, 7);
      const ui = new b.UIEvent("x");
      a.UIEvent.prototype.initUIEvent.call(ui, "u", false, true, b, 3);
      const mouse = new b.MouseEvent("x");
      a.MouseEvent.prototype.initMouseEvent.call(
        mouse,
        "m",
        true,
        true,
        b,
        1,
        2,
        3,
        4,
        5,
        true,
        false,
        true,
        false,
        1,
        b.document.body,
      );
      return [event, custom, ui, mouse].map((item) => snapshot(item, label));
    });
  });

  it("brand-checks getters against events of other Windows and interfaces, plain objects and nodes", () => {
    // Given: every converted getter of Window a and receivers from both Windows and of every kind.
    // When: each getter is called with each receiver.
    // Then: values and thrown error types match jsdom, so a shared record never answers for the wrong interface.
    expectSameAsJsdom((a, b) => {
      const label = labeller(names(a, b));
      const members: [string, string][] = [
        ["Event", "type"],
        ["Event", "bubbles"],
        ["Event", "cancelable"],
        ["Event", "composed"],
        ["Event", "defaultPrevented"],
        ["Event", "target"],
        ["Event", "cancelBubble"],
        ["Event", "currentTarget"],
        ["Event", "eventPhase"],
        ["Event", "srcElement"],
        ["UIEvent", "detail"],
        ["UIEvent", "view"],
        ["UIEvent", "which"],
        ["MouseEvent", "clientX"],
        ["MouseEvent", "buttons"],
        ["MouseEvent", "ctrlKey"],
        ["MouseEvent", "relatedTarget"],
        ["PointerEvent", "pointerId"],
        ["PointerEvent", "pointerType"],
        ["CustomEvent", "detail"],
      ];
      const receivers = (w: Window) => [
        new w.Event("e", { bubbles: true }),
        new w.UIEvent("u", { detail: 2, view: w }),
        new w.MouseEvent("m", { clientX: 3, buttons: 1, ctrlKey: true }),
        new w.PointerEvent("p", { pointerId: 4, pointerType: "pen" }),
        new w.CustomEvent("c", { detail: "d" }),
        new w.KeyboardEvent("k", { key: "a" }),
        new w.FocusEvent("f"),
      ];
      const all = [...receivers(a), ...receivers(b), {}, a.document.body, b.document.body];
      const methods = ["composedPath", "stopPropagation", "stopImmediatePropagation"] as const;
      return [
        ...members.map(([name, member]) => {
          const getter = Object.getOwnPropertyDescriptor(
            (a as unknown as Record<string, { prototype: object }>)[name]!.prototype,
            member,
          )!.get!;
          return [name, member, all.map((receiver) => attempt(() => getter.call(receiver), label))];
        }),
        ...methods.map((method) => [
          method,
          all.map((receiver) =>
            attempt(() => Reflect.apply(a.Event.prototype[method], receiver, []), label),
          ),
        ]),
      ];
    });
  });
});
