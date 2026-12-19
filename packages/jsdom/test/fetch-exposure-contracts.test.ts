// Pins that a Window has no fetch, Request or Response unless asked, as on jsdom: test setups install their
// own only when `fetch` is missing, and would otherwise get Node's classes from outside the test environment.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

const names = ["fetch", "Request", "Response", "Headers", "FormData", "AbortController"];
const present = (window: object | undefined): unknown => {
  if (!window) throw new Error("Expected a Window");
  return Object.fromEntries(names.map((name) => [name, name in window]));
};

describe("fetch exposure contracts", () => {
  it.each([{}, { runScripts: "dangerously" }])(
    "should expose the same fetch globals as jsdom by default with %o",
    (options) => {
      // Given: the same document with a frame on both engines.
      const markup = "<iframe></iframe>";
      const expected = new reference.JSDOM(markup, options).window;
      const actual = new JSDOM(markup, options).window;
      try {
        // When / Then: the Window and its frame have fetch, Request and Response exactly where jsdom has them.
        expect(present(actual)).toEqual(present(expected));
        expect(present(Reflect.get(actual, 0))).toEqual(present(Reflect.get(expected, 0)));
        expect(Reflect.get(actual, "fetch")).toBeUndefined();
      } finally {
        expected.close();
        actual.close();
      }
    },
  );

  it("should expose a working fetch, Request and Response when asked", async () => {
    // Given: a Window created with the opt-in.
    const { window } = new JSDOM("<iframe></iframe>", {
      url: "http://localhost/",
      exposeFetch: true,
    });
    try {
      // When: the three are used from the Window and looked up in its frame.
      const Request: unknown = Reflect.get(window, "Request");
      const fetch: unknown = Reflect.get(window, "fetch");
      if (typeof Request !== "function" || typeof fetch !== "function")
        throw new Error("Expected fetch and Request");
      const request: unknown = Reflect.construct(Request, ["/x"]);
      const response: unknown = await Reflect.apply(fetch, window, ["data:text/plain,hello"]);
      // Then: they work against the Window's URL, and the frame has them too.
      expect(Reflect.get(request ?? {}, "url")).toBe("http://localhost/x");
      expect(response).toBeInstanceOf(Reflect.get(window, "Response"));
      expect(present(Reflect.get(window, 0))).toEqual(
        Object.fromEntries(names.map((name) => [name, true])),
      );
    } finally {
      window.close();
    }
  });
});
