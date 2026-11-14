import { notImplemented } from '#core/services';
import type { LogPipeline, MonitorRemote } from './seams';

// Monitor applet design §7: the remote reads (WP 16.3) and the log pipeline (WP 16.4) are built beside this service.
// Each registers its implementation here when it lands; until then a check fails closed with UNSUPPORTED naming the
// work package, and the Server shows that error.

const pending = (what: string, wp: string) => (): never => {
  throw notImplemented(what, wp);
};
const unread = (): Promise<never> => Promise.reject(notImplemented('Monitor reads', '16.3'));

const PENDING_REMOTE: MonitorRemote = { access: unread, cycle: unread, updates: unread, discover: unread };

const PENDING_PIPELINE: LogPipeline = {
  parse: pending('Log parsing', '16.4'),
  redact: pending('Log redaction', '16.4'),
  fingerprint: pending('Log fingerprints', '16.4'),
};

let remote: MonitorRemote = PENDING_REMOTE;
let pipeline: LogPipeline = PENDING_PIPELINE;

/** WP 16.3 registers the remote reads. Returns the function that puts the previous back (for tests). */
export function setMonitorRemote(next: MonitorRemote): () => void {
  const previous = remote;
  remote = next;
  return () => {
    remote = previous;
  };
}

/** WP 16.4 registers the log pipeline. Returns the function that puts the previous back (for tests). */
export function setLogPipeline(next: LogPipeline): () => void {
  const previous = pipeline;
  pipeline = next;
  return () => {
    pipeline = previous;
  };
}

export const monitorRemote = (): MonitorRemote => remote;
export const logPipeline = (): LogPipeline => pipeline;
