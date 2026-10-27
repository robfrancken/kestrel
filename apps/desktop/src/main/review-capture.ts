import type { Debugger, NativeImage } from 'electron';

import {
  CAPTURE_LIMITS,
  CAPTURE_REQUEST_ID_PATTERN,
  EVIDENCE_MAX_BYTES,
  type CaptureConsoleEntry,
  type CaptureRequest,
  type ConsoleLevel,
} from '@suite/contracts';

// What the review window captures (review Phase 3 plan §3.1.6, review focus 1): the site's console and network, from
// the DevTools Protocol in main, never a script in the page. Two ring buffers of CAPTURE_LIMITS.mainEntries, each field
// cut to the contract's caps as it arrives, so a page that logs in a loop can't grow main's memory, and one odd value
// never fails the whole capture; what falls out is counted. No body, cookie or post data is asked for, and of the
// headers only the response's `content-type` (as its MIME type) and the router's `X-Request-Id` are read. An object
// argument is written as JSON, so the core's redactor sees `"password": "…"` (security review of #365).

type Debuggee = Pick<Debugger, 'attach' | 'isAttached' | 'sendCommand' | 'on'>;

export interface CapturedEntries {
  console: CaptureConsoleEntry[];
  network: CaptureRequest[];
  dropped: { console: number; network: number };
}

export interface SiteCapture {
  /** Attaches the debugger and enables the three domains; again after a detach. */
  attach(): Promise<void>;
  /** What was captured since the last take; the buffers are cleared. */
  take(): CapturedEntries;
  /** The page's scroll position, read in an isolated world main created; null when it can't be read. */
  readScroll(): Promise<{ x: number; y: number } | null>;
}

/** The last `max` items pushed, and how many fell out. */
class Ring<T> {
  private items: T[] = [];
  private start = 0;
  dropped = 0;
  constructor(private readonly max: number) {}
  push(item: T): void {
    if (this.items.length < this.max) {
      this.items.push(item);
      return;
    }
    this.items[this.start] = item;
    this.start = (this.start + 1) % this.max;
    this.dropped++;
  }
  drain(): T[] {
    const all = [...this.items.slice(this.start), ...this.items.slice(0, this.start)];
    this.items = [];
    this.start = 0;
    this.dropped = 0;
    return all;
  }
}

/** The DevTools Protocol's RemoteObject and ObjectPreview, as far as they're read. */
interface Remote {
  type?: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  preview?: Preview;
}
interface Preview {
  subtype?: string;
  overflow?: boolean;
  properties?: { name?: string; type?: string; subtype?: string; value?: string; valuePreview?: Preview }[];
}
interface CallFrames {
  callFrames?: { url?: string; lineNumber?: number }[];
}

/**
 * A string of its own: V8's `slice` (and `split`, and a short `toLowerCase`) keep the string they came from alive, so
 * a 2,000-character cut of a 4 MB console line would pin all 4 MB (security review of #371). Every stored string goes
 * through this, whatever its length.
 */
const own = (text: string): string => Buffer.from(text, 'utf16le').toString('utf16le');
const cut = (text: unknown, max: number): string => own((typeof text === 'string' ? text : '').slice(0, max));
const cutOrNull = (text: unknown, max: number): string | null =>
  typeof text === 'string' && text !== '' ? cut(text, max) : null;
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

const METHOD = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,32}$/;
const TYPE = /^[A-Za-z]{1,32}$/;
/** The errors main's filter and the proxy's refusals give a request: the window's egress rules refused it. */
const BLOCKED_ERRORS = new Set(['net::ERR_BLOCKED_BY_CLIENT', 'net::ERR_TUNNEL_CONNECTION_FAILED']);
const ISOLATED_WORLD = 'review-window-overlay';

/** A preview as JSON-like text, `…` where it overflows; nested previews to a few levels. */
function previewText(preview: Preview, depth = 0): string {
  const array = preview.subtype === 'array';
  const values = (preview.properties ?? []).map((property) => {
    let value: string;
    if (property.type === 'string') value = JSON.stringify(property.value ?? '');
    else if (property.type === 'number' || property.type === 'boolean' || property.type === 'bigint')
      value = property.value ?? '';
    else if (property.type === 'undefined') value = 'undefined';
    else if (property.subtype === 'null') value = 'null';
    else if (property.valuePreview && depth < 3) value = previewText(property.valuePreview, depth + 1);
    else
      value = JSON.stringify(
        property.type === 'object' ? (property.value ?? 'Object') : (property.type ?? ''),
      );
    return array ? value : `${JSON.stringify(property.name ?? '')}: ${value}`;
  });
  if (preview.overflow) values.push('…');
  return array ? `[${values.join(', ')}]` : `{${values.join(', ')}}`;
}

