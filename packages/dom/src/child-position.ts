// Answers a raw child's index among its siblings from a validated per-node hint instead of a linear scan.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";

/** Returns its argument from `new`, so a subclass can add a private field to an existing raw node. */
class HintTarget {
  constructor(node: Raw.ChildNode) {
    return node;
  }
}

// A private slot adds no observable key and, unlike a WeakMap, dies with its node in a minor GC.
// Every read is checked against the live array, so no mutation path ever updates or clears it.
const shortList = 16;

class Hints extends HintTarget {
  #hint: number;
  constructor(node: Raw.ChildNode, hint: number) {
    super(node);
    this.#hint = hint;
  }
  static stamp(node: Raw.ChildNode, hint: number): void {
    if (#hint in node) (node as Hints).#hint = hint;
    else new Hints(node, hint);
  }
  static positionOf(children: readonly Raw.ChildNode[], node: Raw.ChildNode): number {
    // A scan of a short list is cheaper than the brand check and the stamp.
    if (children.length <= shortList) return children.indexOf(node);
    if (#hint in node) {
      const hint = (node as Hints).#hint;
      if (children[hint] === node) return hint;
      // One insertion or removal before the node moves it by exactly one slot.
      const moved =
        children[hint + 1] === node ? hint + 1 : children[hint - 1] === node ? hint - 1 : -1;
      if (moved >= 0) return ((node as Hints).#hint = moved);
    }
    // Last children (lastChild walks, removals of the newest child) skip the scan.
    const last = children.length - 1;
    const index = children[last] === node ? last : children.indexOf(node);
    if (index >= 0) Hints.stamp(node, index);
    return index;
  }
}

/**
 * Returns exactly `children.indexOf(node)`, including -1 when absent, in amortized O(1) for
 * repeated or sequential lookups. Nodes never asked their position carry no hint.
 */
export const positionOf: (children: readonly Raw.ChildNode[], node: Raw.ChildNode) => number =
  Hints.positionOf;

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
  if (neighbour && children.length > shortList) Hints.stamp(neighbour, index + offset);
  return neighbour;
}
