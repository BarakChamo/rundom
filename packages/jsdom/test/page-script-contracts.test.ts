// Runs the same page scripts in RunDOM and the installed jsdom, so Web IDL conversions, event handlers and document loading keep jsdom's behaviour.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as rundom from "@run-dom/jsdom";

type Implementation = Pick<typeof rundom, "JSDOM" | "VirtualConsole">;
const reference: Implementation = createRequire(import.meta.url)("jsdom");

/** Runs a script that calls `log(...values)` and returns what it logged. */
async function run(implementation: Implementation, markup: string, script: string) {
  const { window } = new implementation.JSDOM(markup, {
    runScripts: "dangerously",
    resources: "usable",
    url: "https://example.test/",
    virtualConsole: new implementation.VirtualConsole(),
  });
  const logged: string[] = [];
  Object.assign(window, {
    log: (...values: unknown[]) => logged.push(values.map(String).join(" ")),
  });
  await window.eval(`(async () => {
    const thrown = (run) => { try { run(); return "nothing"; } catch (error) {
      return [error.name, error instanceof TypeError].join();
    } };
    ${script}
  })()`);
  window.close();
  return logged;
}

type Case = readonly [name: string, script: string, markup?: string];

const webIDL: readonly Case[] = [
  [
    "defines the members of Blob, File, FormData and Headers on their own prototypes",
    `for (const type of [Blob, File, FormData, Headers]) {
       const names = Object.keys(type.prototype).filter((name) => name !== "stream");
       log(type.name, names.sort().join(), Object.hasOwn(type.prototype, Symbol.toStringTag));
     }`,
  ],
  [
    "converts character data with null as empty and rejects symbols",
    `const text = document.createTextNode("a");
     text.data = null; log(JSON.stringify(text.data));
     log(thrown(() => { text.data = Symbol(); }).split(",")[0]);
     log(thrown(() => { document.body.textContent = Symbol(); }).split(",")[0]);`,
  ],
  [
    "keeps dataset and slot apart from namespaced attributes",
    `const div = document.createElement("div");
     div.setAttributeNS("urn:x", "data-a", "namespaced"); div.setAttributeNS("urn:x", "slot", "s");
     div.dataset.a = "own"; log(div.attributes.length, div.getAttributeNS(null, "data-a"), JSON.stringify(div.slot));
     delete div.dataset.a; log(div.attributes.length);`,
  ],
  [
    "gives a lone selected option when multiple goes, and asks again when an option is enabled",
    `const [first, second] = document.querySelectorAll("select");
     first.removeAttribute("multiple"); log([...first.options].map((o) => o.selected));
     log(second.value); second.options[0].disabled = false; log(second.value);`,
    `<select multiple><option selected disabled>a<option selected>b</select><select><option disabled>c<option disabled>d</select>`,
  ],
  [
    "leaves images out of option text",
    `const option = document.createElement("option"); const image = new Image();
     image.append("image text"); option.append("before", image, " after");
     log(option.text, option.value, option.label);`,
  ],
  [
    "parses image dimensions without image data",
    `for (const value of ["10px", "50%", "-10", " +7", "x", "4294967296"]) {
       const image = new Image(); image.setAttribute("width", value); log(value, image.width);
     }`,
  ],
  [
    "treats capture and clear methods as no-ops",
    `log(document.clear(), document.captureEvents(), document.releaseEvents(),
         window.captureEvents(), window.releaseEvents());`,
  ],
  [
    "accepts only the mouse as an active pointer",
    `const { body } = document; const loose = document.createElement("p");
     log(body.setPointerCapture(1), body.hasPointerCapture(1), body.releasePointerCapture(1));
     log(thrown(() => body.setPointerCapture(2)), thrown(() => loose.setPointerCapture(1)));`,
  ],
  [
    "forwards an assigned style through the attribute's own getter",
    `const div = document.createElement("div"); const fake = { cssText: "" };
     const { set } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "style");
     Object.defineProperty(div, "style", { get: () => fake, set, configurable: true });
     div.style = "color: red"; log(fake.cssText);
     Object.defineProperty(div, "style", { get: () => null, set });
     log(thrown(() => { div.style = "color: red"; }).split(",")[0]);`,
  ],
  [
    "exposes NodeFilter as a function that cannot be called",
    `const own = Object.getOwnPropertyDescriptor(window, "NodeFilter");
     log(typeof NodeFilter, NodeFilter.name, NodeFilter.length, own.writable, own.enumerable,
         Object.hasOwn(NodeFilter, "prototype"), NodeFilter.SHOW_TEXT);
     log(thrown(() => NodeFilter()).split(",")[0]);`,
  ],
  [
    "defines an assigned interface on the receiver",
    `const heir = Object.create(window); const value = () => {};
     heir.Blob = value; heir.Location = value;
     log(heir.Blob === value, window.Blob === value, window.Location === value);`,
  ],
  [
    "answers indexed properties of a select like a legacy platform object",
    `const select = document.querySelector("select"); select.extra = 1;
     const own = Object.getOwnPropertyDescriptor(select, "0");
     log(own.value === select.options[0], own.writable, own.enumerable, own.configurable);
     log(Object.getOwnPropertyDescriptor(select, "5"), Object.keys(select).join());
     document.body.attributes.extra = 1; log(Reflect.ownKeys(document.body.attributes).join());`,
    `<body id="i"><select><option>a<option>b</select>`,
  ],
  [
    "returns Blob, URLSearchParams and Headers results of the Window's realm",
    `const blob = new Blob(["ab"]); const file = new File(["cd"], "n.txt", { lastModified: 5 });
     const iteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
     log(await blob.arrayBuffer() instanceof ArrayBuffer, await blob.slice(1).bytes() instanceof Uint8Array);
     log(file instanceof Blob, file.name, file.lastModified, await file.text(), String(file));
     for (const iterator of [new URLSearchParams("a=1").entries(), new Headers({ b: "2" }).entries()]) {
       log(Object.getPrototypeOf(Object.getPrototypeOf(iterator)) === iteratorPrototype);
       log(JSON.stringify([...iterator]));
     }
     log(new URL("https://a.test/?q=1").searchParams instanceof URLSearchParams);
     let reads = 0;
     new URLSearchParams({ get [Symbol.iterator]() { reads++; return [][Symbol.iterator]; }, length: 0 });
     log(reads);`,
  ],
  [
    "rejects foreign receivers but lets lenient handlers ignore them",
    `const { set } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "onmouseenter");
     log(set.call({}, null), set.call(undefined, null));
     log(thrown(() => new Proxy(document.body, {}).addEventListener("x", () => {})));
     log(thrown(() => new ShadowRoot()).split(",")[0]);`,
  ],
  [
    "gives each interface its own handler accessors",
    `const accessor = (type) => Object.getOwnPropertyDescriptor(type.prototype, "onload")?.get;
     log(accessor(HTMLElement) === accessor(SVGElement), accessor(HTMLElement) === accessor(Document));`,
  ],
  [
    "lists the sheets of a connected shadow root only",
    `const host = document.createElement("div"); const root = host.attachShadow({ mode: "open" });
     root.innerHTML = "<style>p {}</style>"; log(root.styleSheets.length);
     document.body.append(host); log(root.styleSheets.length);`,
  ],
  [
    "converts a timer handler to a string when the timer is set",
    `const order = []; let done; const finished = new Promise((resolve) => { done = resolve; });
     window.note = (value) => { order.push(value); if (order.length === 2) done(); };
     setTimeout({ toString() { setTimeout("note('first')"); return "note('second')"; } });
     await finished; log(order.join());`,
  ],
  [
    "keeps the page's own File objects in FormData",
    `const file = new File([1], "a", { lastModified: 123 }); const data = new FormData(document.forms[0]);
     log(file instanceof File, File.name, data.get("f").constructor === File, data.get("f").type);
     data.set("f", file); data.append("f", file, "renamed"); data.append("b", new Blob(["1"]));
     log(data.get("f") === file, data.getAll("f")[1].name, data.getAll("f")[1].lastModified, data.get("b").name);
     data.forEach((value, name) => log(name, value.constructor === File));
     for (const [name, value] of data) log(name, value === file);
     for (const act of [() => data.append("a"), () => data.set("a", "b", "c")]) try { act(); } catch (error) { log(error instanceof TypeError); }`,
    `<form><input type="file" name="f"></form>`,
  ],
];