/** One console argument as text: a string as is, an object or array as JSON, anything else as DevTools writes it. */
function argumentText(arg: Remote): string {
  if (arg.type === 'string') return typeof arg.value === 'string' ? arg.value : '';
  if (arg.unserializableValue !== undefined) return arg.unserializableValue;
  if (arg.type === 'undefined') return 'undefined';
  if (arg.subtype === 'null') return 'null';
  if (arg.type === 'object' && arg.preview && (arg.subtype === undefined || arg.subtype === 'array'))
    return previewText(arg.preview);
  if (arg.type === 'number' || arg.type === 'boolean') return String(arg.value);
  return arg.description ?? arg.type ?? '';
}

function sourceOf(url: unknown, line: unknown): CaptureConsoleEntry['source'] {
  if (typeof url !== 'string' || url === '') return null;
  return { url: cut(url, CAPTURE_LIMITS.url), line: Math.max(0, (typeof line === 'number' ? line : -1) + 1) };
}

function topFrame(trace: CallFrames | undefined): CaptureConsoleEntry['source'] {
  const frame = trace?.callFrames?.[0];
  return frame ? sourceOf(frame.url, frame.lineNumber) : null;
}

const CONSOLE_LEVELS: Record<string, ConsoleLevel> = {
  error: 'error',
  assert: 'error',
  warning: 'warn',
  info: 'info',
  debug: 'debug',
  verbose: 'debug',
};

/** The router's request id from the response's headers, matched case-insensitively and by its pattern; null else. */
function routerRequestId(headers: unknown): string | null {
  if (typeof headers !== 'object' || headers === null) return null;
  for (const [name, value] of Object.entries(headers))
    if (
      name.toLowerCase() === 'x-request-id' &&
      typeof value === 'string' &&
      CAPTURE_REQUEST_ID_PATTERN.test(value)
    )
      return own(value);
  return null;
}

