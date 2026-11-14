import {
  DEPLOY_PLAN_COMMITS_MAX,
  DeployBindingSchema,
  DeployCommitSchema,
  DeployReleaseIdSchema,
  DeployStepIdSchema,
  type DeployCommit,
} from '@suite/contracts';

import type { StageEvent, StageMigrations, StageOutcome, StageStepState } from './types';

// The stage log as events (deploy applet design §3.4). A line "\x1e<marker>\x1f<JSON>" is an event when the marker is
// this stage's and the JSON is one of the shapes below; any other line (a wrong marker, bad JSON, an unknown type) is
// output of the step that is running. The marker stops accidental forgery only, as in the code applet: a step can
// print anything. The parser counts the bytes of the complete lines it has read, so a dropped connection resumes at
// offset() without repeating or losing a line; step events are idempotent, so a resume from byte 0 is safe too.

const RS = 0x1e;
const US = 0x1f;
const LF = 0x0a;
/** An output line longer than this is passed on in pieces rather than held. */
const MAX_LINE_BYTES = 64 * 1024;
/**
 * An event line (one that starts with the marker) may be this long, so a large `migrations` event arrives whole.
 * pretend.php gets the same number (DEPLOY_EVENT_MAX_BYTES) and reports a preview that would be longer as an error.
 */
export const DEPLOY_EVENT_LINE_MAX_BYTES = 4 * 1024 * 1024;

const STEP_STATES: readonly StageStepState[] = ['running', 'ok', 'failed', 'skipped', 'cancelled'];
const RESULTS: readonly StageOutcome['result'][] = ['ok', 'failed', 'cancelled', 'timeout', 'locked'];
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isStringOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
const isStepId = (value: unknown): value is string => DeployStepIdSchema.safeParse(value).success;
const isReleaseId = (value: unknown): value is string => DeployReleaseIdSchema.safeParse(value).success;
const isCommit = (value: unknown): value is DeployCommit => DeployCommitSchema.safeParse(value).success;

/** The server cuts subjects and authors already; this keeps a multi-byte cut within the contract's limits too. */
const clampCommit = (value: unknown): unknown =>
  isObject(value) && typeof value['subject'] === 'string' && typeof value['author'] === 'string'
    ? { ...value, subject: value['subject'].slice(0, 1000), author: value['author'].slice(0, 256) }
    : value;

/** A `stage` event's outcome, or the `<stage>.status` file's: null when it isn't one. */
export function parseStageOutcome(value: unknown): StageOutcome | null {
  if (!isObject(value)) return null;
  const { result, failedStep, exitCode, revertedTo, live } = value;
  if (!RESULTS.includes(result as StageOutcome['result'])) return null;
  if (failedStep !== null && !isStepId(failedStep)) return null;
  if (exitCode !== null && !isInteger(exitCode)) return null;
  if (revertedTo !== null && !isReleaseId(revertedTo)) return null;
  if (typeof live !== 'boolean') return null;
  return { result: result as StageOutcome['result'], failedStep, exitCode, revertedTo, live };
}

function parseMigrations(value: Json): StageMigrations | null {
  const { driver, pending, tableMissing, error } = value;
  if (!isStringOrNull(driver) || !isStringOrNull(error) || typeof tableMissing !== 'boolean') return null;
  if (!Array.isArray(pending)) return null;
  const migrations: StageMigrations['pending'] = [];
  for (const migration of pending) {
    if (!isObject(migration) || typeof migration['name'] !== 'string') return null;
    const statements = migration['statements'];
    if (!Array.isArray(statements)) return null;
    const parsed = [];
    for (const statement of statements) {
      if (!isObject(statement) || typeof statement['sql'] !== 'string') return null;
      const bindings = statement['bindings'];
      if (!Array.isArray(bindings) || !bindings.every((b) => DeployBindingSchema.safeParse(b).success))
        return null;
      parsed.push({
        sql: statement['sql'],
        bindings: bindings as StageMigrations['pending'][number]['statements'][number]['bindings'],
      });
    }
    migrations.push({ name: migration['name'], statements: parsed });
  }
  return { driver, pending: migrations, tableMissing, error };
}

function toEvent(value: unknown): Exclude<StageEvent, OutputEvent> | null {
  if (!isObject(value)) return null;
  switch (value['type']) {
    case 'step': {
      const { id, state, at, exitCode } = value;
      if (!isStepId(id) || !STEP_STATES.includes(state as StageStepState) || typeof at !== 'string')
        return null;
      if (exitCode !== null && !isInteger(exitCode)) return null;
      return { type: 'step', id, state: state as StageStepState, at, exitCode };
    }
    case 'release': {
      const { releaseId, sha, previousReleaseId } = value;
      if (!isReleaseId(releaseId) || typeof sha !== 'string' || !SHA.test(sha)) return null;
      if (previousReleaseId !== null && !isReleaseId(previousReleaseId)) return null;
      return { type: 'release', releaseId, sha, previousReleaseId };
    }
    case 'commits': {
      const { more } = value;
      const commit = clampCommit(value['commit']);
      const commits = Array.isArray(value['commits']) ? value['commits'].map(clampCommit) : null;
      if (!isCommit(commit) || commits === null || commits.length > DEPLOY_PLAN_COMMITS_MAX) return null;
      if (!commits.every(isCommit) || !isInteger(more) || more < 0) return null;
      return { type: 'commits', commit, commits, more };
    }
    case 'upload': {
      const { bytes } = value;
      return isInteger(bytes) && bytes > 0 ? { type: 'upload', bytes } : null;
    }
    case 'migrations': {
      const migrations = parseMigrations(value);
      return migrations === null ? null : { type: 'migrations', ...migrations };
    }
    case 'stage': {
      const outcome = parseStageOutcome(value['outcome']);
      return outcome === null ? null : { type: 'stage', outcome };
    }
    default:
      return null;
  }
}

