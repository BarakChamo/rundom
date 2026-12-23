// Checks that hinted child positions always agree with a linear scan of the live sibling array.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";
import { describe, expect, it } from "vitest";
import { positionOf, siblingAt } from "../src/child-position.js";

// Deterministic generator so a failure reproduces from its seed.
function random(seed: number): (limit: number) => number {
  let state = seed >>> 0 || 1;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

// Raw children are both parse5 object literals and class instances (see private-template-copy.ts).
class InstanceText {
  nodeName = "#text" as const;
  parentNode: Raw.ParentNode | null = null;
  #unrelated = 0;
  constructor(public value: string) {}
  get unrelated(): number {
    return this.#unrelated;
  }
}
function literal(value: string): Raw.TextNode {
  return { nodeName: "#text", value, parentNode: null };
}
function nodes(count: number, kind: "literal" | "mixed" = "literal"): Raw.ChildNode[] {
  return Array.from({ length: count }, (_, index) =>
    kind === "mixed" && index % 2 ? new InstanceText(`${index}`) : literal(`${index}`),
  );
}
function expectAll(children: readonly Raw.ChildNode[], probes: readonly Raw.ChildNode[]): void {
  for (const node of probes) expect(positionOf(children, node)).toBe(children.indexOf(node));
}

describe("positionOf", () => {
  it("should match indexOf on fresh arrays of every size", () => {
    // Given: arrays of 0, 1, 2 and many children, plus a node in none of them
    const stranger = literal("x");
    for (const count of [0, 1, 2, 300]) {
      const children = nodes(count);
      // When: every child and the stranger are located
      // Then: each answer is the linear-scan index, -1 for the stranger
      expectAll(children, [...children, stranger]);
      expect(positionOf(children, stranger)).toBe(-1);
    }
  });

  it("should follow a node moved to another parent and forget the old one", () => {
    // Given: a node whose position is known in its first parent
    const first = nodes(10);
    const second = nodes(5);
    const [moved] = first.splice(7, 1);
    expect(moved).toBeDefined();
    if (!moved) return;
    first.splice(7, 0, moved);
    expect(positionOf(first, moved)).toBe(7);
    // When: it is moved into the second parent
    first.splice(7, 1);
    second.splice(2, 0, moved);
    // Then: it is found in the new array and absent from the old
    expect(positionOf(second, moved)).toBe(2);
    expect(positionOf(first, moved)).toBe(-1);
  });

  it("should stay right after splices before, at and after the hinted slot", () => {
    for (const edit of ["before", "at", "after"] as const) {
      // Given: every child located once at its original index
      const children = nodes(20);
      const probes = [...children];
      expectAll(children, probes);
      // When: a node is inserted relative to index 10
      const at = edit === "before" ? 3 : edit === "at" ? 10 : 15;
      children.splice(at, 0, literal("new"));
      // Then: every original child still reports its live index
      expectAll(children, probes);
    }
  });

  it("should stay right after removing an earlier sibling, the node itself and a later sibling", () => {
    // Given: a located node in the middle of the array
    const children = nodes(20);
    const target = children[10];
    expect(target).toBeDefined();
    if (!target) return;
    expect(positionOf(children, target)).toBe(10);
    // When / Then: an earlier sibling, a later sibling and finally the node are removed
    children.splice(2, 1);
    expect(positionOf(children, target)).toBe(9);
    children.splice(15, 1);
    expect(positionOf(children, target)).toBe(9);
    children.splice(9, 1);
    expect(positionOf(children, target)).toBe(-1);
  });

  it("should stay right after reversing, sorting and wholesale replacement", () => {
    // Given: every child located once
    const children = nodes(50, "mixed");
    const probes = [...children];
    expectAll(children, probes);
    // When / Then: the array is reordered or refilled in place
    children.reverse();
    expectAll(children, probes);
    children.sort((a, b) => ("value" in a && "value" in b ? a.value.localeCompare(b.value) : 0));
    expectAll(children, probes);
    const refill = probes.filter((_, index) => index % 3 === 0);
    children.length = 0;
    children.push(...refill);
    expectAll(children, probes);
  });

  it("should find a node re-appended at a different index after removal", () => {
    // Given: a located node that is then removed
    const children = nodes(10);
    const [node] = children.splice(4, 1);
    if (!node) throw new Error("fixture must have a fifth child");
    children.splice(4, 0, node);
    expect(positionOf(children, node)).toBe(4);
    children.splice(4, 1);
    // When: it is appended at the end
    children.push(node);
    // Then: the new index is reported
    expect(positionOf(children, node)).toBe(9);
  });

  it("should never return an index whose slot is not the node", () => {
    // Given: a node whose old index is now occupied by another node it shares nothing with
    const children = nodes(6);
    const node = children[3];
    if (!node) throw new Error("fixture must have a fourth child");
    expect(positionOf(children, node)).toBe(3);
    children.splice(0, 6, ...nodes(6), node);
    // When: it is located again
    const index = positionOf(children, node);
    // Then: the returned slot holds exactly that node
    expect(children[index]).toBe(node);
    expect(index).toBe(6);
  });

  it("should agree with indexOf across 2,000 random edits on several arrays", () => {
    // Given: three arrays drawing from one shared pool of mixed nodes
    const next = random(0x5eed);
    const pool = nodes(120, "mixed");
    const arrays: Raw.ChildNode[][] = [[], [], []];
    pool.forEach((node, index) => arrays[index % 3]?.push(node));
    // When: random inserts, removals, moves and queries run
    for (let step = 0; step < 2000; step++) {
      const target = arrays[next(3)] ?? [];
      const node = pool[next(pool.length)];
      if (!node) continue;
      const operation = next(4);
      if (operation === 0) {
        for (const array of arrays) {
          const index = array.indexOf(node);
          if (index >= 0) array.splice(index, 1);
        }
        target.splice(next(target.length + 1), 0, node);
      } else if (operation === 1 && target.length) {
        target.splice(next(target.length), 1);
      } else if (operation === 2 && target.length) {
        const [moved] = target.splice(next(target.length), 1);
        if (moved) target.splice(next(target.length + 1), 0, moved);
      }
      // Then: every query on every array matches the linear scan
      for (const array of arrays)
        expect(positionOf(array, node), `step ${step}`).toBe(array.indexOf(node));
    }
  });
});

describe("siblingAt", () => {
  function walk(children: readonly Raw.ChildNode[], offset: 1 | -1): Raw.ChildNode[] {
    const start = offset === 1 ? children[0] : children.at(-1);
    const visited: Raw.ChildNode[] = [];
    // Bounded by the array length: each step moves one slot toward an end.
    for (let node = start; node && visited.length <= children.length;) {
      visited.push(node);
      node = siblingAt(children, node, offset);
    }
    return visited;
  }

  it("should walk forward and backward like index arithmetic on first and later walks", () => {
    // Given: a mixed array that has never been walked
    const next = random(42);
    const children = nodes(64, "mixed");
    for (let round = 0; round < 3; round++) {
      // When: it is walked in both directions
      // Then: the walks visit the array in order and in reverse
      expect(walk(children, 1)).toEqual([...children]);
      expect(walk(children, -1)).toEqual([...children].reverse());
      // And: random splices between rounds keep later walks exact
      children.splice(next(children.length), 1);
      children.splice(next(children.length + 1), 0, literal(`r${round}`));
    }
  });

  it("should return undefined past either end and for an absent node", () => {
    // Given: an array and a node outside it
    const children = nodes(3);
    const [first, , last] = children;
    if (!first || !last) throw new Error("fixture must have three children");
    // When / Then: stepping off either end or from a stranger yields undefined
    expect(siblingAt(children, last, 1)).toBeUndefined();
    expect(siblingAt(children, first, -1)).toBeUndefined();
    expect(siblingAt(children, literal("x"), 1)).toBeUndefined();
    expect(siblingAt([], literal("x"), -1)).toBeUndefined();
  });

  it("should keep interleaved cursors over one array and over disjoint arrays exact", () => {
    // Given: two cursors over one array and one over a disjoint array
    const shared = nodes(40, "mixed");
    const other = nodes(25);
    let forward = shared[0];
    let backward = shared.at(-1);
    let third = other[0];
    const seen: [Raw.ChildNode[], Raw.ChildNode[], Raw.ChildNode[]] = [[], [], []];
    // When: they advance in lockstep (bounded by the longest array)
    for (let step = 0; step < 40; step++) {
      if (forward) seen[0].push(forward);
      if (backward) seen[1].push(backward);
      if (third) seen[2].push(third);
      forward = forward && siblingAt(shared, forward, 1);
      backward = backward && siblingAt(shared, backward, -1);
      third = third && siblingAt(other, third, 1);
    }
    // Then: each cursor visited its own array exactly
    expect(seen[0]).toEqual(shared);
    expect(seen[1]).toEqual([...shared].reverse());
    expect(seen[2]).toEqual(other);
  });
});
