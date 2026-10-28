import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { posix, win32 } from 'node:path';

import {
  isSuiteError,
  MCP_BRIDGE_CLIENT_LINE_MAX,
  MCP_BRIDGE_METHODS,
  MCP_BRIDGE_SERVER_LINE_MAX,
  type McpTool,
} from '@suite/contracts';
import {
  createBridgeClient,
  streamTransport,
  type BridgeClient,
  type ByteStreamLike,
  type RpcTransport,
} from '@suite/rpc';
import { z } from 'zod';

import type { FileFacts, LocalFiles } from './files';

// suite-mcp's side of the bridge (plan §3.1): it reads <data-dir>/mcp/bridge.json, checks the endpoint's folder,
// connects, and proves the token both ways without sending it. It holds no data: every call goes to the core.

const MAX_FILE_BYTES = 4096;
const HANDSHAKE_MS = 5000;

/** Why the bridge can't be used now; the tools turn each into fixed text. */
export type BridgeUnavailableReason =
  /** No bridge.json: the bridge is off, or the app isn't running. */
  | 'off'
  /** bridge.json is there, but nothing answers on its endpoint. */
  | 'notRunning'
  /** bridge.json or the endpoint's folder could be read or replaced by others, or isn't what the core writes. */
  | 'badFiles'
  /** The server's proof was wrong: it doesn't hold the token, so it was sent nothing more. */
  | 'impostor'
  /** The server closed the connection during the handshake: a refused proof, or too many clients. */
  | 'rejected'
  | 'timeout'
  /** The app speaks another contract major: it was updated after the agent started. */
  | 'outdated';

export class BridgeUnavailable extends Error {
  constructor(readonly reason: BridgeUnavailableReason) {
    super(`The agent bridge is unavailable (${reason})`);
    this.name = 'BridgeUnavailable';
  }
}

/** Who is asking, and the folders to scope by in order: the first inside a Project wins (plan §3.1.5). */
export interface BridgeScope {
  client: { name: string; version: string | null };
  roots: readonly string[];
}

export interface BridgeOptions {
  dataDir: string;
  /** Mode and owner checks run only on macOS and Linux: Windows reports 0o666 and uid 0 for every file. */
  platform: NodeJS.Platform;
  /** This process's uid; null where there is none (Windows). */
  uid: number | null;
  files: LocalFiles;
  /** Opens the endpoint: a Unix socket path or a named pipe. */
  connect: (endpoint: string) => Promise<ByteStreamLike>;
  handshakeMs?: number;
}

export interface Bridge {
  /** Sets the scope; a live connection with another scope closes, and the next call proves with this one. */
  setScope(scope: BridgeScope): void;
  /** Runs `call` on a live connection, connecting first. Throws BridgeUnavailable when the bridge can't be reached. */
  use<T>(call: (client: BridgeClient) => Promise<T>): Promise<T>;
  /** The tools the bridge offers now, connecting first; null when it can't be reached. */
  tools(): Promise<readonly McpTool[] | null>;
  /** Called when the tools on offer may have changed: `bridge.changed`, or the connection closed. */
  onToolsChanged(listener: () => void): () => void;
  close(): void;
}

/**
 * The handshake's proof (plan §3.1.2): HMAC-SHA256 keyed with the token's 32 bytes, over the ASCII label, then the
 * client's nonce, then the server's (each 32 bytes), as base64url. The labels stop one side's proof passing as the
 * other's.
 */
export function bridgeProof(
  token: string,
  label: 'server' | 'client',
  clientNonce: string,
  serverNonce: string,
): string {
  return createHmac('sha256', Buffer.from(token, 'base64url'))
    .update(label)
    .update(Buffer.from(clientNonce, 'base64url'))
    .update(Buffer.from(serverNonce, 'base64url'))
    .digest('base64url');
}

