// Finds the optional @napi-rs/canvas package at startup and loads it when a page first draws or decodes.
import type { CanvasBinding } from "@run-dom/dom";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function isInstalled(): boolean {
  try {
    require.resolve("@napi-rs/canvas");
    return true;
  } catch {
    return false;
  }
}

let binding: CanvasBinding | null | undefined;
function load(): CanvasBinding | undefined {
  if (binding === undefined) {
    try {
      binding = require("@napi-rs/canvas") as CanvasBinding;
    } catch {
      // A package whose native binary cannot load counts as absent, as in jsdom.
      binding = null;
    }
  }
  return binding ?? undefined;
}

/**
 * Loads the canvas backend; undefined when it is not installed.
 *
 * @remarks Loading takes tens of milliseconds, so importing this package only looks for it.
 */
export const loadCanvas = isInstalled() ? load : undefined;
