// Checks redirect-origin state, HTTP authentication, request metadata, bad ports and credential
// redirects at real local HTTP boundaries.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole, requestInterceptor } from "@run-dom/jsdom";
const require = createRequire(import.meta.url);
const reference: {
  JSDOM: typeof JSDOM;
  VirtualConsole: typeof VirtualConsole;
  requestInterceptor: typeof requestInterceptor;
} = require("jsdom");
type XHR = InstanceType<JSDOM["window"]["XMLHttpRequest"]>;
async function completed(request: XHR): Promise<void> {
  await new Promise<void>((resolve) => {
    request.onloadend = () => resolve();
    request.send();
  });
}
async function serve(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
  port = 0,
) {
  const server = createServer(handler);
  let connections = 0;
  server.on("connection", () => connections++);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected HTTP address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    connections: () => connections,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

// Fetch "bad port" members that an unprivileged local test can usually bind, tried in order.
const badPortCandidates = [6665, 6666, 6667, 6668, 6669, 6000];
async function serveBadPort(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  for (const port of badPortCandidates) {
    try {
      return await serve(handler, port);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error)) throw error;
    }
  }
  return undefined;
}
const noBadPort = "no Fetch bad port could be bound on 127.0.0.1";
const allowAll = (_request: IncomingMessage, response: ServerResponse) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "*");
  response.end("reached");
};

// Synchronous XHR blocks this thread, so its servers run in a Worker.
async function serveInWorker() {
  const { Worker } = await import("node:worker_threads");
  const worker = new Worker(
    `
    const { parentPort } = require("node:worker_threads");
    const http = require("node:http");
    let badConnections = 0;
    let targetHits = 0;
    const allow = (response) => response.setHeader("Access-Control-Allow-Origin", "*");
    const target = http.createServer((request, response) => { targetHits++; allow(response); response.end("reached"); });
    const redirect = http.createServer((request, response) => {
      allow(response);
      response.writeHead(302, { Location: "http://u:p@127.0.0.1:" + target.address().port + "/x" }).end();
    });
    const bad = http.createServer((request, response) => { allow(response); response.end("reached"); });
    bad.on("connection", () => badConnections++);
    const listen = (server, port) => new Promise((resolve) => {
      server.once("error", () => resolve(undefined));
      server.listen(port, "127.0.0.1", () => resolve(server.address().port));
    });
    (async () => {
      await listen(target, 0);
      const redirectPort = await listen(redirect, 0);
      let badPort;
      for (const port of ${JSON.stringify(badPortCandidates)}) if ((badPort = await listen(bad, port))) break;
      parentPort.postMessage({ badPort, redirectPort });
    })();
    parentPort.on("message", () => parentPort.postMessage({ badConnections, targetHits }));
  `,
    { eval: true },
  );
  const [{ badPort, redirectPort }] = await once(worker, "message");
  return {
    badPort: typeof badPort === "number" ? badPort : undefined,
    redirectPort: Number(redirectPort),
    async counts(): Promise<{ badConnections: number; targetHits: number }> {
      worker.postMessage("counts");
      const [counts] = await once(worker, "message");
      return counts;
    },
    close: () => worker.terminate(),
  };
}

type Listenable = {
  addEventListener: (type: string, listener: () => void, options: { once: boolean }) => void;
};
function settled(element: Listenable): Promise<string> {
  return new Promise((resolve) => {
    element.addEventListener("load", () => resolve("load"), { once: true });
    element.addEventListener("error", () => resolve("error"), { once: true });
  });
}
async function outcome(request: XHR) {
  const events: string[] = [];
  for (const type of ["error", "load", "loadend"])
    request.addEventListener(type, () => events.push(type));
  await completed(request);
  return { status: request.status, readyState: request.readyState, events };
}
const networkError = { status: 0, readyState: 4, events: ["error", "loadend"] };
const loaded = { status: 200, readyState: 4, events: ["load", "loadend"] };

const providers = [
  {
    name: "RunDOM",
    Constructor: JSDOM,
    Console: VirtualConsole,
    intercept: requestInterceptor,
  },
  {
    name: "jsdom",
    Constructor: reference.JSDOM,
    Console: reference.VirtualConsole,
    intercept: reference.requestInterceptor,
  },
];

