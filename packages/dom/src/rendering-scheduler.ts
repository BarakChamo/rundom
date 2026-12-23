// Runs the rendering steps one page and its frames share: resize events, then media query changes, then animation
// frame callbacks, each in document tree order.

/** One Window's part in the shared rendering steps. */
export type RenderingParticipant = {
  /** Frame positions from the top-level Window down, which order the steps. */
  readonly path: () => readonly number[];
  readonly reportResize: () => void;
  readonly reportMediaChanges: () => void;
  readonly runFrame: () => void;
};

const frameIntervalMs = 1000 / 60;

function compareTreeOrder(left: readonly number[], right: readonly number[]): number {
  const shared = Math.min(left.length, right.length);
  for (let depth = 0; depth < shared; depth++) {
    const difference = (left[depth] ?? 0) - (right[depth] ?? 0);
    if (difference) return difference;
  }
  return left.length - right.length;
}

/**
 * Creates the scheduler of one top-level Window; its frames join the same instance.
 *
 * @param schedule - Starts the top-level Window's timer, which closing that Window cancels.
 */
export function createRenderingScheduler(schedule: (run: () => void, delayMs: number) => void) {
  const participants = new Set<RenderingParticipant>();
  const pendingFrames = new Set<RenderingParticipant>();
  let updatesStyle = false;
  let scheduled = false;

  function run(): void {
    scheduled = false;
    if (!updatesStyle && !pendingFrames.size) return;
    // Handlers may close or open Windows, so each pass works on the page as it began.
    const page = Array.from(participants, (participant) => ({
      participant,
      path: participant.path(),
    }))
      .sort((left, right) => compareTreeOrder(left.path, right.path))
      .map(({ participant }) => participant);
    const present = (participant: RenderingParticipant) => participants.has(participant);
    if (updatesStyle) {
      updatesStyle = false;
      for (const participant of page) if (present(participant)) participant.reportResize();
      for (const participant of page) if (present(participant)) participant.reportMediaChanges();
    }
    for (const participant of page)
      if (pendingFrames.delete(participant) && present(participant)) participant.runFrame();
  }

  function request(): void {
    if (scheduled) return;
    scheduled = true;
    schedule(run, frameIntervalMs);
  }

  return {
    join(participant: RenderingParticipant): void {
      participants.add(participant);
    },
    leave(participant: RenderingParticipant): void {
      participants.delete(participant);
      pendingFrames.delete(participant);
    },
    /** Asks for one animation frame callback pass; the participant must have joined. */
    requestFrame(participant: RenderingParticipant): void {
      pendingFrames.add(participant);
      request();
    },
    /** Asks for resize and media query reporting after a style change. */
    requestStyleUpdate(): void {
      updatesStyle = true;
      request();
    },
  };
}
export type RenderingScheduler = ReturnType<typeof createRenderingScheduler>;
