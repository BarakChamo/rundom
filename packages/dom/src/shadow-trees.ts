// Links shadow hosts and their shadow roots for every Window, so tree code crosses the boundary without wrappers.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";

/** The host of each shadow root. */
export const shadowHosts = new WeakMap<Raw.Node, Raw.Element>();
/** The shadow root of each host. */
export const shadowRoots = new WeakMap<Raw.Element, Raw.DocumentFragment>();
