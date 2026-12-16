// Checks that change-epoch stamps change exactly when a dependency changed, against a naive model.
import { describe, expect, it } from "vitest";
import { type ChangeKind, createChangeEpochs, maxAttributeNames } from "../src/change-epochs.js";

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

const kinds: readonly ChangeKind[] = [
  "structure",
  "id",
  "class",
  "attributePresence",
  "anyAttributeValue",
  "text",
];

describe("createChangeEpochs", () => {
  it("should keep a class dependency valid across a text bump and invalidate it on a class bump", () => {
    // Given: an entry that depends on class tokens only
    const epochs = createChangeEpochs();
    const classes = epochs.dependency(["class"]);
    const built = classes.stamp();
    // When: text changes
    epochs.bump("text");
    // Then: the entry is still valid
    expect(classes.stamp()).toBe(built);
    // When: a class changes
    epochs.bump("class");
    // Then: the entry is stale
    expect(classes.stamp()).not.toBe(built);
  });

  it("should invalidate a name dependency only on writes to that name", () => {
    // Given: an entry that depends on the value of attribute "name"
    const epochs = createChangeEpochs();
    const byName = epochs.dependency(["structure"], ["name"]);
    const built = byName.stamp();
    // When: other attributes and kinds change
    epochs.bump("anyAttributeValue", "aria-expanded");
    epochs.bump("class");
    // Then: the entry is still valid
    expect(byName.stamp()).toBe(built);
    // When: "name" itself is written
    epochs.bump("anyAttributeValue", "name");
    // Then: the entry is stale
    expect(byName.stamp()).not.toBe(built);
  });

  it("should invalidate an any-value dependency on every value write, named or not", () => {
    // Given: an entry that depends on any attribute value
    const epochs = createChangeEpochs();
    const any = epochs.dependency(["anyAttributeValue"]);
    let built = any.stamp();
    for (const name of ["x", "x", "y", undefined]) {
      // When: a value is written, with or without a name
      epochs.bump("anyAttributeValue", name);
      // Then: the entry is stale every time
      expect(any.stamp()).not.toBe(built);
      built = any.stamp();
    }
  });

  it("should invalidate every name dependency on a value write with no name", () => {
    // Given: entries that depend on two names, one never written
    const epochs = createChangeEpochs();
    epochs.bump("anyAttributeValue", "x");
    const x = epochs.dependency([], ["x"]);
    const y = epochs.dependency([], ["y"]);
    const [builtX, builtY] = [x.stamp(), y.stamp()];
    // When: a value write of unknown name lands
    epochs.bump("anyAttributeValue");
    // Then: both are stale
    expect(x.stamp()).not.toBe(builtX);
    expect(y.stamp()).not.toBe(builtY);
  });

  it("should invalidate name dependencies when the name map overflows", () => {
    // Given: an entry depending on "x", written once, and one on a never-written name
    const epochs = createChangeEpochs();
    epochs.bump("anyAttributeValue", "x");
    const x = epochs.dependency([], ["x"]);
    const quiet = epochs.dependency(["class"], ["never"]);
    const [builtX, builtQuiet] = [x.stamp(), quiet.stamp()];
    // When: more distinct names than the map holds are written, "x" not among them
    for (let index = 0; index < maxAttributeNames; index += 1) {
      epochs.bump("anyAttributeValue", `n${index}`);
    }
    // Then: both name dependencies are stale
    expect(x.stamp()).not.toBe(builtX);
    expect(quiet.stamp()).not.toBe(builtQuiet);
  });

  it("should never repeat a stamp for a name written again after an overflow", () => {
    // Given: "x" written many times, so its counter is far ahead, then stamped
    const epochs = createChangeEpochs();
    for (let index = 0; index < 1000; index += 1) epochs.bump("anyAttributeValue", "x");
    const x = epochs.dependency(["text"], ["x"]);
    const seen = new Set([x.stamp()]);
    // When: an overflow clears the map, then "x" is written again repeatedly
    for (let index = 0; index <= maxAttributeNames; index += 1) {
      epochs.bump("anyAttributeValue", `n${index}`);
    }
    for (let index = 0; index < 2000; index += 1) {
      // Then: every stamp after a write to "x" is new
      expect(seen.has(x.stamp())).toBe(false);
      seen.add(x.stamp());
      epochs.bump("anyAttributeValue", "x");
    }
  });

  it("should read a never-written name without remembering it", () => {
    // Given: dependencies on many more never-written names than the map holds
    const epochs = createChangeEpochs();
    const names = Array.from({ length: maxAttributeNames * 2 }, (_, index) => `q${index}`);
    const readers = epochs.dependency([], names);
    // When: they are stamped, then a fresh name is written
    readers.stamp();
    epochs.bump("anyAttributeValue", "fresh");
    const fresh = epochs.dependency([], ["fresh"]);
    const built = fresh.stamp();
    epochs.bump("anyAttributeValue", "other");
    // Then: reads caused no overflow, so the fresh name is still valid
    expect(fresh.stamp()).toBe(built);
  });

  it("should agree with a naive changed-since model over random bumps", () => {
    // Given: random entries over kinds and a name pool larger than the map, with a naive model
    const pick = random(0x5eed);
    const pool = Array.from({ length: maxAttributeNames + 64 }, (_, index) => `a${index}`);
    const epochs = createChangeEpochs();
    const remembered = new Set<string>();
    type Entry = {
      kinds: ChangeKind[];
      names: string[];
      dependency: ReturnType<typeof epochs.dependency>;
      built: number;
      changed: boolean;
    };
    const entries: Entry[] = [];
    const restamp = (entry: Entry): void => {
      entry.built = entry.dependency.stamp();
      entry.changed = false;
    };
    const touchNamed = (match: (names: string[]) => boolean): void => {
      for (const entry of entries) if (match(entry.names)) entry.changed = true;
    };
    for (let step = 0; step < 6000; step += 1) {
      if (entries.length < 40 && pick(4) === 0) {
        const entryKinds = kinds.filter(() => pick(3) === 0);
        const names = Array.from(
          { length: pick(3) },
          () => pool[pick(8) ? pick(6) : pick(pool.length)] ?? "",
        );
        const entry: Entry = {
          kinds: entryKinds,
          names,
          dependency: epochs.dependency(entryKinds, names),
          built: 0,
          changed: false,
        };
        restamp(entry);
        entries.push(entry);
      }
      // When: a random kind is bumped, value writes mostly naming a small hot set
      const kind = kinds[pick(kinds.length)] ?? "text";
      const name =
        kind !== "anyAttributeValue" || pick(20) === 0
          ? undefined
          : (pool[pick(3) ? pick(6) : pick(pool.length)] ?? "");
      epochs.bump(kind, name);
      for (const entry of entries) if (entry.kinds.includes(kind)) entry.changed = true;
      if (kind === "anyAttributeValue") {
        if (name === undefined) {
          remembered.clear();
          touchNamed((names) => names.length > 0);
        } else {
          if (!remembered.has(name) && remembered.size >= maxAttributeNames) {
            remembered.clear();
            touchNamed((names) => names.length > 0);
          }
          remembered.add(name);
          touchNamed((names) => names.includes(name));
        }
      }
      // Then: each entry's stamp is unchanged exactly when the model saw no change
      for (const entry of entries) {
        expect(entry.dependency.stamp() === entry.built, `step ${step}`).toBe(!entry.changed);
        if (entry.changed && pick(2) === 0) restamp(entry);
      }
    }
  });
});