const eventHandlers: readonly Case[] = [
  [
    "fires its own events without the public dispatchEvent",
    `const seen = [];
     EventTarget.prototype.dispatchEvent = () => { seen.push("public"); };
     addEventListener("error", (event) => { seen.push("error"); event.preventDefault(); });
     addEventListener("message", () => seen.push("message"));
     const input = document.createElement("input"); input.type = "checkbox"; document.body.append(input);
     input.addEventListener("change", () => seen.push("change")); input.click();
     input.addEventListener("focus", () => seen.push("focus")); input.focus();
     reportError(new Error("x")); postMessage(1, "*");
     const reader = new FileReader(); reader.readAsText(new Blob(["a"]));
     await new Promise((done) => { reader.onload = done; }); await new Promise((done) => setTimeout(done, 50)); log(seen.sort().join());`,
  ],
  [
    "keeps an object handler without calling it",
    `const button = document.createElement("button"); const handler = { handleEvent() { log("called"); } };
     button.onclick = handler; log(button.onclick === handler); button.click();
     button.onclick = 5; log(button.onclick);`,
  ],
  [
    "reports an uncallable handleEvent with the Window's own TypeError",
    `const errors = []; addEventListener("error", (event) => { errors.push(event.error); event.preventDefault(); });
     const target = new EventTarget(); target.addEventListener("x", { handleEvent: 1 });
     target.dispatchEvent(new Event("x")); log(errors.length, errors[0] instanceof TypeError);`,
  ],
  [
    "passes an ErrorEvent's five values to a body handler set by markup",
    `document.body.outerHTML = "<body onerror='log(arguments.length, message)'></body>".replace("message", "event");
     log(onerror.length); dispatchEvent(new ErrorEvent("error", { message: "m" }));`,
  ],
  [
    "clears a handler that does not compile and reports the document's URL",
    `addEventListener("error", (event) => { log(event.filename, event.isTrusted, event.error.name); event.preventDefault(); });
     const paragraph = document.createElement("p"); paragraph.setAttribute("onclick", "{");
     log(paragraph.onclick, paragraph.onclick);`,
  ],
  [
    "replaces an earlier script's window.onerror with the body attribute",
    `log(window.onerror);`,
    `<script>window.onerror = () => log("ran");</script><body onerror="{">`,
  ],
  [
    "reports any value, reading properties of native errors only",
    `addEventListener("error", (event) => {
       log(event.message, event.error === value, event.lineno > 0, event.isTrusted); event.preventDefault();
     });
     let value; reportError(value); value = new TypeError(); reportError(value);
     value = { get name() { log("read"); return "n"; }, get message() { log("read"); return "m"; } };
     reportError(value); log(thrown(() => reportError()));`,
  ],
  [
    "retargets a toggle event's source for each listener and after dispatch",
    `const host = document.createElement("div"); document.body.append(host);
     const source = document.createElement("i"); const root = host.attachShadow({ mode: "open" });
     root.append(source); let inside;
     source.addEventListener("toggle", (event) => { inside = event.source; });
     const event = new ToggleEvent("toggle", { composed: true, source }); source.dispatchEvent(event);
     log(inside === source, event.source === host);`,
  ],
  [
    "counts one required argument in event constructors and rejects null ports",
    `log(UIEvent.length, MouseEvent.length, KeyboardEvent.length, ToggleEvent.length, SubmitEvent.length);
     log(thrown(() => new MessageEvent("m", { ports: null })).split(",")[0]);
     log(thrown(() => new MessageEvent("m").initMessageEvent("m", false, false, null, "", "", null, null)).split(",")[0]);`,
  ],
];

