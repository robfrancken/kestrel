// query.resultProgress (spec 02 §5.10): at most 10 per second per result, and the final count always arrives.

const INTERVAL_MS = 100;

export interface Progress {
  /** The result now holds `rowCount` rows; sent unless one went out in the last 100 ms. */
  update(rowCount: number): void;
  /** Sends the latest count if it hasn't been sent, waiting out the interval first when needed. */
  flush(): Promise<void>;
}

export function createProgress(deps: {
  send(rowCount: number): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Progress {
  const now = deps.now ?? (() => performance.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastSentAt: number | null = null;
  let sentCount: number | null = null;
  let latest = 0;

  const send = (): void => {
    lastSentAt = now();
    sentCount = latest;
    deps.send(latest);
  };

  return {
    update(rowCount) {
      latest = rowCount;
      if (lastSentAt === null || now() - lastSentAt >= INTERVAL_MS) send();
    },
    async flush() {
      if (sentCount === latest) return;
      if (lastSentAt !== null) {
        const wait = INTERVAL_MS - (now() - lastSentAt);
        if (wait > 0) await sleep(wait);
      }
      send();
    },
  };
}
