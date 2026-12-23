// Test environments overwrite Node's globals with getters that delegate to the Window; the Window must keep reaching Node's own classes, not itself.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));

/** Runs `body` in a fresh process after publishing the Window's globals the way Vitest's jsdom environment does: one key at a time, reading each from the Window first. */
function inPopulatedProcess(body: string): unknown {
  const script = `
    const { JSDOM } = require(${JSON.stringify(entry)});
    const NativeRequest = globalThis.Request;
    const { window } = new JSDOM("", { url: "http://localhost/", exposeFetch: true });
    const keys = ["Event", "Headers", "AbortController", "AbortSignal", "Request", "Response", "FormData",
      "ReadableStream", "WritableStream", "TransformStream", "WebSocket", "URL", "DOMException"];
    for (const key of keys) {
      void typeof window[key];
      Object.defineProperty(globalThis, key, { configurable: true, get: () => window[key] });
    }
    const result = (() => { ${body} })();
    console.log(JSON.stringify(result));
  `;
  return JSON.parse(execFileSync(process.execPath, ["-e", script], { encoding: "utf8" }));
}

describe("Window globals published over Node's globals", () => {
  it("should resolve every overwritten global to a constructor instead of recursing", () => {
    // Given: Node's globals replaced by getters that read the Window
    // When: each one is read through the global object
    const kinds = inPopulatedProcess(`
      return Object.fromEntries(keys.map((key) => {
        try { return [key, typeof globalThis[key]]; } catch (error) { return [key, error.message]; }
      }));
    `);

    // Then: all of them are constructors
    expect(kinds).toEqual({
      Event: "function",
      Headers: "function",
      AbortController: "function",
      AbortSignal: "function",
      Request: "function",
      Response: "function",
      FormData: "function",
      ReadableStream: "function",
      WritableStream: "function",
      TransformStream: "function",
      WebSocket: "function",
      URL: "function",
      DOMException: "function",
    });
  });

  it("should run abort listeners when a controller first built after the overwrite aborts", () => {
    // Given: an AbortController created only after the globals were replaced
    // When: it aborts with a listener and a fetch-style consumer attached
    const outcome = inPopulatedProcess(`
      const controller = new AbortController();
      const seen = [];
      controller.signal.addEventListener("abort", (event) => seen.push(event.type + ":" + (event instanceof window.Event)));
      try { controller.abort(); } catch (error) { seen.push(error.message); }
      return { seen, aborted: controller.signal.aborted, reason: controller.signal.reason.name };
    `);

    // Then: the listener ran once with a Window event
    expect(outcome).toEqual({ seen: ["abort:true"], aborted: true, reason: "AbortError" });
  });

  it("should build requests, responses and headers after the overwrite", () => {
    // Given: fetch classes that Node creates on first read, read only after the overwrite
    // When: page code constructs them
    const outcome = inPopulatedProcess(`
      const headers = new Headers({ a: "1" });
      const request = new Request("http://localhost/x", { headers });
      const response = new Response("body", { status: 201 });
      return { header: request.headers.get("a"), url: request.url, status: response.status,
        requestIsWindows: request instanceof window.Request };
    `);

    // Then: they behave as the Window's classes
    expect(outcome).toEqual({
      header: "1",
      url: "http://localhost/x",
      status: 201,
      requestIsWindows: true,
    });
  });

  it("should copy a native Request passed to the Window's Request after the overwrite", () => {
    // Given: a request built with Node's own class, from before the globals were replaced
    // When: page code copies it, and copies that copy
    const outcome = inPopulatedProcess(`
      const copy = new Request(new NativeRequest("http://localhost/a", { method: "POST", body: "x" }));
      const again = new Request(copy);
      return [copy, again].map(({ method, url }) => method + " " + url);
    `);

    // Then: both keep its URL and method
    expect(outcome).toEqual(["POST http://localhost/a", "POST http://localhost/a"]);
  });

  it("should serve a second Window created after the overwrite", () => {
    // Given: globals already delegating to the first Window
    // When: a second Window is created and its fetch classes are read
    const outcome = inPopulatedProcess(`
      const second = new JSDOM("", { url: "http://localhost/", exposeFetch: true }).window;
      const controller = new second.AbortController();
      let fired = 0;
      controller.signal.addEventListener("abort", () => fired++);
      controller.abort();
      return { headers: typeof second.Headers, request: new second.Request("http://localhost/y").url, fired };
    `);

    // Then: they resolve without reaching the first Window's getters in a loop
    expect(outcome).toEqual({ headers: "function", request: "http://localhost/y", fired: 1 });
  });
});