const frameCases: readonly Case[] = [
  [
    "loads blank addresses during insertion, one frame at a time",
    `const fragment = document.createDocumentFragment(); const names = [];
     for (const src of [null, "", "about:blank?query#hash", "https://:80/"]) {
       const frame = document.createElement("iframe"); if (src !== null) frame.src = src;
       frame.onload = ({ isTrusted, bubbles, cancelable }) => log(frames.length, frame.contentDocument.readyState,
         frame.contentWindow.location.href, isTrusted, bubbles, cancelable);
       fragment.append(frame);
     }
     document.body.append(fragment); log("inserted");`,
  ],
  [
    "severs a removed frame and its descendants but keeps the document",
    `const frame = document.createElement("iframe"); document.body.append(frame);
     const child = frame.contentWindow, page = child.document;
     const inner = page.createElement("iframe"); page.body.append(inner); const grandchild = inner.contentWindow;
     log(child.parent === window, child.top === window, child.frameElement === frame, grandchild.parent === child);
     frame.remove();
     for (const view of [child, grandchild]) log(view.parent, view.top, view.frameElement);
     log(frame.contentWindow, frame.contentDocument, page.baseURI, page.body.childNodes.length);`,
  ],
  [
    "leaves a frame running after close()",
    `const frame = document.createElement("iframe"); document.body.append(frame); const child = frame.contentWindow;
     await new Promise((resolve) => {
       child.addEventListener("message", (event) => { log(event.data); resolve(); });
       child.postMessage("ping", "*"); child.close();
     });
     log(child.closed, child.parent === window);`,
  ],
  [
    "runs a javascript: address in the new document and shows its string result",
    `const load = (src) => new Promise((resolve) => {
       const frame = document.createElement("iframe"); frame.src = src;
       frame.onload = () => resolve(frame.contentDocument.body.textContent + frame.contentWindow.location.href);
       document.body.append(frame);
     });
     log(await load("javascript:frameElement.localName + '%20x'")); log(await load("javascript:1"));`,
  ],
  [
    "loads nothing when a javascript: address removes its own frame",
    `const frame = document.createElement("iframe"); frame.onload = () => log("load");
     frame.src = "javascript:frameElement.remove()"; document.body.append(frame);
     await new Promise((resolve) => setTimeout(resolve, 20)); log(frame.isConnected);`,
  ],
];

