// Verifies canvas drawing and image loading through the optional backend, against jsdom with the same backend.
import { createRequire, registerHooks } from "node:module";
import { describe, expect, it, vi } from "vitest";
import type { SKRSContext2D } from "canvas-backend";
import type { JSDOM } from "@run-dom/jsdom";

// Installed under another name, because jsdom would otherwise load the backend in every benchmark too.
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "@napi-rs/canvas"
      ? nextResolve("canvas-backend", { ...context, parentURL: import.meta.url })
      : nextResolve(specifier, context),
});
const require = createRequire(import.meta.url);
type Provider = { JSDOM: typeof JSDOM };
const candidate: Provider = require("@run-dom/jsdom");
const reference: Provider = require("jsdom");
const { createCanvas }: typeof import("canvas-backend") = require("canvas-backend");

type Window = JSDOM["window"];

function canvasIn(window: Window) {
  const canvas = window.document.querySelector("canvas") ?? window.document.createElement("canvas");
  if (!(canvas instanceof window.HTMLCanvasElement)) throw new Error("Expected a canvas");
  return canvas;
}
function imageIn(window: Window) {
  const image = window.document.querySelector("img") ?? window.document.createElement("img");
  if (!(image instanceof window.HTMLImageElement)) throw new Error("Expected an image");
  return image;
}
function drawingOn(canvas: ReturnType<typeof canvasIn>): SKRSContext2D {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Expected a 2D context");
  return context as SKRSContext2D;
}
/** The first of `load` and `error`. */
const settled = (target: ReturnType<typeof imageIn> | Window) =>
  new Promise<string>((resolve) => {
    for (const type of ["load", "error"]) target.addEventListener(type, () => resolve(type));
  });

const picture = (width: number, height: number) => {
  const canvas = createCanvas(width, height);
  canvas.getContext("2d").fillRect(0, 0, width, height);
  return canvas.toDataURL("image/png");
};
const providers = [
  { name: "RunDOM", DOM: candidate.JSDOM },
  { name: "jsdom", DOM: reference.JSDOM },
];

describe.each(providers)("canvas and images in $name", ({ DOM }) => {
  const open = (markup = "", options: { resources?: "usable" } = { resources: "usable" }) =>
    new DOM(`<!doctype html><body>${markup}</body>`, options).window;
  it("draws pixels and hands back one context for the element", () => {
    // Given
    const window = open('<canvas width="4" height="3"></canvas>');
    const canvas = canvasIn(window);

    // When
    const context = drawingOn(canvas);
    context.fillStyle = "rgb(10, 20, 30)";
    context.fillRect(0, 0, 4, 3);

    // Then
    expect([...context.getImageData(3, 2, 1, 1).data]).toEqual([10, 20, 30, 255]);
    expect(canvas.getContext("2d")).toBe(context);
    expect(context.canvas).toBe(canvas);
    expect(canvas.getContext("webgl")).toBeNull();
  });

  it("clears the picture and follows the attribute when the size changes", () => {
    // Given
    const window = open();
    const canvas = canvasIn(window);
    const context = drawingOn(canvas);
    context.fillRect(0, 0, 10, 10);

    // When
    canvas.width = 5;

    // Then
    expect([...context.getImageData(1, 1, 1, 1).data]).toEqual([0, 0, 0, 0]);
    expect(canvas.toDataURL()).toMatch(/^data:image\/png;base64,/);
    canvas.width = 0;
    expect(canvas.toDataURL()).toBe("data:,");
  });

  it("encodes a blob of the page's own Blob class in a later task", async () => {
    // Given
    const window = open('<canvas width="2" height="2"></canvas>');
    const canvas = canvasIn(window);
    const callback = vi.fn();

    // When
    canvas.toBlob(callback, "image/jpeg", 0.5);

    // Then
    expect(callback).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(callback).toHaveBeenCalledOnce());
    const blob = callback.mock.calls[0]?.[0];
    expect(blob).toBeInstanceOf(window.Blob);
    expect(blob.type).toBe("image/jpeg");
    expect(blob.size).toBeGreaterThan(0);
  });

  it("loads a parsed image before the window's load event and draws it", async () => {
    // Given
    const window = open(`<img src="${picture(6, 5)}">`);
    const image = imageIn(window);
    const order: string[] = [];
    image.addEventListener("load", () => order.push("image"));
    window.addEventListener("load", () => order.push("window"));
    expect(image.complete).toBe(false);

    // When
    await settled(window);

    // Then
    expect(order).toEqual(["image", "window"]);
    expect([image.complete, image.naturalWidth, image.width, image.height]).toEqual([
      true,
      6,
      6,
      5,
    ]);
    expect(image.currentSrc).toBe(image.src);
    const context = drawingOn(canvasIn(window));
    Reflect.apply(context.drawImage, context, [image, 0, 0]);
    expect(context.getImageData(5, 4, 1, 1).data[3]).toBe(255);
  });

  it.each([
    [
      "innerHTML",
      ({ document }: Window, src: string) => {
        const root = document.createElement("div");
        root.innerHTML = `<img src="${src}">`;
        document.documentElement?.append(root);
      },
    ],
    [
      "a clone",
      ({ document }: Window, src: string) => {
        const original = document.createElement("div");
        original.innerHTML = `<img src="${src}">`;
        document.documentElement?.append(original.cloneNode(true));
      },
    ],
  ])("loads an image created through %s", async (_name, build) => {
    // Given
    const window = open();

    // When
    build(window, picture(3, 3));

    // Then
    const image = imageIn(window);
    expect(await settled(image)).toBe("load");
    expect(image.naturalWidth).toBe(3);
  });

  it("only reports the newest source of an image", async () => {
    // Given
    const window = open();
    const image = imageIn(window);
    const loaded = vi.fn();
    image.addEventListener("load", loaded);

    // When
    image.src = picture(2, 2);
    image.src = picture(7, 7);
    await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Then
    expect(loaded).toHaveBeenCalledOnce();
    expect(image.naturalWidth).toBe(7);
  });

  it.each([
    ["undecodable bytes", "data:image/png;base64,AAAA"],
    ["an empty source", ""],
  ])("fires error for %s", async (_name, src) => {
    // Given
    const window = open();
    const image = imageIn(window);
    const outcome = settled(image);

    // When
    image.setAttribute("src", src);

    // Then
    expect(await outcome).toBe("error");
    expect([image.complete, image.naturalWidth]).toEqual([true, 0]);
  });

  it("leaves images alone unless resources are usable", async () => {
    // Given
    const window = open("", {});
    const image = imageIn(window);
    const event = vi.fn();
    image.addEventListener("load", event);

    // When
    image.src = picture(2, 2);
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Then
    expect(event).not.toHaveBeenCalled();
    expect(image.complete).toBe(false);
  });
});
