import {
  DEPLOY_LOG_EVENT_LINES_MAX,
  DEPLOY_LOG_FOLLOW_BYTES_PER_SECOND,
  DEPLOY_LOG_FOLLOW_MAX_SECONDS,
  DEPLOY_LOG_LINE_MAX_BYTES,
  type DeployLogLine,
} from '@suite/contracts';
import type { SshProcess } from '@suite/ssh';

import type { EventBus, OriginPort } from '#core/services';
import { cleanLine, LOG_CUT_BYTES } from '#core/servers/logs/lines';

// Followed logs (deploy Phase 4 plan §3.2, review focus 3): each follow's new lines go, cleaned, to the window that
// asked (deploy.logs.lines), batched, at most DEPLOY_LOG_FOLLOW_BYTES_PER_SECOND a second and DEPLOY_LOG_EVENT_LINES_MAX
// waiting; lines past either are dropped and counted. A follow ends after DEPLOY_LOG_FOLLOW_MAX_SECONDS (`timeout`), or
// `gone` when the Server's side exits first, with one last event; unfollow, its window going and the core closing end
// it without one. Ending stdin stops the Server's tail (logs.sh), then the process is killed and its session closed.
// Nothing is kept.

const FLUSH_MS = 100;
/** How long a process that exited may take to hand over the rest of its output. */
const DRAIN_MS = 1000;
/** A Server's own `timeout` ending a follow a little before the core's counts as the time running out. */
const TIMEOUT_SLACK_MS = 5000;

export interface LogFollowsDeps {
  events: Pick<EventBus, 'toOrigin'>;
  now?: () => number;
}

export interface LogFollows {
  /** Follows `process`'s output for `origin`; `close` closes its session once the follow ends. */
  start(origin: OriginPort, followId: string, process: SshProcess, close: () => Promise<void>): void;
  /** Ends `origin`'s follow; another window's, an unknown or an ended one is left as it is. */
  stop(followId: string, origin: OriginPort): void;
  /** `origin`'s follows that haven't ended. */
  count(origin: OriginPort): number;
  releaseOrigin(origin: OriginPort): void;
  closeAll(): void;
}

interface Follow {
  origin: OriginPort;
  process: SshProcess;
  close: () => Promise<void>;
  started: number;
  pending: DeployLogLine[];
  dropped: number;
  /** The second the budget counts in, and the bytes sent in it. */
  second: number;
  sent: number;
  /** The line so far, kept up to LOG_CUT_BYTES. */
  partial: Buffer[];
  partialBytes: number;
  flush: ReturnType<typeof setTimeout> | null;
  timeout: ReturnType<typeof setTimeout>;
}

/** Resolves once `stream` has ended (all its data read), or after DRAIN_MS. */
function drained(stream: NodeJS.ReadableStream & { readableEnded?: boolean }): Promise<void> {
  if (stream.readableEnded === true) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, DRAIN_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    stream.once('end', done);
    stream.once('close', done);
  });
}

export function createLogFollows({ events, now = Date.now }: LogFollowsDeps): LogFollows {
  const follows = new Map<string, Follow>();

  function send(followId: string, follow: Follow, ended: 'timeout' | 'gone' | null): void {
    if (follow.flush) clearTimeout(follow.flush);
    follow.flush = null;
    if (ended === null && follow.pending.length === 0 && follow.dropped === 0) return;
    events.toOrigin(follow.origin, 'deploy.logs.lines', {
      followId,
      lines: follow.pending.splice(0),
      dropped: follow.dropped,
      ended,
    });
    follow.dropped = 0;
  }

  /** Ends the follow on the Server and here: no event goes after this. */
  function finish(followId: string, follow: Follow): void {
    if (follows.get(followId) !== follow) return;
    follows.delete(followId);
    if (follow.flush) clearTimeout(follow.flush);
    clearTimeout(follow.timeout);
    follow.process.stdin.on('error', () => undefined);
    follow.process.stdin.end();
    follow.process.kill();
    void follow.close().catch(() => undefined);
  }

  function end(followId: string, follow: Follow, reason: 'timeout' | 'gone'): void {
    if (follows.get(followId) !== follow) return;
    send(followId, follow, reason);
    finish(followId, follow);
  }

  function line(followId: string, follow: Follow, raw: Buffer): void {
    const second = Math.floor(now() / 1000);
    if (second !== follow.second) {
      follow.second = second;
      follow.sent = 0;
    }
    // Over budget before the line is even cleaned: a flood costs the core only its counting.
    const bytes = Math.min(raw.length, DEPLOY_LOG_LINE_MAX_BYTES) + 1;
    if (
      follow.pending.length >= DEPLOY_LOG_EVENT_LINES_MAX ||
      follow.sent + bytes > DEPLOY_LOG_FOLLOW_BYTES_PER_SECOND
    )
      follow.dropped += 1;
    else {
      const cleaned = cleanLine(raw.toString('utf8'));
      follow.sent += Buffer.byteLength(cleaned.text) + 1;
      follow.pending.push(cleaned);
    }
    follow.flush ??= setTimeout(() => send(followId, follow, null), FLUSH_MS);
  }

  /** The output's lines, each kept up to LOG_CUT_BYTES however long the Server lets it run. */
  function take(followId: string, follow: Follow, chunk: Buffer): void {
    let from = 0;
    for (;;) {
      const at = chunk.indexOf(0x0a, from);
      const part = chunk.subarray(from, at === -1 ? chunk.length : at);
      const room = LOG_CUT_BYTES - follow.partialBytes;
      if (room > 0 && part.length > 0) {
        const kept = part.subarray(0, room);
        follow.partial.push(kept);
        follow.partialBytes += kept.length;
      }
      if (at === -1) return;
      line(followId, follow, Buffer.concat(follow.partial));
      follow.partial = [];
      follow.partialBytes = 0;
      from = at + 1;
    }
  }

  return {
    start(origin, followId, process, close) {
      const follow: Follow = {
        origin,
        process,
        close,
        started: now(),
        pending: [],
        dropped: 0,
        second: 0,
        sent: 0,
        partial: [],
        partialBytes: 0,
        flush: null,
        timeout: setTimeout(() => end(followId, follow, 'timeout'), DEPLOY_LOG_FOLLOW_MAX_SECONDS * 1000),
      };
      follows.set(followId, follow);
      process.stdout.on('data', (chunk: Buffer) => {
        if (follows.get(followId) === follow) take(followId, follow, chunk);
      });
      process.stderr.resume();
      void process.exited
        .then(() => drained(process.stdout))
        .then(() =>
          end(
            followId,
            follow,
            now() - follow.started >= DEPLOY_LOG_FOLLOW_MAX_SECONDS * 1000 - TIMEOUT_SLACK_MS
              ? 'timeout'
              : 'gone',
          ),
        );
    },

    stop(followId, origin) {
      const follow = follows.get(followId);
      if (follow?.origin.id === origin.id) finish(followId, follow);
    },

    count: (origin) => [...follows.values()].filter((follow) => follow.origin.id === origin.id).length,

    releaseOrigin(origin) {
      for (const [followId, follow] of [...follows])
        if (follow.origin.id === origin.id) finish(followId, follow);
    },

    closeAll() {
      for (const [followId, follow] of [...follows]) finish(followId, follow);
    },
  };
}