const markupStreams: readonly Case[] = [
  [
    "streams markup into a document without a window",
    `const page = document.implementation.createHTMLDocument("t"); const open = page.open();
     log(open === page, page.childNodes.length); page.write("<!DOCTYPE html>"); log(page.childNodes.length);
     page.write("<p id=a>on"); const paragraph = page.getElementById("a"); page.write("e<p>two");
     page.close(); log(page.getElementById("a") === paragraph, page.documentElement.outerHTML);`,
  ],
  [
    "streams markup into a removed frame's document",
    `const frame = document.createElement("iframe"); document.body.append(frame); const page = frame.contentDocument;
     frame.remove(); page.write("<p>a"); log(page.body.innerHTML); page.close(); page.write("<b>"); page.close();
     log(page.documentElement.outerHTML);`,
  ],
  [
    "refuses markup from a constructor the parser runs",
    `customElements.define("x-a", class extends HTMLElement { constructor() { super();
       for (const name of ["open", "write", "close"]) log(thrown(() => document[name]())); } });
     const script = document.createElement("script");
     document.open(); document.write("<x-a></x-a>"); document.close();`,
  ],
  [
    "completes a stopped document without load and ignores later writes",
    `log(events.join()); document.write("late"); log(document.body.textContent.includes("late"), events.join());`,
    `<body><p>Text</p><script>var events = []; const note = (event) => events.push(event.type + document.readyState + event.isTrusted);
     document.onreadystatechange = note; addEventListener("load", note); addEventListener("DOMContentLoaded", note);
     window.stop(); document.open();</script>`,
  ],
  [
    "dispatches trusted loading events",
    `await new Promise((resolve) => addEventListener("load", resolve)); log(events.join());`,
    `<script>var events = []; const note = (event) => events.push(event.type + event.isTrusted);
     document.onreadystatechange = note; addEventListener("DOMContentLoaded", note);</script>`,
  ],
];