function sameProof(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** `<data-dir>/mcp/bridge.json` as the core writes it (plan §3.1.1). */
const BridgeFileSchema = z.strictObject({
  v: z.literal(1),
  endpoint: z.string().min(1).max(4096),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  pid: z.number().int().positive(),
});
type BridgeFile = z.infer<typeof BridgeFileSchema>;

const PIPE = /^\\\\\.\\pipe\\[A-Za-z0-9._-]{1,200}$/;

const HelloResultSchema = MCP_BRIDGE_METHODS['bridge.hello'].result;
/** A root `prove` accepts: the contract's LocalAbsolutePathSchema, absolute and local, never a network share. */
export const LocalPathSchema = MCP_BRIDGE_METHODS['bridge.prove'].params.shape.root.unwrap();

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

interface Live {
  client: BridgeClient;
  transport: RpcTransport;
  project: { id: string; name: string } | null;
  tools: McpTool[];
}

export function createBridge(options: BridgeOptions): Bridge {
  const windows = options.platform === 'win32';
  const paths = windows ? win32 : posix;
  const handshakeMs = options.handshakeMs ?? HANDSHAKE_MS;
  const listeners = new Set<() => void>();
  let scope: BridgeScope | null = null;
  let live: Live | null = null;
  let connecting: Promise<Live> | null = null;
  let closed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /** Ours and private: checked only on macOS and Linux, since Windows reports 0o666 and uid 0. */
  const ours = (facts: FileFacts, mode: (bits: number) => boolean): boolean =>
    windows || (options.uid !== null && facts.uid === options.uid && mode(facts.mode));

  async function readBridgeFile(): Promise<BridgeFile> {
    let read: Awaited<ReturnType<LocalFiles['read']>>;
    try {
      read = await options.files.read(paths.join(options.dataDir, 'mcp', 'bridge.json'), MAX_FILE_BYTES);
    } catch (error) {
      throw new BridgeUnavailable(codeOf(error) === 'ENOENT' ? 'off' : 'badFiles');
    }
    if (read.bytes === null || !ours(read.facts, (mode) => (mode & 0o077) === 0))
      throw new BridgeUnavailable('badFiles');
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read.bytes));
    } catch {
      throw new BridgeUnavailable('badFiles');
    }
    const file = BridgeFileSchema.safeParse(parsed);
    if (!file.success) throw new BridgeUnavailable('badFiles');
    return file.data;
  }

  /** A pipe on Windows; elsewhere a socket path whose folder is ours, a directory and 0700, checked before connecting. */
  async function checkEndpoint(endpoint: string): Promise<void> {
    if (windows) {
      if (!PIPE.test(endpoint)) throw new BridgeUnavailable('badFiles');
      return;
    }
    if (!posix.isAbsolute(endpoint) || endpoint.includes('\0')) throw new BridgeUnavailable('badFiles');
    let facts: FileFacts;
    try {
      facts = await options.files.facts(posix.dirname(endpoint));
    } catch (error) {
      throw new BridgeUnavailable(codeOf(error) === 'ENOENT' ? 'notRunning' : 'badFiles');
    }
    if (facts.kind !== 'directory' || !ours(facts, (mode) => (mode & 0o777) === 0o700)) {
      throw new BridgeUnavailable('badFiles');
    }
  }

  /** Opens the endpoint within `ms`; a stream that arrives after the limit is closed. */
  async function connectWithin(endpoint: string, ms: number): Promise<ByteStreamLike> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new BridgeUnavailable('timeout')), ms);
    });
    const opening = options.connect(endpoint);
    try {
      return await Promise.race([opening, late]);
    } catch (error) {
      if (error instanceof BridgeUnavailable) {
        opening.then(
          (stream) => stream.destroy(),
          () => undefined,
        );
        throw error;
      }
      throw new BridgeUnavailable('notRunning');
    } finally {
      clearTimeout(timer);
    }
  }

  async function handshake(file: BridgeFile, current: BridgeScope, root: string | null): Promise<Live> {
    // One time limit for the whole handshake, the connect included.
    const deadline = Date.now() + handshakeMs;
    const stream = await connectWithin(file.endpoint, handshakeMs);
    const transport = streamTransport(stream, {
      maxInboundBytes: MCP_BRIDGE_SERVER_LINE_MAX,
      maxOutboundBytes: MCP_BRIDGE_CLIENT_LINE_MAX,
    });
    // Every result is checked against the contract's strict schemas: a field nobody allow-listed, or a cell past the
    // caps, fails the call instead of reaching the agent (review of #425). The failure names zod paths, never values.
    const client = createBridgeClient(transport, { validateResults: true });
    let timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        client.close();
      },
      Math.max(0, deadline - Date.now()),
    );
    try {
      await client.ready;
      const clientNonce = randomBytes(32).toString('base64url');
      const hello = HelloResultSchema.safeParse(await client.bridge.hello({ nonce: clientNonce }));
      // A server that can't prove it holds the token learns nothing more: no name, no folder.
      if (
        !hello.success ||
        !sameProof(hello.data.proof, bridgeProof(file.token, 'server', clientNonce, hello.data.nonce))
      ) {
        throw new BridgeUnavailable('impostor');
      }
      const proved = await client.bridge.prove({
        proof: bridgeProof(file.token, 'client', clientNonce, hello.data.nonce),
        client: current.client,
        root,
      });
      return { client, transport, project: proved.project, tools: [...proved.tools] };
    } catch (error) {
      client.close();
      if (error instanceof BridgeUnavailable) throw error;
      if (timedOut) throw new BridgeUnavailable('timeout');
      if (isSuiteError(error) && error.code === 'CONTRACT_MISMATCH') throw new BridgeUnavailable('outdated');
      throw new BridgeUnavailable('rejected');
    } finally {
      clearTimeout(timer);
    }
  }

  function adopt(next: Live): Live {
    live = next;
    next.client.on('bridge.changed', ({ tools }) => {
      if (live !== next) return;
      next.tools = [...tools];
      notify();
    });
    next.transport.onClose?.(() => {
      if (live !== next) return;
      live = null;
      notify();
    });
    return next;
  }

  async function open(): Promise<Live> {
    for (;;) {
      const current = scope;
      if (!current) throw new BridgeUnavailable('notRunning');
      // Read every time: the token and, on Windows, the pipe name change at every start and rotation.
      const file = await readBridgeFile();
      await checkEndpoint(file.endpoint);
      const valid = current.roots.filter((root) => LocalPathSchema.safeParse(root).success);
      const roots = valid.length > 0 ? valid : [null];
      let attempt: Live | null = null;
      for (const [i, root] of roots.entries()) {
        attempt = await handshake(file, current, root);
        if (attempt.project || i === roots.length - 1) break;
        attempt.client.close();
      }
      if (!attempt) throw new BridgeUnavailable('notRunning');
      if (!closed && current === scope) return adopt(attempt);
      attempt.client.close();
      if (closed) throw new BridgeUnavailable('notRunning');
    }
  }

  function ensure(): Promise<Live> {
    if (closed) return Promise.reject(new BridgeUnavailable('notRunning'));
    if (live) return Promise.resolve(live);
    connecting ??= open().finally(() => {
      connecting = null;
    });
    return connecting;
  }

  function drop(): Live | null {
    const old = live;
    live = null;
    old?.client.close();
    return old;
  }

  return {
    setScope(next) {
      if (scope && JSON.stringify(scope) === JSON.stringify(next)) return;
      scope = next;
      if (drop()) notify();
    },
    async use(call) {
      return call((await ensure()).client);
    },
    async tools() {
      try {
        return (await ensure()).tools;
      } catch (error) {
        if (error instanceof BridgeUnavailable) return null;
        // Anything else could carry a path or a peer's text, and tools/list would hand it to the agent.
        throw new Error('The agent bridge failed unexpectedly.', { cause: error });
      }
    },
    onToolsChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed = true;
      listeners.clear();
      drop();
    },
  };
}
