// Scaling gate: compares an operation's best time at two fixture sizes to catch accidentally quadratic work.
import { expect, it } from "vitest";

/** Small fixture size; the large one is four times bigger. */
export const SMALL_SIZE = 512;
/** Large fixture size. */
export const LARGE_SIZE = 2_048;
/** Largest accepted time ratio for the 4x size step: linear work lands near 4, quadratic near 16. */
export const LINEAR_LIMIT = 8;

const TIMED_RUNS = 5;
const RETRIES = 3;
const MIN_SMALL_MS = 1;
const MAX_REPEATS = 1 << 20;

export interface ScalingVerdict {
  /** Best large-fixture time divided by best small-fixture time. */
  readonly ratio: number;
  readonly linear: boolean;
}

// Holds every result so the engine cannot drop the measured work as dead code.
let _sink: unknown;

const time = <F>(fixture: F, run: (fixture: F) => unknown, repeats: number): number => {
  const start = performance.now();
  for (let index = 0; index < repeats; index++) _sink = run(fixture);
  return performance.now() - start;
};

/** Doubles the repeat count until one small-fixture run is clearly above timer resolution. */
const calibrate = <F>(fixture: F, run: (fixture: F) => unknown): number => {
  let repeats = 1;
  while (repeats < MAX_REPEATS && time(fixture, run, repeats) < MIN_SMALL_MS) repeats *= 2;
  return repeats;
};

const measureOnce = <F>(small: F, large: F, run: (fixture: F) => unknown): number => {
  const repeats = calibrate(small, run);
  time(large, run, repeats);
  let bestSmall = Infinity;
  let bestLarge = Infinity;
  // Sizes alternate so a burst of machine load affects both sides alike.
  for (let trial = 0; trial < TIMED_RUNS; trial++) {
    bestSmall = Math.min(bestSmall, time(small, run, repeats));
    bestLarge = Math.min(bestLarge, time(large, run, repeats));
  }
  return bestLarge / bestSmall;
};

/**
 * Times `run` against fixtures of {@link SMALL_SIZE} and {@link LARGE_SIZE} and judges whether its cost
 * grows linearly. Only `run` is timed; fixture construction and `release` are not. A failing
 * verdict is re-measured up to three times before it is reported, so noisy samples cannot fail the gate.
 */
export function measureScaling<F>(
  build: (size: number) => F,
  run: (fixture: F) => unknown,
  release: (fixture: F) => void = () => {},
): ScalingVerdict {
  const small = build(SMALL_SIZE);
  try {
    const large = build(LARGE_SIZE);
    try {
      // Quadratic work lands near 16 every time; load from parallel test files only sometimes pushes linear work past the limit.
      let ratio = measureOnce(small, large, run);
      for (let retry = 0; retry < RETRIES && ratio >= LINEAR_LIMIT; retry++)
        ratio = measureOnce(small, large, run);
      return { ratio, linear: ratio < LINEAR_LIMIT };
    } finally {
      release(large);
    }
  } finally {
    release(small);
    _sink = undefined;
  }
}

/** Declares a test asserting that `run` scales linearly with the fixture `build` returns for a size. */
export function expectLinear<F>(
  name: string,
  build: (size: number) => F,
  run: (fixture: F) => unknown,
  release: (fixture: F) => void = () => {},
): void {
  it(`scales linearly: ${name}`, () => {
    const verdict = measureScaling(build, run, release);
    expect(
      verdict.ratio,
      `time ratio for a ${LARGE_SIZE / SMALL_SIZE}x larger fixture`,
    ).toBeLessThan(LINEAR_LIMIT);
  }, 30_000);
}