const documentCases: readonly Case[] = [
  [
    "keeps an about:blank document's inherited base in its clones",
    `const frame = document.createElement("iframe"); document.body.append(frame); const page = frame.contentDocument;
     const clones = [page.cloneNode(true), page.cloneNode(false)];
     const base = page.createElement("base"); base.setAttribute("href", "sub/"); page.head.append(base);
     clones.push(page.cloneNode(true), page.cloneNode(false)); frame.remove();
     for (const clone of clones) log(clone.URL, clone.baseURI);
     const other = clones[1].createElement("base"); other.setAttribute("href", "data:,x"); clones[1].append(other);
     log(clones[1].baseURI);`,
  ],
  [
    "copies the base of an XHTML document to a shallow clone until it has its own",
    `const page = new DOMParser().parseFromString('<html xmlns="http://www.w3.org/1999/xhtml"><head><base href="https://base.test/a/"/></head></html>', "application/xhtml+xml");
     const clone = page.cloneNode(false); page.querySelector("base").remove(); log(page.baseURI, clone.baseURI);
     const base = clone.createElementNS("http://www.w3.org/1999/xhtml", "base"); base.setAttribute("href", "other/");
     clone.append(base); log(clone.baseURI);`,
  ],
  [
    "queues records for nodes the parser inserts",
    `log(observer.takeRecords().map((record) => [record.type, record.target.nodeName, record.addedNodes[0]?.nodeName,
       record.previousSibling?.nodeName, record.oldValue].join()).join("; "));`,
    `<body><script>var observer = new MutationObserver(() => {});
     observer.observe(document, { childList: true, subtree: true, characterDataOldValue: true });
     document.write("<p>on"); document.write("e</p><table><b>x</b></table>"); </script>`,
  ],
  [
    "moves an element its constructor inserted to the parser's position",
    `log([...document.querySelectorAll("*")].map((node) => node.localName).join());`,
    `<body><main></main><script>customElements.define("x-a", class extends HTMLElement {
       constructor() { super(); document.querySelector("main").append(this); } });</script><x-a></x-a>`,
  ],
  [
    "queues connected callbacks before the insertion steps' own reactions",
    `const calls = []; customElements.define("x-details", class extends HTMLDetailsElement {
       static observedAttributes = ["open"]; connectedCallback() { calls.push("connected " + this.open); }
       attributeChangedCallback(name, from, to) { calls.push([name, from, to].join()); } }, { extends: "details" });
     for (const is of [undefined, "x-details"]) {
       const node = document.createElement("details", { is }); node.name = "group"; node.open = true;
       calls.push("insert"); document.body.append(node);
     }
     log(calls.join("; "));`,
  ],
  [
    "drains a mutated element's adopted and connected callbacks together",
    `const calls = []; const nodes = []; customElements.define("x-b", class extends HTMLElement {
       static observedAttributes = ["id"]; connectedCallback() { calls.push(nodes.indexOf(this) + " connected"); }
       adoptedCallback() { calls.push(nodes.indexOf(this) + " adopted"); if (this === nodes[0]) nodes[2].id = "x"; }
       attributeChangedCallback() { calls.push(nodes.indexOf(this) + " changed"); } });
     const box = document.createElement("div");
     for (let i = 0; i < 3; i++) nodes.push(box.appendChild(document.createElement("x-b")));
     document.implementation.createHTMLDocument().body.append(box); log(calls.join("; "));`,
  ],
  [
    "keeps a custom element's prefix in clones",
    `customElements.define("x-c", class extends HTMLElement {});
     const node = document.createElementNS("http://www.w3.org/1999/xhtml", "p:x-c");
     log(node.tagName, node.cloneNode().tagName, node.cloneNode().constructor === node.constructor);`,
  ],
];

