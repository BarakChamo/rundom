// Tracks live Range boundary points through tree changes using weak registrations.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";
import { positionOf } from "./child-position.js";

export type Point = { node: Raw.Node; offset: number };
export type RangePoints = {
  start: Point;
  end: Point;
  observers?: Set<() => void>;
  registration?: Registration;
};
type Registration = {
  readonly state: WeakRef<RangePoints>;
  /** Registrations whose boundary nodes changed since the index last filed them. */
  readonly unfiled: Set<Registration>;
  /** The per-node sets that hold this registration. */
  filed: Set<Registration>[];
};

function samePoint(first: Point, second: Point): boolean {
  return first.node === second.node && first.offset === second.offset;
}

/** Updates live endpoints and notifies selections only when a boundary moved. */
export function setRangePoints(points: RangePoints, start: Point, end: Point): void {
  const observers = points.observers;
  const changed =
    observers?.size && (!samePoint(points.start, start) || !samePoint(points.end, end));
  const { registration } = points;
  if (registration && (points.start.node !== start.node || points.end.node !== end.node))
    registration.unfiled.add(registration);
  points.start = start;
  points.end = end;
  if (observers && changed) for (const notify of observers) notify();
}

function parent(node: Raw.Node): Raw.ParentNode | null {
  return "parentNode" in node ? node.parentNode : null;
}

function path(node: Raw.Node): Raw.Node[] {
  const result: Raw.Node[] = [node];
  for (let owner = parent(node); owner; owner = parent(owner)) result.push(owner);
  return result.reverse();
}

/** Returns boundary order, or undefined when the points belong to different trees. */
export function comparePoints(a: Point, b: Point): number | undefined {
  if (a.node === b.node) return a.offset - b.offset;
  const aPath = path(a.node);
  const bPath = path(b.node);
  if (aPath[0] !== bPath[0]) return undefined;
  let index = 1;
  while (index < aPath.length && index < bPath.length && aPath[index] === bPath[index]) index++;
  const common = aPath[index - 1];
  if (!common || !("childNodes" in common)) return undefined;
  const indexOf = (node: Raw.Node | undefined): number =>
    positionOf(common.childNodes, node as Raw.ChildNode);
  if (index === aPath.length) return a.offset <= indexOf(bPath[index]) ? -1 : 1;
  if (index === bPath.length) return b.offset <= indexOf(aPath[index]) ? 1 : -1;
  return indexOf(aPath[index]) - indexOf(bPath[index]);
}

function within(node: Raw.Node, ancestor: Raw.Node): boolean {
  for (let current: Raw.Node | null = node; current; current = parent(current)) {
    if (current === ancestor) return true;
  }
  return false;
}

/** Creates the weak boundary registry for a document. */
export function createRangeIndex() {
  const registrations = new Set<Registration>();
  const unfiled = new Set<Registration>();
  // A mutation visits only the ranges with a boundary in a node it changes.
  const byNode = new WeakMap<Raw.Node, Set<Registration>>();
  // Collected ranges are dropped in passes that each follow a doubling of the live ones.
  let sweepAt = 256;

  function forget(registration: Registration): void {
    registrations.delete(registration);
    unfiled.delete(registration);
    for (const filed of registration.filed) filed.delete(registration);
  }

  function sweep(): void {
    for (const registration of registrations) if (!registration.state.deref()) forget(registration);
    sweepAt = Math.max(256, registrations.size * 2);
  }

  function fileAll(): void {
    for (const registration of unfiled) {
      const state = registration.state.deref();
      if (!state) {
        forget(registration);
        continue;
      }
      for (const filed of registration.filed) filed.delete(registration);
      const nodes = new Set([state.start.node, state.end.node]);
      registration.filed = Array.from(nodes, (node) => {
        let filed = byNode.get(node);
        if (!filed) byNode.set(node, (filed = new Set()));
        filed.add(registration);
        return filed;
      });
    }
    unfiled.clear();
  }

  function update(nodes: Iterable<Raw.Node>, transform: (point: Point) => Point): void {
    if (!registrations.size) return;
    fileAll();
    const affected = new Set<Registration>();
    for (const node of nodes)
      for (const registration of byNode.get(node) ?? []) affected.add(registration);
    for (const { state } of affected) {
      const points = state.deref();
      if (points) setRangePoints(points, transform(points.start), transform(points.end));
    }
  }

  /** The boundary nodes inside `root`, found from whichever of the subtree or the ranges is smaller. */
  function* boundariesWithin(root: Raw.Node): Generator<Raw.Node> {
    const pending = [root];
    let visited = 0;
    for (let node = pending.pop(); node; node = pending.pop()) {
      if (visited++ > registrations.size) {
        for (const { state } of registrations) {
          const points = state.deref();
          if (!points) continue;
          if (within(points.start.node, root)) yield points.start.node;
          if (within(points.end.node, root)) yield points.end.node;
        }
        return;
      }
      yield node;
      if ("childNodes" in node) for (const child of node.childNodes) pending.push(child);
    }
  }

  return {
    register(state: RangePoints): () => void {
      if (registrations.size >= sweepAt) sweep();
      const registration: Registration = { state: new WeakRef(state), unfiled, filed: [] };
      state.registration = registration;
      registrations.add(registration);
      unfiled.add(registration);
      return () => {
        forget(registration);
        delete state.registration;
      };
    },
    inserted(parent: Raw.ParentNode, index: number, count: number): void {
      update([parent], (point) =>
        point.node === parent && point.offset > index
          ? { node: parent, offset: point.offset + count }
          : point,
      );
    },
    removed(parent: Raw.ParentNode, node: Raw.ChildNode, index: number): void {
      if (!registrations.size) return;
      update([parent, ...boundariesWithin(node)], (point) => {
        if (within(point.node, node)) return { node: parent, offset: index };
        if (point.node === parent && point.offset > index)
          return { node: parent, offset: point.offset - 1 };
        return point;
      });
    },
    dataReplaced(node: Raw.Node, offset: number, removed: number, inserted: number): void {
      update([node], (point) => {
        if (point.node !== node || point.offset <= offset) return point;
        if (point.offset <= offset + removed) return { node, offset };
        return { node, offset: point.offset + inserted - removed };
      });
    },
    textSplit(
      node: Raw.Node,
      remainder: Raw.Node,
      offset: number,
      owner: Raw.ParentNode,
      index: number,
    ): void {
      update([node, owner], (point) => {
        if (point.node === node && point.offset > offset)
          return { node: remainder, offset: point.offset - offset };
        if (point.node === owner && point.offset === index)
          return { node: owner, offset: index + 1 };
        return point;
      });
    },
    textMerged(
      node: Raw.Node,
      target: Raw.Node,
      offset: number,
      owner: Raw.ParentNode,
      index: number,
    ): void {
      update([node, owner], (point) => {
        if (point.node === node) return { node: target, offset: offset + point.offset };
        if (point.node === owner && point.offset === index) return { node: target, offset };
        return point;
      });
    },
  };
}
