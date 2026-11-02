import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';

import type { EgressPurpose } from '@suite/contracts';
import type { EgressGate, FetchOptions } from '@suite/egress';

import { InstallError } from './errors';

// A verified download (sites Phase 3 plan §3.1.3 steps 2–4; shared with WP 5.2's driver installs since its PR 2).
// Each of the source's hosts gets a one-off egress rule for this download, under the caller's purpose, expiring on its
// own and revoked at the end, so the ledger lists every host. A redirect to a host no live rule allows is refused by
// the gate before it connects; with `fetchOptions: { ownRulesOnly: true }` (drivers, change 3 of the 5.2 approval)
// only this download's own rules admit a hop, so another owner's rule for a host never does. The body streams into a
// user-only file through a SHA-256 and a byte count; past the pinned size it stops, and a short or different body is
// deleted. Nothing here unpacks or runs anything.

/** What to download: its URL, the hosts it may be served from, and what the bytes must be. */
export interface DownloadSource {
  url: string;
  /** The hosts its own one-off rules admit, on 443 unless a port is given (a test's loopback server). */
  hosts: readonly (string | { host: string; port: number })[];
  size: number;
  sha256: string;
  /** Names the download in errors: `php 8.4.23`, `csv-files 0.1.0`. */
  label: string;
}

export interface DownloadDeps {
  gate: EgressGate;
  signal: AbortSignal;
  onProgress(received: number, total: number): void;
  /** No byte for this long gives up (default 60 s). */
  idleMs?: number;
  now?: () => Date;
}

const RULE_LIFETIME_MS = 2 * 60 * 60 * 1000;
const IDLE_MS = 60_000;

export async function downloadVerified(
  entry: DownloadSource,
  file: string,
  deps: DownloadDeps & {
    /** Whose download it is, for its rules and the ledger. */
    purpose: EgressPurpose;
    /** Passed to every gate.fetch; none keeps the gate's defaults. */
    fetchOptions?: FetchOptions;
  },
): Promise<void> {
  const { purpose } = deps;
  const expiresAt = new Date((deps.now?.() ?? new Date()).getTime() + RULE_LIFETIME_MS).toISOString();
  const rules: { revoke(): void }[] = [];
  const idle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), deps.idleMs ?? IDLE_MS);
  };
  const signal = AbortSignal.any([deps.signal, idle.signal]);
  try {
    // Inside the try, so a rule that can't be made still revokes those before it.
    for (const host of entry.hosts)
      rules.push(
        deps.gate.allow({
          ...(typeof host === 'string' ? { host, port: 443 } : host),
          protocol: 'https',
          purpose,
          expiresAt,
        }),
      );
    touch();
    let response: Response;
    try {
      // The bytes as stored: the size and SHA-256 are of those, never of a re-encoding.
      response = await deps.gate.fetch(
        entry.url,
        { signal, headers: { 'accept-encoding': 'identity' } },
        purpose,
        ...(deps.fetchOptions === undefined ? [] : [deps.fetchOptions]),
      );
    } catch {
      throw new InstallError('network', `${entry.label} couldn’t be downloaded`);
    }
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel();
      throw new InstallError(
        'network',
        `The download answered ${response.status}`,
        `HTTP ${response.status}`,
      );
    }
    const hash = createHash('sha256');
    let received = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > entry.size)
          return done(new InstallError('sizeMismatch', 'The download is larger than the manifest says'));
        hash.update(chunk);
        touch();
        deps.onProgress(received, entry.size);
        done(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
        meter,
        createWriteStream(file, { flags: 'wx', mode: 0o600 }),
        { signal },
      );
    } catch (error) {
      if (error instanceof InstallError) throw error;
      throw new InstallError('network', `${entry.label} stopped downloading`);
    }
    if (received !== entry.size)
      throw new InstallError('sizeMismatch', 'The download is smaller than the manifest says');
    if (hash.digest('hex') !== entry.sha256)
      throw new InstallError('checksumMismatch', 'The download doesn’t match its pinned SHA-256');
  } catch (error) {
    await rm(file, { force: true });
    deps.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    for (const rule of rules) rule.revoke();
  }
}