const scriptCases: readonly Case[] = [
  [
    "lets page code complete an empty or untyped parser script",
    `for (const script of document.querySelectorAll("script")) log(script.async);
     const [empty, typed] = document.querySelectorAll("script"); empty.append("log('filled')");
     typed.removeAttribute("type"); log("unchanged"); typed.append(""); typed.append(" "); document.body.append(typed);`,
    `<body><script></script><script type="text/plain">log("typed")</script><script async>1</script><script>1</script>`,
  ],
  [
    "ignores an external script's writes and replaces the document for later ones",
    `const load = (code) => new Promise((resolve) => { const script = document.createElement("script");
       script.src = "data:text/javascript," + encodeURIComponent(code); script.onload = ({ isTrusted }) => resolve(isTrusted); document.body.append(script); });
     log(await load("document.write('<b>x</b>')"), document.querySelector("b"));
     const inline = document.createElement("script"); inline.text = "document.write('<i>y</i>')"; document.body.append(inline);
     log(document.documentElement.outerHTML);`,
  ],
  [
    "hides the current script inside a shadow tree",
    `const root = document.body.attachShadow({ mode: "open" }); const script = document.createElement("script");
     script.text = "log(document.currentScript)"; root.append(script); document.head.append(script.cloneNode(true));
     const other = document.createElement("script"); other.text = "log(document.currentScript.localName)"; document.head.append(other);`,
  ],
  [
    "runs a script only in the document that prepared it",
    `const other = document.implementation.createHTMLDocument(); const events = [];
     for (const back of [false, true]) {
       const script = document.createElement("script"); script.async = false; script.src = "data:text/javascript,log('ran')";
       script.onload = script.onerror = (event) => events.push(event.type + back);
       document.body.append(script); other.body.append(script); if (back) document.body.append(script);
     }
     await new Promise((resolve) => { const last = document.createElement("script"); last.async = false;
       last.src = "data:text/javascript,"; last.onload = resolve; document.body.append(last); });
     log(events.join());`,
  ],
  [
    "reports an unusable address with a trusted task that removal discards",
    `const frame = document.createElement("iframe"); document.body.append(frame); const events = [];
     const add = (page, name) => new Promise((resolve) => { const script = page.createElement("script"); script.src = "";
       script.onerror = (event) => { events.push(name + event.isTrusted); resolve(); }; page.body.append(script); });
     add(document, "first"); add(frame.contentDocument, "child"); frame.remove(); log(events.length);
     await add(document, "last"); log(events.join());`,
  ],
  [
    "runs the text a script had when a stylesheet blocked it",
    `log(ran.join(), document.querySelector("#late").text);`,
    `<head><script>var ran = []; Promise.resolve().then(() => { const late = document.querySelector("#late"); if (late) late.text = "ran.push('changed')"; });</script>
     <link rel="stylesheet" href="data:text/css,p{}"><script id="late">ran.push("original")</script></head>`,
  ],
  [
    "holds XHTML scripts until earlier stylesheets apply",
    `await new Promise((resolve) => { const frame = document.createElement("iframe"); frame.onload = resolve;
       window.report = log; frame.src = "data:application/xhtml+xml," + encodeURIComponent(\`<html xmlns="http://www.w3.org/1999/xhtml"><head>
       <link rel="stylesheet" href="data:text/css,p{position:fixed}"/></head><body><p/><script>
       document.title = getComputedStyle(document.querySelector("p")).position;</script></body></html>\`);
       document.body.append(frame); frame.addEventListener("load", () => log(frame.contentWindow.length)); });`,
  ],
  [
    "delays the document's load for stylesheet events that wait for nested imports",
    `await new Promise((resolve) => { if (document.readyState === "complete") resolve(); else addEventListener("load", resolve); });
     log(events.join());`,
    `<head><script>var events = []; const note = (event) => events.push([event.type, event.target.localName, event.isTrusted,
       event.target.sheet?.cssRules[0].styleSheet?.cssRules.length].join(" "));
     addEventListener("load", note);</script>
     <style onload="note(event)">p { color: red }</style>
     <link rel="stylesheet" onload="note(event)" href="data:text/css,@import 'data:text/css,p{}'">
     <link rel="stylesheet" onerror="note(event)" href="missing:x"></head>`,
  ],
  [
    "rebuilds a style element's sheet when a comment inside it changes",
    `const style = document.head.appendChild(document.createElement("style")); const comment = style.appendChild(new Comment());
     const { sheet } = style; comment.appendData("x"); log(style.sheet === sheet);`,
  ],
  [
    "runs copies of a template's scripts and none that a markup setter made elsewhere",
    `globalThis.runs = []; let next = 0; const script = () => "<script>runs.push(" + next++ + ")</" + "script>";
     const set = (name, markup) => Object.assign(document.createElement(name), { innerHTML: markup });
     const copied = set("template", script()); document.body.append(copied.content.cloneNode(true), document.importNode(copied.content, true));
     document.body.append(set("template", script()).content, set("template", "<div>" + script() + "</div>").content);
     document.body.append(set("div", "<template>" + script() + "</template>").firstChild.content, set("div", script()).cloneNode(true));
     document.body.append(document.createRange().createContextualFragment(script()));
     log(runs, set("div", script()).firstChild.async);`,
  ],
];

const focusCases: readonly Case[] = [
  [
    "gives a top-level document the focus and a frame only :focus-within",
    `const frame = document.createElement("iframe"); document.body.append(frame); const page = frame.contentDocument;
     const input = page.body.appendChild(page.createElement("input"));
     const show = () => log(document.hasFocus(), page.hasFocus(), document.activeElement.localName,
       ...[":focus", ":focus-within", ":focus-visible"].map((selector) => frame.matches(selector)));
     show(); input.focus(); show(); frame.remove(); log(page.hasFocus());`,
  ],
  [
    "moves focus off an element that a stylesheet or :focus itself hides",
    `const { sheet } = document.head.appendChild(document.createElement("style"));
     sheet.insertRule("#two:focus { display: none }");
     for (const id of ["one", "two"]) {
       const input = document.createElement("input"); input.id = id; document.body.append(input);
       const blurred = new Promise((resolve) => input.addEventListener("blur", resolve)); input.focus();
       if (id === "one") sheet.insertRule("#one { display: none }");
       log(document.activeElement === input); await blurred; log(document.activeElement.localName);
     }`,
  ],
  [
    "keeps focus on an element that is focusable again before the next frame",
    `const input = document.body.appendChild(document.createElement("input")); input.focus(); let blurs = 0;
     input.onblur = () => blurs++; input.hidden = true; await Promise.resolve(); input.hidden = false;
     await new Promise((resolve) => setTimeout(resolve, 60)); log(blurs, document.activeElement === input);`,
  ],
];