export function createSiteCapture(debuggee: Debuggee, options: { now?: () => number } = {}): SiteCapture {
  const now = options.now ?? Date.now;
  const consoleRing = new Ring<CaptureConsoleEntry>(CAPTURE_LIMITS.mainEntries);
  const networkRing = new Ring<CaptureRequest>(CAPTURE_LIMITS.mainEntries);
  /** Requests still in flight, by the protocol's id: what later events fill in, oldest first. */
  const pending = new Map<string, { entry: CaptureRequest; started: number }>();
  let enabled = false;
  let world: { frameId: string; contextId: number } | null = null;

  const at = (timestamp: unknown): string => {
    const date = new Date(typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : now());
    return Number.isNaN(date.getTime()) ? new Date(now()).toISOString() : date.toISOString();
  };

  function log(
    level: ConsoleLevel,
    text: string,
    source: CaptureConsoleEntry['source'],
    timestamp: unknown,
  ): void {
    consoleRing.push({ level, text: cut(text, CAPTURE_LIMITS.text), source, at: at(timestamp) });
  }

  function started(id: string, params: Record<string, unknown>): void {
    const request = (params['request'] ?? {}) as { url?: unknown; method?: unknown };
    const method =
      typeof request.method === 'string' && METHOD.test(request.method) ? request.method : 'OTHER';
    const type = typeof params['type'] === 'string' && TYPE.test(params['type']) ? params['type'] : 'Other';
    const entry: CaptureRequest = {
      method: own(method),
      url: cut(request.url, CAPTURE_LIMITS.url),
      type: own(type.toLowerCase()),
      status: null,
      mime: null,
      bytes: null,
      ms: null,
      failed: null,
      blocked: false,
      requestId: null,
    };
    networkRing.push(entry);
    pending.delete(id);
    pending.set(id, { entry, started: typeof params['timestamp'] === 'number' ? params['timestamp'] : 0 });
    if (pending.size > CAPTURE_LIMITS.mainEntries) pending.delete(pending.keys().next().value ?? '');
  }

  function responded(entry: CaptureRequest, response: Record<string, unknown>): void {
    const status = response['status'];
    entry.status =
      typeof status === 'number' && Number.isInteger(status) && status >= 0 && status <= 999 ? status : null;
    entry.mime = cutOrNull(response['mimeType'], 255);
    entry.requestId = routerRequestId(response['headers']);
  }

  function ended(id: string, params: Record<string, unknown>): void {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    const finished = params['timestamp'];
    if (typeof finished === 'number')
      request.entry.ms = Math.max(0, Math.round((finished - request.started) * 1000));
    if ('errorText' in params) {
      const error = cut(params['errorText'], CAPTURE_LIMITS.failed);
      request.entry.failed = error;
      request.entry.blocked = BLOCKED_ERRORS.has(error);
    } else request.entry.bytes = count(params['encodedDataLength']);
  }

  function onEvent(method: string, params: Record<string, unknown>): void {
    const id = typeof params['requestId'] === 'string' ? params['requestId'] : '';
    switch (method) {
      case 'Runtime.consoleAPICalled': {
        const args = Array.isArray(params['args']) ? (params['args'] as Remote[]) : [];
        const level = CONSOLE_LEVELS[String(params['type'])] ?? 'log';
        // Each argument is cut first, so a 50 MB string is never joined whole.
        const text = args.map((arg) => cut(argumentText(arg), CAPTURE_LIMITS.text)).join(' ');
        log(level, text, topFrame(params['stackTrace'] as CallFrames | undefined), params['timestamp']);
        return;
      }
      case 'Runtime.exceptionThrown': {
        const details = (params['exceptionDetails'] ?? {}) as Record<string, unknown>;
        const exception = details['exception'] as Remote | undefined;
        const message = cut(
          cut(exception?.description ?? details['text'], CAPTURE_LIMITS.text).split('\n')[0],
          CAPTURE_LIMITS.text,
        );
        const source =
          topFrame(details['stackTrace'] as CallFrames | undefined) ??
          sourceOf(details['url'], details['lineNumber']);
        log('error', message, source, params['timestamp']);
        return;
      }
      case 'Log.entryAdded': {
        const entry = (params['entry'] ?? {}) as Record<string, unknown>;
        const level = CONSOLE_LEVELS[String(entry['level'])] ?? 'log';
        log(
          level,
          cut(entry['text'], CAPTURE_LIMITS.text),
          sourceOf(entry['url'], entry['lineNumber']),
          entry['timestamp'],
        );
        return;
      }
      case 'Network.requestWillBeSent': {
        const redirect = params['redirectResponse'] as Record<string, unknown> | undefined;
        const previous = pending.get(id);
        if (redirect && previous) {
          responded(previous.entry, redirect);
          ended(id, { timestamp: params['timestamp'] });
        }
        started(id, params);
        return;
      }
      case 'Network.responseReceived': {
        const request = pending.get(id);
        if (request) responded(request.entry, (params['response'] ?? {}) as Record<string, unknown>);
        return;
      }
      case 'Network.loadingFinished':
      case 'Network.loadingFailed':
        ended(id, params);
        return;
      default:
        return;
    }
  }

  debuggee.on('message', (_event, method, params) =>
    onEvent(method, (params ?? {}) as Record<string, unknown>),
  );
  debuggee.on('detach', () => {
    enabled = false;
    world = null;
  });

  async function isolatedWorld(): Promise<number> {
    const tree = (await debuggee.sendCommand('Page.getFrameTree')) as {
      frameTree?: { frame?: { id?: string } };
    };
    const frameId = tree.frameTree?.frame?.id;
    if (typeof frameId !== 'string') throw new Error('No main frame');
    if (world?.frameId === frameId) return world.contextId;
    const created = (await debuggee.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: ISOLATED_WORLD,
      grantUniveralAccess: false,
    })) as { executionContextId?: number };
    if (typeof created.executionContextId !== 'number') throw new Error('No isolated world');
    world = { frameId, contextId: created.executionContextId };
    return world.contextId;
  }

  return {
    async attach() {
      if (enabled && debuggee.isAttached()) return;
      if (!debuggee.isAttached()) debuggee.attach('1.3');
      await debuggee.sendCommand('Runtime.enable');
      await debuggee.sendCommand('Log.enable');
      // No post data, and no response bodies buffered for anyone to ask for.
      await debuggee.sendCommand('Network.enable', {
        maxPostDataSize: 0,
        maxTotalBufferSize: 0,
        maxResourceBufferSize: 0,
      });
      enabled = true;
    },
    take() {
      const dropped = { console: consoleRing.dropped, network: networkRing.dropped };
      pending.clear();
      return { console: consoleRing.drain(), network: networkRing.drain(), dropped };
    },
    async readScroll() {
      // A navigation destroys the world: the second try creates it again.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const contextId = await isolatedWorld();
          const answer = (await debuggee.sendCommand('Runtime.evaluate', {
            expression: '[scrollX, scrollY]',
            contextId,
            returnByValue: true,
            silent: true,
          })) as { result?: { value?: unknown } };
          const value = answer.result?.value;
          if (!Array.isArray(value)) return null;
          const [x, y] = value as unknown[];
          return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
            ? { x, y }
            : null;
        } catch {
          world = null;
        }
      }
      return null;
    },
  };
}

/** A NativeImage's PNG as base64, scaled down until it fits EvidenceDataSchema's cap. */
export function fitPng(image: Pick<NativeImage, 'toPNG' | 'resize' | 'getSize'>): string {
  let current = image;
  let png = current.toPNG();
  for (let attempt = 0; attempt < 8 && png.length > EVIDENCE_MAX_BYTES; attempt++) {
    const { width } = current.getSize();
    const scale = Math.sqrt(EVIDENCE_MAX_BYTES / png.length) * 0.9;
    current = current.resize({ width: Math.max(1, Math.floor(width * scale)) });
    png = current.toPNG();
  }
  return png.toString('base64');
}
