// Draws canvas elements and decodes images with a native backend that loads when a page first needs it.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";

type NativeContext = {
  [name: string]: unknown;
  getTransform: () => { a: number; b: number; c: number; d: number; e: number; f: number };
};
type NativeCanvas = {
  width: number;
  height: number;
  getContext: (contextId: "2d") => NativeContext | null;
  toDataURL: (type: string, quality?: number) => string;
  encode: (format: string, quality?: number) => Promise<Uint8Array<ArrayBuffer>>;
};
type NativeImage = {
  src: Uint8Array;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  decode: () => Promise<void>;
};
/** The parts of `@napi-rs/canvas` that elements use. */
export type CanvasBinding = {
  createCanvas: (width: number, height: number) => NativeCanvas;
  Image: new () => NativeImage;
};

type CanvasState = { canvas: NativeCanvas; context?: NativeContext | null };
// Keyed by record in every Window alike, so one page can draw an element of another.
const canvases = new WeakMap<Raw.Element, CanvasState>();
const images = new WeakMap<Raw.Element, NativeImage>();
const blobTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

function imageType(type: string | undefined): string {
  const name = type?.toLowerCase() ?? "";
  return blobTypes.has(name) ? name : "image/png";
}

function imageQuality(quality: unknown): number | undefined {
  return typeof quality === "number" && quality >= 0 && quality <= 1 ? quality : undefined;
}

export const nativeImage = (node: Raw.Element): NativeImage | undefined => images.get(node);

/** Replaces the element's image, so a drawing sees the new request instead of the old picture. */
export function resetNativeImage(node: Raw.Element): void {
  images.delete(node);
}

export async function decodeImage(
  binding: CanvasBinding,
  node: Raw.Element,
  bytes: Uint8Array,
): Promise<void> {
  const image = new binding.Image();
  images.set(node, image);
  if (!bytes.byteLength) throw new Error("The image could not be decoded");
  image.src = bytes;
  await image.decode();
}

/** Leaves the element a broken picture, which the backend refuses to draw. */
export function breakImage(binding: CanvasBinding, node: Raw.Element): void {
  const image = images.get(node) ?? new binding.Image();
  images.set(node, image);
  image.src = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><');
}

export function resizeCanvas(node: Raw.Element, name: "width" | "height", value: number): void {
  const state = canvases.get(node);
  if (state) state.canvas[name] = value;
}

/** The canvas operations of one Window. */
export function createCanvasOperations(input: {
  binding: () => CanvasBinding | undefined;
  dimensions: (node: Raw.Element) => { width: number; height: number };
  /** The record behind a public element of any Window. */
  recordOf: (value: unknown) => Raw.Element | undefined;
  DOMException: typeof globalThis.DOMException;
  createMatrix: (values: number[]) => object;
}) {
  function stateOf(node: Raw.Element): CanvasState | undefined {
    const known = canvases.get(node);
    if (known) return known;
    const binding = input.binding();
    if (!binding) return;
    const { width, height } = input.dimensions(node);
    const state = { canvas: binding.createCanvas(width, height) };
    canvases.set(node, state);
    return state;
  }

  // The backend draws only its own objects, so elements are exchanged for them. It checks everything else.
  function acceptElements(context: NativeContext, name: "createPattern" | "drawImage"): void {
    const native = context[name];
    if (typeof native !== "function") throw new Error(`The canvas backend must have ${name}`);
    context[name] = (source: unknown, ...rest: unknown[]) => {
      const record = input.recordOf(source);
      const binding = input.binding();
      if (record?.tagName === "canvas") source = stateOf(record)?.canvas;
      else if (record?.tagName === "img" && binding) {
        const image = images.get(record) ?? new binding.Image();
        images.set(record, image);
        source = image;
      }
      try {
        return Reflect.apply(native, context, [source, ...rest]);
      } catch (error) {
        if (error instanceof globalThis.DOMException)
          throw new input.DOMException(error.message, error.name);
        throw error;
      }
    };
  }

  return {
    /** Undefined when no backend is installed; null for an unsupported context type. */
    context(node: Raw.Element, element: object, contextId: string): object | null | undefined {
      const state = stateOf(node);
      if (!state) return;
      if (contextId !== "2d") return null;
      if (state.context !== undefined) return state.context;
      const context = (state.context = state.canvas.getContext("2d"));
      if (!context) return null;
      // An own property also hides the backend's read-only getter.
      Object.defineProperty(context, "canvas", {
        value: element,
        writable: false,
        enumerable: true,
      });
      acceptElements(context, "createPattern");
      acceptElements(context, "drawImage");
      const transform = context.getTransform;
      Object.defineProperty(context, "getTransform", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: function getTransform(this: NativeContext) {
          const { a, b, c, d, e, f } = transform.call(this);
          return input.createMatrix([a, b, c, d, e, f]);
        },
      });
      return context;
    },
    dataURL(node: Raw.Element, type: string | undefined, quality: unknown): string | undefined {
      const state = stateOf(node);
      if (!state) return;
      const { width, height } = input.dimensions(node);
      if (!width || !height) return "data:,";
      return state.canvas.toDataURL(imageType(type), imageQuality(quality));
    },
    /** The encoded picture as it is now; resolves to null when there is nothing to encode. */
    encoded(
      node: Raw.Element,
      type: string | undefined,
      quality: unknown,
    ): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string } | null> | undefined {
      const state = stateOf(node);
      if (!state) return;
      const { width, height } = input.dimensions(node);
      if (!width || !height) return Promise.resolve(null);
      const mime = imageType(type);
      const amount = imageQuality(quality);
      try {
        return state.canvas
          .encode(
            mime.slice("image/".length),
            amount === undefined ? undefined : Math.round(amount * 100),
          )
          .then(
            (bytes) => ({ bytes, type: mime }),
            () => null,
          );
      } catch {
        return Promise.resolve(null);
      }
    },
  };
}