const navigationCases: readonly Case[] = [
  [
    "keeps the element a fragment chose until the next fragment navigation",
    `const show = () => log(document.querySelector(":target")?.outerHTML);
     location.hash = "#%E6%97%A5"; show(); location.hash = "#a"; show();
     const target = document.querySelector(":target"); target.id = "b"; show(); target.remove(); document.body.append(target); show();
     history.replaceState(null, "", "#c"); show(); location.hash = "#c"; show(); location.href = "#c"; show();
     location.hash = ""; show();`,
    `<body><i id="日"></i><a name="a"></a><u id="c"></u></body>`,
  ],
  [
    "selects the target of the initial URL and of a traversal",
    `location.hash = "#a"; location.hash = "#c"; const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
     await settled(); history.back(); await settled(); log(location.hash, document.querySelector(":target")?.id);`,
    `<body><i id="a"></i><u id="c"></u></body>`,
  ],
  [
    "runs one Window's History method on another's object and refuses other receivers",
    `const frame = document.createElement("iframe"); document.body.append(frame); const foreign = frame.contentWindow.history;
     history.pushState({ step: 1 }, "", "#one"); history.pushState({ step: 2 }, "", "#two");
     const moved = new Promise((resolve) => addEventListener("popstate", resolve)); foreign.go.call(history, -1);
     await moved; log(location.hash, history.state, foreign.length);
     try { history.back.call({}); } catch (error) { log(error.name); }`,
  ],
  [
    "turns user validity on when a form is submitted and off when it is reset",
    `const [form] = document.forms; const show = () => log(...[...form.elements].map((control) =>
       [":user-valid", ":user-invalid"].map((selector) => control.matches(selector))));
     form.onsubmit = (event) => event.preventDefault(); show(); form.requestSubmit(); show();
     form.elements[0].value = "x"; show(); form.reset(); show(); form.remove(); form.requestSubmit(); show();`,
    `<form><input required><select><option>1</select><button>go</button></form>`,
  ],
  [
    "leaves user validity off in a removed frame",
    `const frame = document.createElement("iframe"); document.body.append(frame); const page = frame.contentDocument;
     page.body.innerHTML = "<form><input required></form>"; const input = page.querySelector("input"); let fired = 0;
     input.oninvalid = () => fired++; frame.remove(); input.form.requestSubmit(); log(fired, input.matches(":user-invalid"));`,
  ],
  [
    "loads a style element again when its text changes",
    `const style = document.createElement("style"); let loads = 0; style.onload = () => loads++;
     const loaded = () => new Promise((resolve) => style.addEventListener("load", resolve, { once: true }));
     let next = loaded(); style.textContent = "p { color: red }"; document.head.append(style); await next;
     next = loaded(); style.textContent = "p { color: green }"; await next;
     next = loaded(); style.firstChild.data += "i {}"; await next; log(loads, style.sheet.cssRules.length);`,
  ],
  [
    "writes CDATA sections into HTML as text and omits instructions",
    `const xml = document.implementation.createDocument(null, "r");
     document.body.append(xml.createCDATASection("a<b&"), xml.createProcessingInstruction("t", "d"), new Comment("c"));
     log(document.body.innerHTML); try { document.contains(); } catch (error) { log(error.name); }`,
  ],
  [
    "parses and serializes noscript content by whether the page runs scripts",
    `const page = document.createElement("div"); page.innerHTML = "<noscript><p>&amp;</p></noscript>";
     page.append(Object.assign(document.createElement("noscript"), { textContent: "a<b" }));
     const inert = new DOMParser().parseFromString("<noscript><p>&amp;</p></noscript>", "text/html");
     log(page.innerHTML, page.firstChild.firstChild.nodeType, inert.head.innerHTML, inert.body.innerHTML);`,
  ],
  [
    "does not target an element that another document adopted",
    `location.hash = "#a"; const target = document.querySelector(":target"); const other = document.implementation.createHTMLDocument();
     other.body.append(target); log(target.matches(":target")); document.body.append(target); log(target.matches(":target"));`,
    `<body><i id="a"></i></body>`,
  ],
];

