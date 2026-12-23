# jsdom parity and scaling plan

December 16, 2026. This plan follows a review of the last source batch and a 60-operation speed sweep against jsdom 31.0.1. Figures quoted here are single runs on Node 26.13 on a shared development machine. Treat them as indicative and re-measure on Node 24 before quoting them.

Rule 14.4 caps a plan at about five slices, so this is a programme of nine small plans. Plans A0 to A3 are architecture work and land first, in order. Plans B1 to B5 are optimizations and run in parallel lanes.

## Status

As of 2026-12-16, on local branch `plan/jsdom-parity-and-scaling` (not pushed). `git log` on that branch is the record; this list is a summary.

- **Landed:** A0.1, A0.2, A0.3, A0.4, A1.1, A1.2, A1.3, A3.1, A3.2, A3.3, A3.4, A3.5, B1.1, B1.2, B1.3, B1.4, B1.5, B2.1, B2.2, B2.4 (index extension on append; the other two items were already done or measured at 0.2%), B2.5 (inheritance, logical pairs, shadow margins), B2.6 (important longhands, overflow, aliases, currentcolor), B2.7 (jsdom's default stylesheet as the user-agent origin; all 111 pinned pairs closed), B3.1, B3.4, B3.5, B4.1, B4.2, B4.3, B4.4. B4.5 was measured and the limits left as they are. A2.1, A2.2, A2.3, B3.6, the B4.6 fix and the positional-selector slice are also landed. The Rust parser track was removed on 2026-12-16; `bun run check` now passes as a whole with no known failures.
- **Measured and rejected:** B3.2 (WeakMaps are not what gets closed Windows promoted; per-Window classes are; see the project guide). B3.3 (warming the code cache costs every process about 1 ms and 0.9 MiB to save about 4 ms in those that read computed style; see the project guide).
- **B2.3:** the property-family projection was not built. A profile showed single-property frame construction was not the dominant cost; the read path was fixed directly instead (see the project guide). Reading every element's style once under an author sheet measured 65 ms before, 37 ms after, jsdom 20.5 ms; a first read in a fresh Window with a sheet is unchanged at about 112 µs against jsdom's 50 µs, because RunDOM builds per-Window declaration classes on first read and jsdom builds them at construction. Both remain open.
- **Next:** nothing in the plan. All lanes are finished; A2.4 was never needed.
- **Investigated, no code:** B4.6 and B5.1; see "Findings since the plan was written".
- **Not started:** A1.0 (optional extraction).
- **Never run for any slice:** `bun run conformance:api candidate` and the Web Platform Test selections (both need `.cache/jsdom-reference`), and the Material UI replay. The lab ran end to end on 2026-12-17 on a shared host; results are in `performance-lab-results.md`. It showed `id-write-lookup` still growing with list size (about 42 times jsdom at 4,096 items); that was fixed and re-measured flat and ahead of jsdom. A class write followed by a class lookup is still linear per operation, as it is in jsdom.
- **Scaling gate under load:** one traversal case measured 4.0 to 4.4 alone but crossed the limit of 8 in about one full-suite run in three while other agents were running. The helper now re-measures a failing verdict up to three times; four full-suite runs after that were clean.
- **Left for later slices:** Class writes always bump the style revision. A3.5's bench showed RunDOM about three times slower than jsdom on a cold first style read and on reading every element's style once under an author sheet (indicative; to be confirmed in the lab). The Web Platform Test selections and the Material UI replay need `.cache/jsdom-reference` and `.cache/qualification-replay/mui`, which are absent; `replay.sh` has no Ant Design target. Older jsdom differences found in A3.5: jsdom keeps applying a `<style>` after its type changes to `text/plain`; `setAttributeNS(null, "p:data-x")` yields `undefined:data-x` in RunDOM; under `@scope (section)` RunDOM matches the scope root itself. B2.7 costs: constructing 200 Windows that read style measured about 12% more instructions and 6% more time, over the 5% target, and a document with many user-agent-styled elements plus a small author sheet measured about 6% more instructions; accepted for jsdom parity, worth revisiting. Still different from jsdom: `ButtonText` in dark scheme, `transition` serialized as `0ms` not `0s`, and `::marker` content once an `li` stops being a list item. `styles.ts` does not yet pass the structure dependency to `compileSelector`, so stepped `:nth-*` in computed-style matching stays linear; `of S` forms and stepped selectors outside the direct grammar also stay linear. B3.1 measured about 4 to 6% on script-enabled construction, at the edge of the 5% bar; kept because it removes code. Older jsdom differences pinned by B4.4's test: RunDOM copies option selectedness on clone, does not copy a prefixed XHTML checkbox's checkedness, and copies `clonable` shadow roots. With scripting off, jsdom escapes `noscript` text when serializing and RunDOM does not. In quirks mode jsdom matches `#a` and `.b` case-insensitively and RunDOM does not (found in A3.4, predates it). The A3.4 gate's Web Platform Test selections, framework replays and lab cases were not run. `form.elements`, `table.rows`, `select.options`, `datalist.options` and `map.areas` are still keyed on `revision` after A3.3, so they rebuild on `class`, `id` and `name` writes. A3.2 added about 225 instructions (about 6%) to each `setAttribute`. the scaling gate reuses its fixture, so it does not cover a first walk over a new list. `findIndex` lookups in `insertionPlan` and the Range code still scan. Front insertion and removal on very large lists pay for array shifting. Forced-GC figures in `performance-lab-results.md` and `focus-cascade-and-material-ui-rss.md` predate A0.4 and are not re-measured.

## Requirement

RunDOM must never be slower than jsdom 31.0.1 on any DOM operation, must match TurboDOM on equal passing work in real suites, and must keep jsdom's observable behaviour. Today it fails the first on wide and deep trees, and its invalidation design caps the second.

### Evidence

Measured against jsdom, 2,048-wide lists and a 400-deep chain unless a row says otherwise:

| Operation                                                    | RunDOM against jsdom |
| ------------------------------------------------------------ | -------------------: |
| Repeated `getElementsByClassName(x).length`, no mutation     |  about 1,000× slower |
| Repeated `getElementsByTagName(x)[0]`, no mutation           |    about 760× slower |
| `label.control`                                              |          158× slower |
| `children[i]` loop                                           |           96× slower |
| `isConnected` (400 deep)                                     |           84× slower |
| `childElementCount`                                          |           76× slower |
| `tr.rowIndex`                                                |           53× slower |
| `getRootNode` (400 deep)                                     |           33× slower |
| `getComputedStyle(e).visibility` on each ancestor (400 deep) |           30× slower |
| `matches(":nth-child(even)")`                                |           15× slower |
| `getComputedStyle(leaf).display` (400 deep)                  |            9× slower |
| id write, then `getElementById`                              |            8× slower |
| `nextSibling` / `previousSibling` walk                       |            5× slower |
| `form.elements[name]`                                        |          4.9× slower |
| `TreeWalker` / `NodeIterator` full pass                      |   2.2 to 2.5× slower |

`Array.from(el.children)` on 4,096 children took 173 ms against 0.65 ms. A `TreeWalker` pass over 80,000 siblings took 407 ms against 5 to 8 ms.

Other measured facts:

- V8 rejects the shipped code cache under `--expose-gc` and `--stack-trace-limit`; load plus first style read went from 595M to 963M instructions, and the Window loader compiles the bundle twice. The memory lab passes `--expose-gc`.
- Window create and close costs 324 µs with scripts off and 486 µs with Vitest's options. Reading every global doubles each figure. The lab defaults to scripts off.
- jsdom returns the same collection object from repeated `getElementsByTagName` and `getElementsByClassName` calls; RunDOM returns a new one.
- Confirmed behaviour differences from jsdom: negative zero in lean CSS values, `transition-property: default`, a lazy-interface `defineProperty` sequence that throws, MutationObserver callback order, and unblocked bad ports.

## Boundary and contract

- **Boundary:** the public `jsdom` facade (`packages/jsdom`) and `@run-dom/dom`. No new exports, no new dependencies, no root-config changes.
- **Inputs and outputs:** unchanged. Every change is internal derived state, or a behaviour correction toward jsdom.
- **Error cases:** unchanged, except three corrections toward jsdom: bad-port requests fail as a network error, CORS redirects carrying credentials fail, and the lazy-interface `defineProperty` sequence stops throwing.
- **Invariants that hold after every slice:**
  1. A cached position, list or style result is used only after validation against current state; a stale hint must be harmless.
  2. No new strong references from module scope to a node, document or Window that outlive `window.close()`.
  3. No new observable keys, descriptors or prototype changes; `window-surface.{host,vm}.txt` snapshots stay byte-identical unless the slice says otherwise.
  4. Every fast path has a differential test against the slow path or against the installed jsdom 31.0.1.

## Brief for every slice

- **Setup:** Node 24.22.3 (the Window surface snapshot fails on Node 26), `bun install --frozen-lockfile`, then `bun run build`. Rebuild `packages/dom` after every source edit; tests run against `dist`.
- **Read first:** `.agents/skills/tenets/SKILL.md`, rules 01, 02, 04, 11, 15, `profiles/typescript.md`, and the project-guide section the slice names.
- **Order of work:** write the failing test first and confirm it fails for the stated reason. Then make the smallest change. Then run the gate.
- **Gate:** `bun run check`, then `bun run conformance:api candidate`. Slices touching Window assembly or the Vitest environment also run `bun run conformance:vitest`.
- **Measure:** `bun run benchmark:lab` on the scenario the slice names, alone on the machine, never overlapping a build or test run. Report before and after.
- **Forbidden:** non-null `!` on nullable values, `any`, new dependencies, edits outside the slice's write set, weakening or deleting a test, committing red.
- **Differential reference:** real jsdom is at `packages/jsdom/node_modules/jsdom`.
- **Known baseline:** the seven native-parser test failures and the 14 `native-parser.ts` type errors are gone with the Rust track (removed 2026-12-16); both packages typecheck clean. On Node 26, `css-declaration-view.test.ts > publishes fresh computed views whose reflection shows only supported indices` also failed; confirm on Node 24 before treating it as a regression.
- **Done means:** the red test is green, the gate passes, the lab number is reported, and the slice's project-guide paragraph is written.

## Parallelization

`packages/dom/src/window.ts` is one 22k-line file and almost every DOM change writes it. Rule 15.1 allows parallel work only on disjoint write sets.

- **Lane W** owns `window.ts`. One writer at a time, slices in the order given.
- **Lanes S, T, F, B, L** own other files and run in parallel with W and with each other.
- New logic goes into new files wherever possible, so `window.ts` receives call-site edits only.
- **Convergence points:** `docs/project-guide.md` (each slice appends one dated paragraph at the end of "Contracts and tests"; the integrator lands these serially), the two window-surface snapshots (Lane W only), and `packages/jsdom/bench/lab/scenarios.ts` (Lane L only; other lanes ask L for the scenario they need).

| Lane | Write set                                                                                   |
| ---- | ------------------------------------------------------------------------------------------- |
| W    | `packages/dom/src/window.ts`, new `child-position.ts`, `change-epochs.ts`, `query-index.ts` |
| S    | `styles.ts`, `css-*.ts`, `inline-declaration.ts`, `lazy-interface.ts`                       |
| T    | `traversal.ts`, `events.ts`, `mutations.ts`                                                 |
| F    | `packages/jsdom/src/**`                                                                     |
| B    | `packages/dom/src/*-loader.cjs`, `packages/dom/scripts/**`, `packages/dom/package.json`     |
| L    | `packages/jsdom/bench/lab/**`, the scaling test helper                                      |

Each lane also writes the test files its slices name.

## Examples

Each line is a test to write. Paths are under `packages/jsdom/test/` unless stated.

| Example                                                                                                                                                         | Test file                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| A `children[i]` loop at 4n children takes under 8× the time at n                                                                                                | `scaling-contracts.test.ts`                          |
| Same for sibling walk, `TreeWalker`, `NodeIterator`, `nextElementSibling`, `wholeText`                                                                          | `scaling-contracts.test.ts`                          |
| Same for repeated `getElementsByTagName(x).length` and `getElementsByClassName(x).length` with no mutation                                                      | `scaling-contracts.test.ts`                          |
| `getElementsByTagName("a") === getElementsByTagName("a")`, and identity after each mutation kind matches jsdom                                                  | `collection-identity-contracts.test.ts`              |
| A sibling hint stays correct after insert before, remove, move to another parent, `replaceChildren`, `innerHTML`, adoption                                      | `child-position-contracts.test.ts`                   |
| A `data-x` value write keeps `querySelectorAll("[data-testid]")` correct, including selectors naming `data-x` in `:not()` and `:has()`, uppercase names and XML | `scoped-invalidation-contracts.test.ts`              |
| `margin-top:-0px` computes `0px`; `transition-delay:-0s` computes `0s`; `transition-property:default` computes `all`                                            | `css-lean-declarations-contracts.test.ts`            |
| A non-configurable then `writable:false` redefine on `CSSFontFaceDescriptors` does not throw                                                                    | `lazy-css-interface-contracts.test.ts`               |
| Two observers with records queued in reverse creation order run in creation order                                                                               | `mutations.test.ts`                                  |
| An XHR to `http://localhost:6665/` ends with status 0 and no connection                                                                                         | `http-transition-contracts.test.ts`                  |
| A cross-origin 302 to `http://u:p@host/` is a network error                                                                                                     | `http-transition-contracts.test.ts`                  |
| The bundle is compiled once, not twice, when the code cache is rejected                                                                                         | `packages/dom/test/window-compilation-cache.test.ts` |
| Single-property `display` and `visibility` equal the full-cascade value for every element in the CSS fixtures                                                   | `computed-projection-contracts.test.ts`              |
| Inline lean block `cssText` equals cssstyle's for every admitted property                                                                                       | `css-lean-declarations-contracts.test.ts`            |

The scaling threshold (8× for a 4× size increase; quadratic growth gives 16×) uses the best of five runs. It is a starting value to tune on Node 24 in slice A0.1.

## Slices

### Plan A0: measurement gate (Lanes L and B)

Nothing in Lane W starts before A0.1 lands.

| Slice | Files                                                                                                  | Red test first                                                                              | Change                                                                                                                                                                                                                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A0.1  | new `test/scaling-contracts.test.ts`, new `test/scaling.ts` helper                                     | Helper self-test: a deliberately quadratic function fails, a linear one passes              | The helper runs an operation at n=512 and n=2,048, best of five, and asserts the ratio. Seed it only with operations that pass today (`childNodes[i]`, a `querySelectorAll` index loop). Later slices add their own cases red.                                                                                                                                                    |
| A0.2  | `bench/lab/scenarios.ts`, `contracts.ts`                                                               | `performance-lab.test.ts`: the new scenario names resolve                                   | Add scenarios `children-index`, `sibling-walk`, `live-collection-repeat`, `deep-computed-chain`, `label-control`, `id-write-lookup`, `attr-write-then-query`. Add a `scriptMode: dangerously` variant of `windows-create-close`, `globals-read` and `parse-html` using Vitest's options (`runScripts: "dangerously"`, `pretendToBeVisual: true`, `url: "http://localhost:3000"`). |
| A0.3  | `window-loader.cjs`, `css-runtime-loader.cjs`, `scripts/build-window-cache.mjs`, `build-css-cache.mjs` | `window-compilation-cache.test.ts`: under `--expose-gc` the implementation is compiled once | Write `process.versions.v8` into the cache header and skip the cache when it differs. On `cachedDataRejected`, run the script already compiled instead of calling `require` again. Give the CSS loaders the same fallback.                                                                                                                                                        |
| A0.4  | `bench/lab/laboratory.ts`                                                                              | The lab memory run reports that the cache was accepted                                      | Stop the memory lab measuring the rejected-cache path: expose GC after load through `v8.setFlagsFromString`, or assert acceptance. Re-baseline the RSS figures in `performance-lab-results.md`.                                                                                                                                                                                   |

Also in A0: run the facade suite on Node 24 and record whether the `css-declaration-view.test.ts` case named under "Known baseline" fails there.

### Plan A1: child position (Lane W, then T)

Design decision: store a position hint per child node in a private slot, using the stamping pattern in `node-records.ts` and `wrapper-handles.ts`. Stamp lazily on first lookup. Read it as `children[hint] === node ? hint : children.indexOf(node)` and refresh on a miss. Because every read is validated, no mutation path updates or clears it. Do not use a module-level "last array" memo: it pins an array and fails for interleaved walks.

| Slice           | Files                                                                                                                | Red test first                                                                                                            | Change                                                                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1.0 (optional) | `window.ts`, new `tree-kernels.ts`                                                                                   | None; the surface snapshots and lab numbers must be unchanged                                                             | Move the module-level helpers above `buildWindow` (lines 1 to 2551: tree kernels, sibling walkers, `treeRoot`) into their own file. They capture no per-Window state. Nothing else depends on this slice. |
| A1.1            | new `packages/dom/src/child-position.ts`, new `packages/dom/test/child-position.test.ts`                             | Unit test: `positionOf` returns the right index after the array is spliced before, at and after the hinted slot           | Export `positionOf(children, node): number`. No `window.ts` edit.                                                                                                                                         |
| A1.2            | `window.ts` (`walkSibling` L1343, `walkElementSibling` L1368, `adjacentElement` near L12739, `wholeText` near L5930) | Scaling cases for `nextSibling`, `previousSibling`, `nextElementSibling`, `wholeText`; `child-position-contracts.test.ts` | Replace each `siblings.indexOf(record)` with `positionOf`. Before removing a node, check `children.at(-1) === node` first.                                                                                |
| A1.3 (Lane T)   | `traversal.ts` (`sibling` L83; callers L107, 119, 264, 357, 392)                                                     | Scaling cases for `TreeWalker.nextNode`, `previousNode`, `NodeIterator`                                                   | Make `sibling()` call `positionOf` when it has no valid hint, so every caller is covered.                                                                                                                 |

Measure with `sibling-walk` and `parse-html-traverse`.

### Plan A2: derived element lists (Lane W)

| Slice | Files                                                                                                      | Red test first                                                                                                                                                                                                                                | Change                                                                                                                                                                                                                                                                                                                |
| ----- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A2.1  | `window.ts` `childElements` L6400 to 6420                                                                  | Scaling cases for `children[i]`, `children.length`, `Array.from(children)`, `childElementCount`                                                                                                                                               | Keep `{revision, elements}` in the collection's closure. Rebuild when `revision` differs. `length` and `at` read the array.                                                                                                                                                                                           |
| A2.2  | `window.ts` `elementsByTag`, `elementsByClass`, `elementsByNamespace` (called at L7119 to 7133, L17957 on) | `collection-identity-contracts.test.ts`, written by running the same script against installed jsdom and copying its answers for: no mutation, child insert under the root, attribute write, insert elsewhere in the document, a detached root | Memoize the collection object per root and argument, cleared on the same events as jsdom. Read jsdom's `memoizeQuery` and `_clearMemoizedQueries` to learn the exact rule; do not guess it.                                                                                                                           |
| A2.3  | `window.ts`                                                                                                | Scaling cases for `label.control`, `tr.rowIndex`, `form.elements[name]`, `matches(":nth-child")`, id write then `getElementById`                                                                                                              | `label.control` (L16198) resolves `for` through the document id index instead of a tree walk. `rowIndex` uses `positionOf` when the row's parent is the table or a single section. For the others, profile first with `node --cpu-prof` and fix the one dominant scan each; report if a fix needs more than 30 lines. |
| A2.4  | `window.ts` computed-style closure L20067 to 20087                                                         | Scaling case: `getComputedStyle(e).visibility` up a chain of depth 100 against depth 400                                                                                                                                                      | Walk to the root once; when the plain root is a document it is also the composed root and owner. Leave `isConnected` and `getRootNode` linear in depth unless the lab shows a loss at depth 20.                                                                                                                       |

### Plan A3: scoped invalidation (Lane W)

Today any attribute write calls `invalidateQueryIndices()` (`window.ts` L6014), which drops the query index, every remembered query result and every live-collection cache. `advanceRevision` (L3397) bumps `computedStyleRevision` for text edits.

Design: a per-Window set of monotonic counters, one per change kind. A cache entry records which kinds it depends on and the sum of those counters when it was built. It is valid while the sum is unchanged; counters only increase, so an equal sum means no dependency changed.

Kinds: `structure`, `id`, `class`, `attributePresence`, `anyAttributeValue`, `text`, plus a bounded map of per-name counters for attribute values (256 names; on overflow, clear the map and bump `anyAttributeValue`).

| Slice | Files                                                                                  | Red test first                                                                                                                                                                                                    | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A3.1  | new `packages/dom/src/change-epochs.ts`, new `packages/dom/test/change-epochs.test.ts` | An entry depending on `class` survives a `text` bump and dies on a `class` bump; name-map overflow invalidates name-dependent entries                                                                             | Export `createChangeEpochs()` with `bump(kind, name?)` and `stamp(deps)`. No `window.ts` edit.                                                                                                                                                                                                                                                                                                                                                                    |
| A3.2  | `window.ts`                                                                            | `scoped-invalidation-contracts.test.ts`, first block: every mutation path bumps the right kind. Enumerate the paths from the `advanceRevision`, `invalidateQueryIndices` and `recordAttributeMutation` call sites | Create the epochs per Window and bump them at every existing invalidation site, alongside the existing counters. No consumer changes yet, so behaviour is identical.                                                                                                                                                                                                                                                                                              |
| A3.3  | `window.ts` (`liveMembers` L3385)                                                      | `getElementsByTagName` membership survives an `aria-expanded` write and updates on insert; class collections update on a class write                                                                              | Give each live-collection cache entry a dependency set: tag depends on `structure`; class on `structure` and `class`; name on `structure` and the `name` attribute.                                                                                                                                                                                                                                                                                               |
| A3.4  | `window.ts`, `query-index.ts`                                                          | Contract block for the index and results, including `:not([data-x])`, `:has([data-x])`, uppercase attribute names, XML documents and namespaced writes                                                            | Keep the index when an existing non-id, non-class attribute changes value (buckets depend only on presence, id and class tokens; `query-index.ts` L100 to 107). Give each remembered result the attribute names its selector references, taken from `parseDirectSelector` compounds, lowercased. Selectors outside the direct grammar depend on `anyAttributeValue`. Delete the wholesale path once nothing calls it.                                             |
| A3.5  | `window.ts`, `styles.ts` (Lane S pairs with W)                                         | With a sheet holding no text-sensitive selector, a text edit leaves a completed frame valid; with `:empty` or `:has(` present it does not. Same for an `aria-*` write when no selector names that attribute       | Generalize `selectorsIgnoreStyleAttribute` (`styles.ts` L8282 to 8306) into "text-sensitive" and "referenced attribute names" summaries per collected sheet set. Skip the `computedStyleRevision` bump when the summary proves the edit unobservable. Treat `@import`, `@scope` and escaped selectors as referencing everything. Text deny-list: `:empty`, `:has(`, `:dir(`, `:valid`, `:invalid`, `:user-*`, `:blank`, `:placeholder-shown`, a `<style>` parent. |

Gate for A3.4 and A3.5: the Web Platform Test selections for selectors and CSS named in `qualification.md`, plus the Material UI and Ant Design replays. Measure with `attr-write-then-query`, `query-batched-mutation` and `list-reconcile`.

### Plan B1: correctness fixes (Lanes S, T, F)

These start in parallel with A0 and depend on nothing in A1 to A3.

| Slice | Lane | Files                                                      | Change                                                                                                                                                                                    |
| ----- | ---- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1.1  | S    | `styles.ts` L5174, L5196, L5231, L5209 to 5269             | Reject negative zero in `leanLength` and `leanTime`. Use `reservedWords` for `transition-property`. Replace the `!` assertions with narrowing.                                            |
| B1.2  | S    | `lazy-interface.ts` L67                                    | In `defineProperty`, also mirror when the target already holds the key as non-configurable.                                                                                               |
| B1.3  | S    | `css-declaration-view.ts` L70, `selector-signature.ts` L53 | Done differently: each memo clears itself in a microtask queued when it is first set in a turn, so no `closeWindow` call is needed and Windows dropped without `close()` are covered too. |
| B1.4  | T    | `mutations.ts` L319                                        | Number each observer at construction; sort the delivery batch by it.                                                                                                                      |
| B1.5  | F    | `main-resource.ts` L236 and L625 to 634, `websocket.ts`    | Add the fetch bad-port set (copy the list from jsdom's `jsdom-dispatcher.js`). Fail a CORS-tainted redirect whose target has a username or password.                                      |

### Plan B2: style resolution (Lane S, after A3.5)

| Slice | Files                                                                       | Red test first                                                                                              | Change                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B2.1  | `styles.ts` L9892 to 9898, L7326 to 7361; `inline-declaration.ts` L10 to 31 | Inline `cssText` equals cssstyle's for every admitted property; `el.style` stays lean after a computed read | In `computeStyle`, feed a lean inline block through `LeanDeclaration` (L5303) instead of calling `inlineStyle()`. Use `leanStoredValue` as the inline recognizer, single-entry results only. Exclude `statefulSetter` names, `overflow-x`, `overflow-y` and the radius corners.                                                                                            |
| B2.2  | `styles.ts` L9124, L8980 to 8989                                            | For every longhand, the deferred value equals the materialized value in three contexts                      | Answer non-winner, non-inherited, non-custom reads from `computedInitialValues` without materializing. Deny-list properties computed from others. First confirm against jsdom whether `pointer-events` inherits.                                                                                                                                                           |
| B2.3  | `styles.ts`, new `computed-projection.ts`                                   | `computed-projection-contracts.test.ts`: projection equals the full cascade for every fixture element       | For a first read of `display`, `visibility`, `content-visibility` or `position` on an element with no current frame in a flat scope, match only rules declaring that property family. Fall back to the full frame on `var()`, `inherit`, `revert`, `!important`, layers and shadow DOM. Highest-risk slice; drop it if the Ant Design Radio Group timing does not improve. |
| B2.4  | `styles.ts` L7438 to 7468, L7381 to 7392, L400 to 457                       | Existing stylesheet contracts stay green; add a case for a mutation path that changes style text            | Return the existing sheet when its source version is unchanged. Extend the subject index on append instead of rebuilding. Memoize `indexedSubjects` by key-set string, bounded.                                                                                                                                                                                            |

### Plan B3: Window and worker cost (Lanes W, B, F)

| Slice | Lane | Files                                                               | Change                                                                                                                                                                                                                                       |
| ----- | ---- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B3.1  | W    | `window.ts` L20289 to 20292, `script-realm.ts` L31 to 42            | Build `WindowMembers` directly onto the VM global through a pass-through base constructor instead of `Object.assign`. First check that V8 allows it on the global proxy. Key order and both surface snapshots must not change.               |
| B3.2  | W    | `window.ts` L1175, L2351, L1820, L3237 to 3239                      | Go or no-go first: `node --trace-gc` on 1,200 create and close cycles (8 full collections were seen). If Windows are being promoted, move the per-Window WeakMap entries onto the realm token as fields. If not, record the result and stop. |
| B3.3  | B    | `scripts/build-window-cache.mjs` L19 to 52                          | Warm the cache with Vitest's Window options, a small `<style>`, one computed read, one inline write and a `matches` or `closest` call. Keep it only if cache size, load time and RSS are net positive.                                       |
| B3.4  | F    | `packages/jsdom/src/cookies.ts`, `jsdom.ts` L7 to 19, `entry.mjs`   | Load tough-cookie on first cookie-jar use (3.9 ms of an 18 ms cold start). Contract-test `instanceof` and export identity before and after first use.                                                                                        |
| B3.5  | B    | `packages/dom/package.json` exports, `scripts/build-window.mjs` L27 | Point the ESM `import` condition at a shim that re-exports `window.cjs`, as `packages/jsdom/src/entry.mjs` does, so one cached copy loads.                                                                                                   |

### Plan B4: remaining DOM operations (Lanes W and T, after A3)

| Slice | Lane | Files                                            | Change                                                                                                                                                                                                       |
| ----- | ---- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B4.1  | W    | `html-fragment.ts` L92 to 120, `window.ts` L7029 | Fast path for `innerHTML` with no `<`, `&`, `\r` or `\0`, in HTML contexts other than `html`, `head`, `colgroup`, `frameset` and the table family. Differential test against parse5 over every context tag.  |
| B4.2  | T    | `mutations.ts` L89 to 138, L280 to 286           | Merge the two observed-node WeakMaps, inline the generator, skip the recipients Map for one recipient, wrap record nodes lazily.                                                                             |
| B4.3  | T    | `events.ts` L40, L1488                           | Mark `once` listeners removed during dispatch and compact once afterwards.                                                                                                                                   |
| B4.4  | W    | `window.ts` L2143 to 2215                        | In `cloneRawNode`, gate each side-table lookup on a "table ever written" flag and replace the pending objects with two arrays.                                                                               |
| B4.5  | W    | `window.ts` L593                                 | Re-measure repeated construction of one 4,096-row document. If the 32,768-node admission limit explains the 11 ms against 0.2 ms result, propose new limits with their memory cost; do not raise them blind. |

### Plan B5: memory investigation (Lane L)

| Slice | Change                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B5.1  | At the Material UI Select worker's peak, sample `v8.getHeapStatistics().malloced_memory`, `peak_malloced_memory`, `process.memoryUsage().external` and `v8.getHeapCodeStatistics()` for RunDOM and jsdom. Published figures show 71 MiB of RSS outside the heap for RunDOM against 20 MiB for jsdom. Report which cause holds: compile memory from `buildWindow`, loader buffers, or allocator retention. No code change. |

If B5.1 shows compile memory from the 19k-line `buildWindow` function, plan its split into per-family installer functions then, with that number behind it.

## Findings since the plan was written

Measured on Node 24.22.3 through the new lab scenarios and a direct probe, single runs on a loaded machine.

- **`deep-computed-chain` is level with jsdom at depth 4, 20 and 64** (ratios 0.88 to 0.97, no stylesheet in the fixture). The 30× figure in the evidence table came from a 400-deep chain. Slice A2.4 is therefore low priority: do it only if a styled fixture at depth 20 shows a loss.
- **The repeated-template cache is off in script-enabled Windows.** `new JSDOM(html)` with the same 1,024-row markup costs 735 µs by default and 3,541 µs with Vitest's options; unique markup costs 2,892 µs and 3,610 µs. `innerHTML` and `DOMParser` are unaffected. This is new slice B3.6.
- **Ordinary DOM work is slower in script-enabled Windows.** Creating and appending 100 elements costs 33 µs by default and 46 µs with Vitest's options. The cause is not known. This is new slice B4.6.
- The new lab scenarios confirm the remaining rows of the evidence table at 4,096 items: `children-index` 276× slower than jsdom, `live-collection-repeat` 178×, `label-control` 120×, `id-write-lookup` 40×, sibling walks 11 to 12×.

| Slice | Lane | Files                         | Change                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | ---- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B3.6  | W    | `window.ts` L743 to 751       | `needsLiveParser` includes `scriptingEnabled`, so script-enabled Windows bypass the inactive parser and its template cache. Take the inactive path when the markup contains none of `<script`, `<noscript`, `<iframe`, `<frame`, `<object`, `<embed`, `<svg`, an inline `on*=` handler or `shadowrootmode`, and there is no `beforeParse`. Verify `readyState` and event order against jsdom. |
| B4.6  | W    | none until the cause is known | Profile element creation and append in a Vitest-shaped Window against a default one (`node --cpu-prof`), name the extra work, and propose a fix with its expected gain. No code change in this slice.                                                                                                                                                                                         |

### Script-enabled Windows, investigated (B4.6)

Instruction counts per iteration on Node 24.22.3, shared machine; verify before quoting.

- **Only `runScripts` costs anything.** `pretendToBeVisual` and `url` cost about nothing. In a process that only ever creates one Vitest-shaped Window, ordinary DOM work is 0 to 11% slower than in a default Window.
- **The 33 µs against 46 µs figure above was mostly a second Window in the process**, of any kind: per-Window prototypes make shared code polymorphic (`Records.read` rose from 19 to 102 ms in the profile). jsdom pays more for the same thing (+56% against +24 to 35%).
- **B4.6 fix (Lane W, about 2 lines):** `finishInsertedContent` calls `activateInsertedScript(parent)` on every insertion when scripting is on. Guard both calls with the parent being a `<script>`. Expected gain: about 3% of append and 7% of `textContent` writes in script-enabled Windows.
- **B3.6 is a go, with a smaller gate than first written:** take the inactive-parser path unless the markup contains `<script` (keep the existing `beforeParse`, `shadowrootmode` and XML checks). With that gate the suite showed no new failures and the probes found no observable difference in `readyState`, event order, `<noscript>`, inline handlers, custom-element upgrade or `document.write`. Repeated 1,024-row markup fell from about 1,800 µs to about 613 µs in a Vitest-shaped Window.
- **B3.1 is confirmed worth doing:** of the extra 3.3M instructions a script-enabled Window costs to create, `vm.createContext` is about 130 µs and cannot be removed (jsdom pays it too); `Object.assign` of 157 bindings onto the global is about 32 µs and can. Node 24 allows private fields on the VM global proxy.
- **Not determined:** whether Vitest's `vmThreads`/`vmForks` pools put many Windows in one process, which decides whether the second-Window cost reaches real users.
- **Existing differences from jsdom found on both parser paths, not changed:** at constructor return RunDOM's `readyState` is `"loading"` and jsdom's is `"interactive"`; RunDOM fires `load` before the first timer and jsdom after it.

### Memory outside the heap, investigated (B5.1)

Stand-in workloads on a shared macOS host; the real Material UI replay was not available locally. Verify before quoting.

- **The published 71 MiB against 20 MiB gap is mostly a measurement artifact.** A bare Node process already has about 41 MiB of RSS outside its heap, so 20 MiB cannot be an instantaneous figure; the two numbers are maxima of separate series. After a GC, V8 keeps freed pages resident, and "peak RSS minus peak heap" varied from 77 to 468 MiB across identical runs for both providers.
- **The real difference is about 10 to 16 MiB of malloc** that the allocator keeps after a TurboFan compile of `computeStyle` (`styles.ts`, about 1,500 lines, 23 KB of bytecode). Stopping TurboFan on that one function brings RunDOM's peak malloc from 23 to 25 MiB down to 12, the same as jsdom.
- **Ruled out:** compile memory from `buildWindow` (it is never optimized), loader buffers (collected after compile), a rejected code cache (no difference), leaked contexts (none).
- **Decision:** do not split `buildWindow` for memory. Splitting `computeStyle` is the only lever, and it risks the hottest style path; do it only if 10 to 12 MiB per worker matters, with CPU measurement.
- **Better measurement needed:** take RSS and heap at the same instant, and report `vmmap` or `footprint` regions.
- **Side finding:** in a synchronous loop that never yields to the event loop, RunDOM keeps about 2.3 MiB per render cycle alive (removed elements and rules), because V8 holds `WeakRef` targets until the current job ends; jsdom keeps 0.03 MiB. One yield releases it, and Vitest yields between tests. A single test that renders many times without awaiting would grow.
- **Not determined:** whether a residual 0.07 MiB per cycle in a long-lived Window levels off (measured to 70 cycles).

### Follow-up for A3: positional selectors with A > 0

`:nth-child(2n+1)`, `:nth-last-child(2n+1)` and `:nth-of-type(2n+1)` are still linear per call (about 20,000 ns at 4,096 siblings against jsdom's 450; `querySelectorAll("li:nth-child(odd)")` 54 ms against 1.4 ms). The other positional selectors were made constant-time without a cache. An O(1) element index needs a trustworthy child-list version in `selectors.ts`. Once A3.2 has wired the change counters, either pass the Window's `structure` stamp into `compileSelector` (unsound for nodes moved between realms unless the source realm also bumps) or add a per-parent version bumped by every `window.ts` primitive that edits a raw `childNodes` array. Four ready scaling cases are in the investigation scratch notes and belong in `selector-position-contracts.test.ts` when this lands.

## Integration order

1. A0.1 lands first. B1 (all lanes) and A0.2 to A0.4 start at the same time.
2. Lane W runs A1.1, A1.2, A2.1, A2.2, A2.3, A2.4, A3.1, A3.2, A3.3, A3.4, A3.5.
3. Lane T runs B1.4, then A1.3 once A1.1 has landed.
4. Lane S runs B1.1 to B1.3, joins A3.5, then B2.1 to B2.4.
5. After A3.5: Lane W runs B3.1, B3.2, B4.1, B4.4, B4.5; Lanes T, F, B and L run their B slices in parallel.
6. Before landing, each slice is re-derived against current `main` (Rule 15.4), not replayed.

## Docs to update

- `docs/project-guide.md`: one dated paragraph per landed slice, naming the invariant and its contract test.
- `docs/turbodom-gap-analysis.md`: replace "Next candidates" once A3 lands; add the jsdom-regression table and its closure.
- `docs/performance-lab.md` and `performance-lab-results.md`: new scenarios, script-mode variants, re-baselined memory figures after A0.4.
- `docs/qualification.md`: the corrected behaviours from B1.
- `README.md`: only if the measured-time table changes.

## Left out on purpose

- Lazy proxies for more interface families: each stays visible to `util.types.isProxy`, a trade accepted so far only for seven CSS interfaces.
- A hidden-class audit of raw nodes: unverified; it needs `--trace-ic` evidence first.

## Open questions

- Decided and done (2026-12-16): the Rust parser track is removed. It was slower on first use by the docs' own figure and carried a transport layer and seven addon-only tests.
- Should synchronous XHR keep its 25-second cap (`synchronous-http-worker.ts` L46)? jsdom 31.0.1 caps it at 120 seconds (`SYNC_WORKER_TIMEOUT_MS`). Against a server that answers after 27 seconds, jsdom returned 200 and RunDOM threw `NetworkError`.
