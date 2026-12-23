// Per-Window change counters that let a cache entry prove, in one sum, that nothing it read has changed.

/**
 * A kind of DOM change. A mutation bumps every kind it affects: setting a new `id` attribute
 * bumps `attributePresence`, `id` and `anyAttributeValue` with the name `"id"`.
 */
export type ChangeKind =
  | "structure"
  | "id"
  | "class"
  | "attributePresence"
  | "anyAttributeValue"
  | "text";

/** A dependency fixed once per cache. Its stamp is unchanged exactly while no dependency changed. */
export interface ChangeDependency {
  /** Sums the counters the dependency reads. Allocation-free. */
  readonly stamp: () => number;
}

/** Monotonic change counters for one Window. */
export interface ChangeEpochs {
  /**
   * Records a change of `kind`. For `anyAttributeValue`, `name` is the attribute whose value was
   * written; omit it when the name is unknown, which invalidates every name dependency. Names are
   * compared as given, so the caller lowercases them where the document is HTML.
   */
  readonly bump: (kind: ChangeKind, name?: string) => void;
  /**
   * Describes what a cache entry reads: whole kinds, plus the values of attributes in `names`.
   * Depending on `anyAttributeValue` covers every value write, named or not.
   */
  readonly dependency: (
    kinds: readonly ChangeKind[],
    names?: readonly string[],
  ) => ChangeDependency;
}

/** The most distinct attribute names tracked before the map is cleared. */
export const maxAttributeNames = 256;

/**
 * Creates the counters for one Window. Counters only grow and stay exact below 2^53 bumps.
 * @example
 * const epochs = createChangeEpochs();
 * const byName = epochs.dependency(["structure"], ["name"]);
 * const entry = { members, stamp: byName.stamp() };
 * epochs.bump("anyAttributeValue", "name");
 * const fresh = entry.stamp === byName.stamp(); // false
 */
export function createChangeEpochs(): ChangeEpochs {
  let structure = 0;
  let id = 0;
  let classes = 0;
  let presence = 0;
  let text = 0;
  // Counts every value write, and is the clock a named write records as that name's counter.
  let anyValue = 0;
  // A name absent from the map last changed no later than this. Clearing happens just after the
  // clock ticks, so the clock is above every old entry and each name's counter moves forward.
  let floor = 0;
  const lastWrite = new Map<string, number>();

  const forgetNames = (): void => {
    lastWrite.clear();
    floor = anyValue;
  };

  const bump = (kind: ChangeKind, name?: string): void => {
    switch (kind) {
      case "structure":
        structure += 1;
        return;
      case "id":
        id += 1;
        return;
      case "class":
        classes += 1;
        return;
      case "attributePresence":
        presence += 1;
        return;
      case "text":
        text += 1;
        return;
      case "anyAttributeValue":
        anyValue += 1;
        if (name === undefined) return forgetNames();
        if (lastWrite.size >= maxAttributeNames && !lastWrite.has(name)) forgetNames();
        lastWrite.set(name, anyValue);
    }
  };

  const dependency = (
    kinds: readonly ChangeKind[],
    names: readonly string[] = [],
  ): ChangeDependency => {
    const reads = new Set(kinds);
    const [s, i, c, p, t, a] = [
      reads.has("structure"),
      reads.has("id"),
      reads.has("class"),
      reads.has("attributePresence"),
      reads.has("text"),
      reads.has("anyAttributeValue"),
    ];
    const fixedNames = [...names];
    return {
      stamp: () => {
        let sum =
          (s ? structure : 0) +
          (i ? id : 0) +
          (c ? classes : 0) +
          (p ? presence : 0) +
          (t ? text : 0) +
          (a ? anyValue : 0);
        // Reads never insert, so only written names occupy the map.
        for (const name of fixedNames) sum += lastWrite.get(name) ?? floor;
        return sum;
      },
    };
  };

  return { bump, dependency };
}