describe.each(providers)("$name HTTP transitions", ({ Constructor, Console }) => {
  it.each(["*", "null", "document"])(
    "retains an opaque CORS origin on a remote-to-local redirect with allow %s",
    async (allow) => {
      // Given: a cross-origin request redirects back to the initiating document origin.
      let localOrigin = "";
      const seen: (string | undefined)[] = [];
      const local = await serve((request, response) => {
        seen.push(request.headers.origin);
        response.setHeader(
          "Access-Control-Allow-Origin",
          allow === "document" ? localOrigin : allow,
        );
        response.end(request.headers.origin ?? "missing");
      });
      localOrigin = local.origin;
      const remote = await serve((request, response) => {
        response.writeHead(302, {
          "Access-Control-Allow-Origin": request.headers.origin ?? "*",
          Location: `${local.origin}/final`,
        });
        response.end();
      });
      const { window: w } = new Constructor("", {
        url: `${local.origin}/document`,
        virtualConsole: new Console(),
      });
      try {
        const request = new w.XMLHttpRequest();
        request.open("GET", `${remote.origin}/redirect`);
        // When/Then: redirect taint governs both the wire Origin and final CORS check.
        await completed(request);
        expect(seen).toEqual(["null"]);
        expect(request.status).toBe(allow === "document" ? 0 : 200);
        if (allow !== "document") expect(request.responseText).toBe("null");
      } finally {
        w.close();
        await remote.close();
        await local.close();
      }
    },
  );

  it("retains Basic authorization through a same-origin redirect after a challenge", async () => {
    // Given: authentication succeeds at the source before it redirects to the final resource.
    const authorization = "Basic " + Buffer.from("user:password").toString("base64");
    const server = await serve((request, response) => {
      if (request.url === "/start" && request.headers.authorization !== authorization)
        response.writeHead(401, { "WWW-Authenticate": 'Basic realm="source"' }).end();
      else if (request.url === "/start") response.writeHead(302, { Location: "/final" }).end();
      else response.end(request.headers.authorization ?? "missing");
    });
    const { window: w } = new Constructor("", { url: server.origin });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", "/start", true, "user", "password");
      // When/Then: same-origin redirect state retains the successful challenge response.
      await completed(request);
      expect(request.status).toBe(200);
      expect(request.responseText).toBe(authorization);
    } finally {
      w.close();
      await server.close();
    }
  });

  it("preserves an explicit content type when a 303 redirects an existing GET", async () => {
    // Given: a GET already has no body, so the 303 does not rewrite its method/body headers.
    const server = await serve((request, response) => {
      if (request.url === "/start") response.writeHead(303, { Location: "/final" }).end();
      else response.end(request.headers["content-type"] ?? "missing");
    });
    const { window: w } = new Constructor("", { url: server.origin });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", `${server.origin}/start`);
      request.setRequestHeader("Content-Type", "application/x-pony");
      // When/Then: an unchanged GET keeps the authored header.
      await completed(request);
      expect(request.responseText).toBe("application/x-pony");
    } finally {
      w.close();
      await server.close();
    }
  });

  it("retries a Basic challenge and retains explicit credentials when reusing an XHR", async () => {
    // Given: credentials supplied to open() are used only after a Basic challenge.
    const seen: (string | undefined)[] = [];
    const server = await serve((request, response) => {
      seen.push(request.headers.authorization);
      if (!request.headers.authorization)
        response.writeHead(401, { "WWW-Authenticate": 'Basic realm="example"' }).end("challenge");
      else response.end(request.headers.authorization);
    });
    const { window: w } = new Constructor("", { url: server.origin });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", `${server.origin}/auth`, true, "user", "pass");
      // When/Then: the challenge is transparent, and a later open without credentials can authenticate.
      await completed(request);
      expect(request.status).toBe(200);
      expect(request.responseText).toBe("Basic dXNlcjpwYXNz");
      expect(seen.slice(0, 2)).toEqual([undefined, "Basic dXNlcjpwYXNz"]);
      request.open("GET", `${server.origin}/auth`);
      await completed(request);
      expect(request.responseText).toBe("Basic dXNlcjpwYXNz");
      request.open("GET", `${server.origin}/auth`);
      request.setRequestHeader("Authorization", "Basic ZXhwbGljaXQ6cGFzcw==");
      await completed(request);
      expect(request.responseText).toBe("Basic ZXhwbGljaXQ6cGFzcw==");
    } finally {
      w.close();
      await server.close();
    }
  });

  it("uses the document URL for the XHR referrer independently of a base element", async () => {
    // Given: the document base URL changes relative request resolution, not the referrer source.
    const server = await serve((request, response) =>
      response.end(request.headers.referer ?? "missing"),
    );
    const { window: w } = new Constructor('<base href="/assets/">', {
      url: `${server.origin}/document?query`,
    });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", "resource");
      // When/Then: document metadata reaches the wire.
      await completed(request);
      expect(request.responseText).toBe(`${server.origin}/document?query`);
    } finally {
      w.close();
      await server.close();
    }
  });

  it.each([false, true])(
    "decodes compressed bytes with coherent progress when cross-origin=%s",
    async (crossOrigin) => {
      // Given: the HTTP representation has a compressed length distinct from its decoded size.
      const text = "compressible payload ".repeat(2048);
      const compressed = gzipSync(text);
      const server = await serve((_request, response) => {
        response.writeHead(200, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
          "Content-Encoding": "gzip",
          "Content-Length": compressed.byteLength,
        });
        response.end(compressed);
      });
      const { window: w } = new Constructor("", {
        url: crossOrigin ? "http://different.example/" : server.origin,
      });
      try {
        const request = new w.XMLHttpRequest();
        request.open("GET", server.origin);
        const progress: { loaded: number; total: number; lengthComputable: boolean }[] = [];
        request.addEventListener("loadend", (event) => {
          if (event instanceof w.ProgressEvent)
            progress.push({
              loaded: event.loaded,
              total: event.total,
              lengthComputable: event.lengthComputable,
            });
        });
        // When/Then: callers see decoded content and original metadata, with consistent byte accounting.
        await completed(request);
        expect(request.responseText).toBe(text);
        expect(request.getResponseHeader("content-encoding")).toBe(crossOrigin ? null : "gzip");
        expect(request.getResponseHeader("content-length")).toBe(String(compressed.byteLength));
        expect(progress).toHaveLength(1);
        const final = progress[0];
        if (!final) throw new Error("Expected loadend progress");
        if (final.lengthComputable) {
          expect(final.total).toBe(compressed.byteLength);
          expect(final.loaded).toBe(final.total);
        } else {
          expect(final.total).toBe(0);
          expect(final.loaded).toBe(Buffer.byteLength(text));
        }
      } finally {
        w.close();
        await server.close();
      }
    },
  );

  it("emits another LOADING notification when later response bytes arrive", async () => {
    // Given: a response has two chunks separated beyond the progress notification interval.
    const server = await serve((_request, response) => {
      response.write("first");
      setTimeout(() => response.end("second"), 80);
    });
    const { window: w } = new Constructor("", { url: server.origin });
    try {
      const request = new w.XMLHttpRequest();
      let loading = 0;
      request.onreadystatechange = () => {
        if (request.readyState === 3) loading++;
      };
      request.open("GET", server.origin);
      // When/Then: incremental readers receive an update even while the numeric state stays LOADING.
      await completed(request);
      expect(loading).toBeGreaterThan(1);
      expect(request.responseText).toBe("firstsecond");
    } finally {
      w.close();
      await server.close();
    }
  });

  it("emits zero-byte progress before DONE for an empty response", async () => {
    // Given: an empty chunked response has no computable content length.
    const server = await serve((_request, response) =>
      response.writeHead(200, { "Transfer-Encoding": "chunked" }).end(),
    );
    const { window: w } = new Constructor("", { url: server.origin });
    try {
      const request = new w.XMLHttpRequest();
      const order: string[] = [];
      request.onreadystatechange = () => order.push(String(request.readyState));
      for (const type of ["loadstart", "progress", "load", "loadend"])
        request.addEventListener(type, () => order.push(type));
      request.open("GET", server.origin);
      // When/Then: completion still publishes the final progress boundary before the DONE transition.
      await completed(request);
      expect(order).toEqual(["1", "loadstart", "2", "progress", "4", "load", "loadend"]);
    } finally {
      w.close();
      await server.close();
    }
  });

  it("finishes the original abort event sequence after upload handlers open a new request", async () => {
    // Given: abort processing reenters open/send on the same XHR during upload.onabort.
    const { window: w } = new Constructor();
    try {
      const request = new w.XMLHttpRequest();
      const order: string[] = [];
      request.upload.onloadstart = () => {
        order.push(`start:${request.readyState}`);
        request.abort();
        order.push(`after:${request.readyState}`);
      };
      request.upload.onabort = () => {
        order.push(`upload-abort:${request.readyState}`);
        request.open("GET", "data:,new");
        request.send();
      };
      request.onabort = () => order.push(`abort:${request.readyState}`);
      request.onloadend = () => order.push(`end:${request.readyState}`);
      // When/Then: the old operation delivers its remaining events without clearing the new active request.
      await new Promise<void>((resolve) => {
        request.onload = () => {
          order.push(`load:${request.readyState}`);
          resolve();
        };
        request.open("POST", "data:,old");
        request.send("body");
      });
      expect(order).toEqual([
        "start:1",
        "upload-abort:4",
        "abort:1",
        "end:1",
        "after:1",
        "load:4",
        "end:4",
      ]);
      expect(request.responseText).toBe("new");
    } finally {
      w.close();
    }
  });

  it("does not abort a completed replacement upload during reentrant DONE handling", async () => {
    // Given: the original request's DONE notification opens a new GET before abort delivery continues.
    const { window: w } = new Constructor();
    try {
      const request = new w.XMLHttpRequest();
      const events: string[] = [];
      let reopening = false;
      request.onloadstart = () => {
        if (!reopening) {
          reopening = true;
          request.abort();
        }
      };
      request.onreadystatechange = () => {
        if (reopening && request.readyState === 4) {
          request.onreadystatechange = null;
          request.open("GET", "data:,new");
          request.send();
        }
      };
      request.upload.onabort = () => events.push("upload-abort");
      request.upload.onloadend = () => events.push("upload-end");
      request.onabort = () => events.push("abort");
      // When/Then: the replacement GET has no pending upload, while the original request still emits abort.
      await new Promise<void>((resolve) => {
        request.onload = () => resolve();
        request.open("POST", "data:,old");
        request.send("body");
      });
      expect(events).toEqual(["abort"]);
      expect(request.responseText).toBe("new");
    } finally {
      w.close();
    }
  });

  it.each(["open", "send"])("rejects %s after the owning frame has been removed", (operation) => {
    // Given: the request's associated browsing context has been closed by removing its frame.
    const { window: w } = new Constructor("<iframe></iframe>");
    try {
      const frame = w.document.querySelector("iframe");
      if (!(frame instanceof w.HTMLIFrameElement) || !frame.contentWindow)
        throw new Error("Expected frame");
      const ChildXHR: typeof w.XMLHttpRequest = Reflect.get(frame.contentWindow, "XMLHttpRequest");
      const request = new ChildXHR();
      if (operation === "send") request.open("GET", "data:,text");
      frame.remove();
      // When/Then: neither starting nor sending a request silently uses the detached Window.
      expect(() =>
        operation === "open" ? request.open("GET", "data:,text") : request.send(),
      ).toThrow(expect.objectContaining({ name: "InvalidStateError" }));
    } finally {
      w.close();
    }
  });

  it("rejects forbidden method override tokens without rejecting quoted commas", async () => {
    // Given: method-override fields may not tunnel forbidden HTTP methods.
    const server = await serve((request, response) =>
      response.end(request.headers["x-http-method-override"] ?? "missing"),
    );
    const { window: w } = new Constructor("", { url: server.origin });
    try {
      for (const [value, expected] of [
        ["GET, trace", "missing"],
        ['",TRACE,",', '",TRACE,",'],
        ["GETTRACE", "GETTRACE"],
      ]) {
        const request = new w.XMLHttpRequest();
        request.open("POST", server.origin);
        request.setRequestHeader("X-HTTP-Method-Override", value ?? "");
        // When/Then: only unquoted forbidden method tokens suppress the complete field.
        await completed(request);
        expect(request.responseText).toBe(expected);
      }
    } finally {
      w.close();
      await server.close();
    }
  });

  it("marks native request lifecycle events trusted while authored dispatch stays untrusted", async () => {
    // Given: lifecycle dispatch originates inside the request implementation.
    const { window: w } = new Constructor();
    try {
      const request = new w.XMLHttpRequest();
      const trusted: boolean[] = [];
      for (const type of ["readystatechange", "loadstart", "progress", "load", "loadend"])
        request.addEventListener(type, (event) => trusted.push(event.isTrusted));
      request.open("GET", "data:,text");
      // When/Then: real transitions are trusted, but redispatching authored events is not.
      await completed(request);
      expect(trusted.length).toBeGreaterThanOrEqual(7);
      expect(trusted.every(Boolean)).toBe(true);
      request.dispatchEvent(new w.Event("progress"));
      expect(trusted.at(-1)).toBe(false);
    } finally {
      w.close();
    }
  });

  it("does not enable upload progress by registering listeners after send", async () => {
    // Given: the upload-listener flag is captured when sending begins.
    const server = await serve((request, response) => {
      request.resume();
      request.on("end", () => response.end("done"));
    });
    const { window: w } = new Constructor("", { url: server.origin });
    try {
      const request = new w.XMLHttpRequest();
      const uploadEvents: string[] = [];
      const finished = new Promise<void>((resolve) => {
        request.onloadend = () => resolve();
      });
      request.open("POST", server.origin);
      request.send("body");
      // When/Then: late callbacks do not retroactively enable upload events or preflight behavior.
      for (const type of ["progress", "load", "loadend"])
        request.upload.addEventListener(type, () => uploadEvents.push(type));
      await finished;
      expect(uploadEvents).toEqual([]);
      expect(request.responseText).toBe("done");
    } finally {
      w.close();
      await server.close();
    }
  });

  it("exposes ProgressEvent inherited initialization and prototype attributes", () => {
    // Given: ProgressEvent includes EventInit and numeric progress values.
    const { window: w } = new Constructor();
    try {
      const event = new w.ProgressEvent("progress", {
        bubbles: true,
        cancelable: true,
        loaded: 2,
        total: 3,
      });
      // When/Then: public readonly attributes live on the interface prototype.
      expect(event.bubbles).toBe(true);
      expect(event.cancelable).toBe(true);
      expect(event.loaded).toBe(2);
      expect(w.ProgressEvent.length).toBe(1);
      for (const name of ["lengthComputable", "loaded", "total"]) {
        expect(Object.hasOwn(event, name)).toBe(false);
        expect(Object.getOwnPropertyDescriptor(w.ProgressEvent.prototype, name)).toMatchObject({
          enumerable: true,
          configurable: true,
        });
      }
    } finally {
      w.close();
    }
  });
});

