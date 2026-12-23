// Answers a raw child's index among its siblings from a validated per-node hint instead of a linear scan.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";

import { hintSlot as hintKey } from "./raw-nodes.js";

// A symbol slot every raw-node creator declares, on nodes that never reach script: unlike
// `#hint in node`, a symbol key is cached by V8, so a node's first lookup costs about 1 ns rather
// than 13. Every read is checked against the live array, so no mutation path updates or clears it.
type Hinted = Raw.ChildNode & { [hintKey]?: number };
const shortList = 16;

/**
 * Returns exactly `children.indexOf(node)`, including -1 when absent, in amortized O(1) for
 * repeated or sequential lookups. Nodes never asked their position carry no hint.
 */
export function positionOf(children: readonly Raw.ChildNode[], node: Raw.ChildNode): number {
  // A scan of a short list is cheaper than the hint check and the stamp.
  if (children.length <= shortList) return children.indexOf(node);
  const hint = (node as Hinted)[hintKey];
  if (hint !== undefined) {
    if (children[hint] === node) return hint;
    // One insertion or removal before the node moves it by exactly one slot.
    const moved =
      children[hint + 1] === node ? hint + 1 : children[hint - 1] === node ? hint - 1 : -1;
    if (moved >= 0) return ((node as Hinted)[hintKey] = moved);
  }
  // Last children (lastChild walks, removals of the newest child) skip the scan.
  const last = children.length - 1;
  const index = children[last] === node ? last : children.indexOf(node);
  if (index >= 0) (node as Hinted)[hintKey] = index;
  return index;
}

/**
 * Returns the child `offset` slots from `node` in `children`, or `undefined` past either end or
 * when `node` is absent. Hints the returned neighbour too, so a first walk is O(1) per step.
 */
export function siblingAt(
  children: readonly Raw.ChildNode[],
  node: Raw.ChildNode,
  offset: 1 | -1,
): Raw.ChildNode | undefined {
  const index = positionOf(children, node);
  if (index < 0) return undefined;
  const neighbour = children[index + offset];
  if (neighbour && children.length > shortList) (neighbour as Hinted)[hintKey] = index + offset;
  return neighbour;
}