function parseEvent<E>(json: string, toEvent: (value: unknown) => E | null): E | null {
  try {
    return toEvent(JSON.parse(json));
  } catch {
    return null;
  }
}

/** A line that isn't an event: output of the step that is running. */
export type OutputEvent = { type: 'output'; stepId: string | null; text: string };

const isStepEvent = (event: { type: string }): event is { type: 'step'; id: string; state: string } =>
  event.type === 'step';

/**
 * Turns a detached script's log bytes into events: the framing every detached script shares (a deploy stage, a server
 * job), with `toEvent` deciding which JSON shapes are its events. A `step` event (`id`, `state`) says which step the
 * next output lines belong to. One parser per followed stream; `fromOffset` is where the stream started.
 */
export class MarkedStreamParser<E extends { type: string }> {
  private readonly prefix: Buffer;
  private readonly decoder = new TextDecoder('utf-8');
  private pending: Buffer = Buffer.alloc(0);
  private consumed: number;
  private step: string | null = null;

  constructor(
    marker: string,
    fromOffset: number,
    private readonly toEvent: (value: unknown) => E | null,
  ) {
    this.prefix = Buffer.concat([Buffer.from([RS]), Buffer.from(marker, 'ascii'), Buffer.from([US])]);
    this.consumed = fromOffset;
  }

  /** Log bytes read as complete lines: where to resume. */
  offset(): number {
    return this.consumed;
  }

  /** The step the next output line belongs to. */
  currentStep(): string | null {
    return this.step;
  }

  push(chunk: Uint8Array): (E | OutputEvent)[] {
    this.pending = this.pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.pending, chunk]);
    const events: (E | OutputEvent)[] = [];
    let start = 0;
    for (;;) {
      const end = this.pending.indexOf(LF, start);
      if (end === -1) break;
      this.line(this.pending.subarray(start, end), end + 1 - start, events);
      start = end + 1;
    }
    this.pending = this.pending.subarray(start);
    if (this.pending.length > this.lineLimit()) {
      this.line(this.pending, this.pending.length, events, false);
      this.pending = Buffer.alloc(0);
    }
    return merged(events);
  }

  /** The stream ended: a last line without a newline is output. */
  end(): (E | OutputEvent)[] {
    if (this.pending.length === 0) return [];
    const events: (E | OutputEvent)[] = [];
    this.line(this.pending, this.pending.length, events, false);
    this.pending = Buffer.alloc(0);
    return events;
  }

  /** How long the unfinished line may grow: an event line's cap once it starts with the marker, else output's. */
  private lineLimit(): number {
    const head = this.pending.subarray(0, this.prefix.length);
    return this.prefix.subarray(0, head.length).equals(head) ? DEPLOY_EVENT_LINE_MAX_BYTES : MAX_LINE_BYTES;
  }

  private line(bytes: Buffer, size: number, events: (E | OutputEvent)[], newline = true): void {
    this.consumed += size;
    // An event line past the cap is output, whole or in pieces, however it arrived.
    if (
      bytes.length <= DEPLOY_EVENT_LINE_MAX_BYTES &&
      bytes.subarray(0, this.prefix.length).equals(this.prefix)
    ) {
      const event = parseEvent(bytes.subarray(this.prefix.length).toString('utf8'), this.toEvent);
      if (event !== null) {
        if (isStepEvent(event)) this.step = event.state === 'running' ? event.id : null;
        events.push(event);
        return;
      }
    }
    const text = this.decoder.decode(bytes) + (newline ? '\n' : '');
    events.push({ type: 'output', stepId: this.step, text });
  }
}

/** Turns a stage's log bytes into events. One parser per followed stream; `fromOffset` is where the stream started. */
export class StageStreamParser extends MarkedStreamParser<Exclude<StageEvent, OutputEvent>> {
  constructor(marker: string, fromOffset = 0) {
    super(marker, fromOffset, toEvent);
  }
}

/** Neighbouring output of the same step becomes one event. */
function merged<E extends { type: string }>(events: (E | OutputEvent)[]): (E | OutputEvent)[] {
  const out: (E | OutputEvent)[] = [];
  const isOutput = (event: E | OutputEvent | undefined): event is OutputEvent => event?.type === 'output';
  for (const event of events) {
    const last = out.at(-1);
    if (isOutput(event) && isOutput(last) && last.stepId === event.stepId) last.text += event.text;
    else out.push(isOutput(event) ? { ...event } : event);
  }
  return out;
}