// jsdom 31.3.0 refuses a Fetch bad port on the request URL only, before user interceptors run.
describe.each(providers)("$name bad ports", ({ Constructor, Console, intercept }) => {
  it.for(["simple", "preflighted"])(
    "fails a %s XHR to a bad port as a network error without connecting",
    async (kind, { skip }) => {
      // Given: a server listens on a Fetch bad port, cross-origin to the document.
      const bad = await serveBadPort(allowAll);
      if (!bad) return skip(noBadPort);
      const { window: w } = new Constructor("", {
        url: "http://document.example/",
        virtualConsole: new Console(),
      });
      try {
        const request = new w.XMLHttpRequest();
        request.open("GET", `${bad.origin}/x`);
        if (kind === "preflighted") request.setRequestHeader("X-Custom", "1");
        // When/Then: neither the preflight nor the request reaches the port.
        expect(await outcome(request)).toEqual(networkError);
        expect(bad.connections()).toBe(0);
      } finally {
        w.close();
        await bad.close();
      }
    },
  );

  it("throws NetworkError from a synchronous XHR to a bad port without connecting", async ({
    skip,
  }) => {
    // Given: a server on a bad port in another thread, so the blocked caller cannot deadlock it.
    const server = await serveInWorker();
    try {
      if (server.badPort === undefined) return skip(noBadPort);
      const { window: w } = new Constructor("", { url: "http://document.example/" });
      try {
        const request = new w.XMLHttpRequest();
        request.open("GET", `http://127.0.0.1:${server.badPort}/x`, false);
        // When/Then: send() throws the network error and the port sees no connection.
        expect(() => request.send()).toThrowError(
          expect.objectContaining({ name: "NetworkError" }),
        );
        expect([request.status, request.readyState]).toEqual([0, 4]);
        expect((await server.counts()).badConnections).toBe(0);
      } finally {
        w.close();
      }
    } finally {
      await server.close();
    }
  });

  it.for(["script", "stylesheet", "iframe"])(
    "fires error for a %s subresource on a bad port without connecting",
    async (kind, { skip }) => {
      // Given: a document that loads subresources requests one from a bad port.
      const bad = await serveBadPort(allowAll);
      if (!bad) return skip(noBadPort);
      const { window: w } = new Constructor("", {
        url: "http://document.example/",
        resources: "usable",
        runScripts: "dangerously",
        virtualConsole: new Console(),
      });
      try {
        const element = w.document.createElement(kind === "stylesheet" ? "link" : kind);
        if (element instanceof w.HTMLLinkElement) {
          element.rel = "stylesheet";
          element.href = `${bad.origin}/style.css`;
        } else element.setAttribute("src", `${bad.origin}/resource`);
        const result = settled(element);
        const { body } = w.document;
        if (!body) throw new Error("Expected body");
        body.append(element);
        // When/Then: the element reports failure and the port sees no connection.
        expect(await result).toBe("error");
        expect(bad.connections()).toBe(0);
      } finally {
        w.close();
        await bad.close();
      }
    },
  );

  it("rejects fromURL for a bad port without connecting", async ({ skip }) => {
    // Given: the main document URL names a bad port.
    const bad = await serveBadPort(allowAll);
    if (!bad) return skip(noBadPort);
    try {
      // When/Then: navigation is refused before any request.
      await expect(Constructor.fromURL(`${bad.origin}/`)).rejects.toThrow(
        `URL uses a disallowed port: ${bad.port}`,
      );
      expect(bad.connections()).toBe(0);
    } finally {
      await bad.close();
    }
  });

  it("fails a WebSocket to a bad port with error and close 1006 without connecting", async ({
    skip,
  }) => {
    // Given: a WebSocket URL names a bad port.
    const bad = await serveBadPort(allowAll);
    if (!bad) return skip(noBadPort);
    const { window: w } = new Constructor("", { url: "http://document.example/" });
    try {
      const events: string[] = [];
      // When: construction succeeds, then the connection fails asynchronously.
      const socket = new w.WebSocket(`ws://127.0.0.1:${bad.port}/`);
      await new Promise<void>((resolve) => {
        socket.onerror = () => events.push("error");
        socket.onclose = (event) => {
          events.push(`close:${event.code}`);
          resolve();
        };
      });
      // Then: the failure is observable and the port sees no connection.
      expect(events).toEqual(["error", "close:1006"]);
      expect(bad.connections()).toBe(0);
    } finally {
      w.close();
      await bad.close();
    }
  });

  it("stores a WebSocket handshake's cookies before open and sends them on the next one", async () => {
    // Given: a server that sets an ordinary and an HttpOnly cookie with each handshake.
    const received: (string | undefined)[] = [];
    const server = createServer();
    server.on("upgrade", (request, socket) => {
      received.push(request.headers.cookie);
      const accept = createHash("sha1")
        .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.end(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSet-Cookie: seen=1\r\nSet-Cookie: hidden=1; HttpOnly\r\n\r\n`,
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected HTTP address");
    const { window: w } = new Constructor("", { url: `http://127.0.0.1:${address.port}/` });
    try {
      const opened: string[] = [];
      // When: two connections open in turn.
      for (let count = 0; count < 2; count++) {
        const socket = new w.WebSocket(`ws://127.0.0.1:${address.port}/`);
        socket.onopen = () => opened.push(w.document.cookie);
        await new Promise((resolve) => (socket.onclose = resolve));
      }
      // Then: scripts see only the ordinary cookie, and the second handshake carries both.
      expect(opened).toEqual(["seen=1", "seen=1"]);
      expect(received).toEqual([undefined, "seen=1; hidden=1"]);
    } finally {
      w.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("loads a same-origin frame into the Window that scripts already hold", async () => {
    // Given: a script that keeps a pending frame's initial Window and marks it.
    const server = await serve((_request, response) => {
      response.setHeader("Content-Type", "text/html");
      response.end("<title>loaded</title><p id=inside></p>");
    });
    const { window: w } = new Constructor("<body></body>", {
      url: `${server.origin}/`,
      resources: "usable",
    });
    try {
      const frame = w.document.createElement("iframe");
      if (!(frame instanceof w.HTMLIFrameElement)) throw new Error("Expected a frame");
      frame.src = "/frame.html";
      w.document.body?.append(frame);
      const held = frame.contentWindow;
      if (!held) throw new Error("Expected a frame Window");
      Reflect.set(held, "mark", "kept");
      // When: its document arrives.
      await new Promise((resolve) => frame.addEventListener("load", resolve));
      // Then: the kept Window shows it.
      expect(frame.contentWindow).toBe(held);
      expect(Reflect.get(held, "mark")).toBe("kept");
      expect(frame.contentDocument).toBe(held.document);
      const page = held.document as typeof w.document;
      expect(page.title).toBe("loaded");
      expect(page.readyState).toBe("complete");
      expect(page.URL).toBe(`${server.origin}/frame.html`);
      expect(page.getElementById("inside")?.localName).toBe("p");
    } finally {
      w.close();
      await server.close();
    }
  });

  it("refuses a bad port before user interceptors, but not an elided default port", async () => {
    // Given: an interceptor that would answer every request.
    const seen: string[] = [];
    const { window: w } = new Constructor("", {
      url: "http://document.example/",
      virtualConsole: new Console(),
      resources: {
        interceptors: [
          intercept((request) => {
            seen.push(request.url);
            return new Response("intercepted", { headers: { "Access-Control-Allow-Origin": "*" } });
          }),
        ],
      },
    });
    try {
      const outcomes = [];
      for (const url of ["http://127.0.0.1:6665/", "http://127.0.0.1:0/", "http://127.0.0.1:80/"]) {
        const request = new w.XMLHttpRequest();
        request.open("GET", url);
        outcomes.push(await outcome(request));
      }
      // When/Then: explicit bad ports fail unseen; ":80" is the elided default, not port 0.
      expect(outcomes).toEqual([networkError, networkError, loaded]);
      expect(seen).toEqual(["http://127.0.0.1/"]);
    } finally {
      w.close();
    }
  });

  it("follows a redirect to a bad port, since only the request URL is checked", async ({
    skip,
  }) => {
    // Given: an allowed port redirects to a bad one.
    const bad = await serveBadPort(allowAll);
    if (!bad) return skip(noBadPort);
    const badOrigin = bad.origin;
    const start = await serve((_request, response) =>
      response
        .writeHead(302, { "Access-Control-Allow-Origin": "*", Location: `${badOrigin}/after` })
        .end(),
    );
    const { window: w } = new Constructor("", { url: start.origin });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", `${start.origin}/start`);
      // When/Then: jsdom 31.3.0 applies the check once, so the redirect hop connects.
      expect(await outcome(request)).toEqual(loaded);
      expect(bad.connections()).toBe(1);
    } finally {
      w.close();
      await start.close();
      await bad.close();
    }
  });
});

// Fetch HTTP-redirect fetch: a CORS-tainted redirect target may not carry credentials.
describe.each(providers)("$name credential redirects", ({ Constructor, Console }) => {
  async function servers() {
    const target = await serve(allowAll);
    const remote = await serve((request, response) => {
      const host = (origin: string) => origin.slice("http://".length);
      const location: Record<string, string> = {
        "/userinfo": `http://u:p@${host(target.origin)}/x`,
        "/username": `http://u@${host(target.origin)}/x`,
        "/password": `http://:p@${host(target.origin)}/x`,
        "/same-remote": `http://u:p@${host(remote.origin)}/reached`,
        "/home-userinfo": `http://u:p@${host(local.origin)}/final`,
        "/back": `${local.origin}/home`,
      };
      const next = location[request.url ?? ""];
      response.setHeader("Access-Control-Allow-Origin", "*");
      if (next) response.writeHead(302, { Location: next }).end();
      else response.end(request.url === "/reached" ? "unexpected" : "remote");
    });
    const local = await serve((request, response) => {
      const host = (origin: string) => origin.slice("http://".length);
      const location: Record<string, string> = {
        "/same-origin": `http://u:p@${host(local.origin)}/final`,
        "/to-remote": `http://u:p@${host(target.origin)}/x`,
        "/hop1": `${remote.origin}/userinfo`,
        "/via-remote": `${remote.origin}/home-userinfo`,
        "/via-remote-back": `${remote.origin}/back`,
        "/home": `http://u:p@${host(local.origin)}/final`,
      };
      const next = location[request.url ?? ""];
      response.setHeader("Access-Control-Allow-Origin", "*");
      if (next) response.writeHead(302, { Location: next }).end();
      else response.end("local");
    });
    return {
      target,
      remote,
      local,
      async close() {
        await target.close();
        await remote.close();
        await local.close();
      },
    };
  }

  it.each([
    ["a cross-origin response", "remote", "/userinfo"],
    ["a cross-origin response to a username only", "remote", "/username"],
    ["a cross-origin response to a password only", "remote", "/password"],
    ["a cross-origin response to its own origin", "remote", "/same-remote"],
    ["a chain tainted on hop 1", "local", "/hop1"],
  ] as const)("fails when %s redirects to a URL with credentials", async (_case, server, path) => {
    // Given: a CORS-tainted request is redirected to a target carrying userinfo.
    const all = await servers();
    const { window: w } = new Constructor("", {
      url: `${all.local.origin}/document`,
      virtualConsole: new Console(),
    });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", `${all[server].origin}${path}`);
      // When/Then: the redirect is a network error and the target is never requested.
      expect(await outcome(request)).toEqual(networkError);
      expect(all.target.connections()).toBe(0);
      expect(request.responseText).toBe("");
    } finally {
      w.close();
      await all.close();
    }
  });

  it.each([
    ["a same-origin response to its own origin", "/same-origin"],
    ["a same-origin response to another origin", "/to-remote"],
    ["a cross-origin hop back to the document origin", "/via-remote"],
    ["a document-origin response after a cross-origin hop", "/via-remote-back"],
  ])("follows %s redirecting to a URL with credentials", async (_case, path) => {
    // Given: jsdom checks only a cross-origin response that started cross-origin or targets
    // another origin; these redirects fall outside that rule.
    const all = await servers();
    const { window: w } = new Constructor("", { url: `${all.local.origin}/document` });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", `${all.local.origin}${path}`);
      // When/Then: jsdom 31.3.0 follows it.
      expect(await outcome(request)).toEqual(loaded);
    } finally {
      w.close();
      await all.close();
    }
  });

  it("follows a non-CORS script redirect to a URL with credentials", async () => {
    // Given: a script element load is not a CORS-mode request.
    const all = await servers();
    const { window: w } = new Constructor("", {
      url: `${all.local.origin}/document`,
      resources: "usable",
      runScripts: "dangerously",
      virtualConsole: new Console(),
    });
    try {
      const script = w.document.createElement("script");
      script.setAttribute("src", `${all.remote.origin}/userinfo`);
      const result = settled(script);
      const { body } = w.document;
      if (!body) throw new Error("Expected body");
      body.append(script);
      // When/Then: the redirect target is fetched.
      expect(await result).toBe("load");
      expect(all.target.connections()).toBe(1);
    } finally {
      w.close();
      await all.close();
    }
  });

  it("throws NetworkError from a synchronous cross-origin redirect to credentials", async () => {
    // Given: servers in another thread; the redirect target carries userinfo.
    const server = await serveInWorker();
    try {
      const { window: w } = new Constructor("", { url: "http://document.example/" });
      try {
        const request = new w.XMLHttpRequest();
        request.open("GET", `http://127.0.0.1:${server.redirectPort}/`, false);
        // When/Then: send() throws and the target is never requested.
        expect(() => request.send()).toThrowError(
          expect.objectContaining({ name: "NetworkError" }),
        );
        expect((await server.counts()).targetHits).toBe(0);
      } finally {
        w.close();
      }
    } finally {
      await server.close();
    }
  });
});

// Fetch prohibits authentication retries for CORS-tainted responses; pinned jsdom differs here.
describe("RunDOM CORS authentication", () => {
  it("does not answer a cross-origin Basic challenge with retained credentials", async () => {
    // Given: even withCredentials does not enable HTTP authentication retries for a CORS response.
    const seen: (string | undefined)[] = [];
    const local = await serve((_request, response) => response.end("local"));
    const remote = await serve((request, response) => {
      seen.push(request.headers.authorization);
      response.setHeader("Access-Control-Allow-Origin", local.origin);
      response.setHeader("Access-Control-Allow-Credentials", "true");
      if (!request.headers.authorization)
        response.writeHead(401, { "WWW-Authenticate": 'Basic realm="remote"' }).end("challenge");
      else response.end("unexpected retry");
    });
    const { window: w } = new JSDOM("", { url: local.origin });
    try {
      const request = new w.XMLHttpRequest();
      request.open("GET", remote.origin, true, "user", "pass");
      request.withCredentials = true;
      // When/Then: the CORS response exposes its 401 without a credential retry.
      await completed(request);
      expect(request.status).toBe(401);
      expect(seen).toEqual([undefined]);
    } finally {
      w.close();
      await remote.close();
      await local.close();
    }
  });
});