const variableCases: readonly Case[] = [
  [
    "refuses the doubling that passes jsdom's token limit",
    `const target = document.body.appendChild(document.createElement("p"));
     for (const double of [(v) => v + " " + v, (v) => "f(" + v + ") f(" + v + ")"]) {
       target.style.setProperty("--v0", "x");
       for (let i = 1; i <= 16; i++) target.style.setProperty("--v" + i, double("var(--v" + (i - 1) + ")"));
       target.style.content = 'var(--v16, "fallback")'; const style = getComputedStyle(target);
       log(style.content, ...[13, 14, 15, 16].map((i) => style.getPropertyValue("--v" + i).length));
     }`,
  ],
];

const styles: readonly Case[] = [
  [
    "gives a reinserted style element a new sheet without scripted rules",
    `const style = document.querySelector("style"), first = style.sheet;
     first.insertRule("p { color: lime }", 1);
     for (const node of [style, style.parentNode]) {
       const before = style.sheet;
       node.remove(); log(style.sheet, before.ownerNode);
       document.documentElement.append(node);
       log(style.sheet === before, style.sheet.cssRules.length);
       log(getComputedStyle(document.querySelector("p")).color);
     }`,
    "<head><style>p { color: red }</style></head><p></p>",
  ],
  [
    "keeps the URL base of a style attribute set to the text it had",
    `const target = document.querySelector("p"), base = document.querySelector("base");
     const text = "background-image: url(a.png)";
     target.setAttribute("style", text); void target.style.length;
     base.href = "https://example.test/two/"; target.setAttribute("style", text);
     log(getComputedStyle(target).backgroundImage);
     target.setAttribute("style", text + ";"); log(getComputedStyle(target).backgroundImage);
     target.removeAttribute("style"); log(target.style.length, getComputedStyle(target).backgroundImage);`,
    '<base href="https://example.test/one/"><p></p>',
  ],
  [
    "moves a rewritten property behind its flow-relative counterpart",
    `for (const [block, name, value] of [
       ["border-radius: 1px; border-start-start-radius: 7px", "border-radius", "1px"],
       ["border-top-left-radius: 1px; border-start-start-radius: 7px", "border-top-left-radius", "2px"],
       ["overflow-x: hidden; overflow-inline: auto", "overflow-x", "hidden"],
       ["width: 1px; inline-size: 7px", "width", "1px"],
     ]) {
       const { style } = document.createElement("p");
       style.cssText = block; style.setProperty(name, value); log(style.cssText);
     }`,
  ],
];

const groups = {
  "Web IDL behaviour": webIDL,
  "Event handlers and error reports": eventHandlers,
  Frames: frameCases,
  "Document markup streams": markupStreams,
  "Cloned documents and parsing": documentCases,
  "Script preparation": scriptCases,
  Focus: focusCases,
  "Targets, history and user validity": navigationCases,
  "CSS variable expansion": variableCases,
  "Style elements and inline styles": styles,
};
for (const [group, cases] of Object.entries(groups))
  describe(group, () => {
    for (const [name, script, markup = "<body></body>"] of cases)
      it(name, async () => {
        // Given: the same document in both implementations.
        // When: the script runs in each.
        const [ours, theirs] = await Promise.all([
          run(rundom, markup, script),
          run(reference, markup, script),
        ]);
        // Then: it observes the same values.
        expect(theirs.length).toBeGreaterThan(0);
        expect(ours).toEqual(theirs);
      });
  });

describe("Files made outside the page", () => {
  it("keep their identity in FormData and satisfy Node's fetch", async () => {
    // Given: a Window with a script realm, whose File replaces Node's as test environments do.
    const { window } = new rundom.JSDOM("", { runScripts: "dangerously" });
    const file = new window.File(["payload"], "a.txt", { type: "text/plain" });
    // When: Node code appends the file and a script appends its own.
    const data = new window.FormData();
    data.append("outer", file);
    window.eval("window.own = new File(['x'], 'b.txt')");
    data.append("inner", Reflect.get(window, "own"));
    // Then: both come back as they were, and Node can send them.
    expect(data.get("outer")).toBe(file);
    expect(data.get("inner")).toBe(Reflect.get(window, "own"));
    expect(Object.getPrototypeOf(file)).toBe(File.prototype);
    expect(file).toBeInstanceOf(window.File);
    expect(await new Response(data).text()).toContain('filename="a.txt"');
    window.close();
  });
});
