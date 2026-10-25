import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';

import type { EgressPurpose } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { InstallError } from './errors';
import type { ManifestEntry } from './manifest';

// Downloading a manifest entry (sites Phase 3 plan §3.1.3 steps 2–4). Each of the entry's hosts gets a one-off egress
// rule for this install, expiring on its own and revoked at the end, so the ledger lists every host and nothing else is
// reachable: a redirect to another host is refused by the gate before it connects. The body streams into a user-only
// file through a SHA-256 and a byte count; past the manifest's size it stops, and a short or different body is
// deleted. Nothing here unpacks or runs anything.

export interface DownloadDeps {
  gate: EgressGate;
  installId: string;
  signal: AbortSignal;
  onProgress(received: number, total: number): void;
  /** No byte for this long gives up (default 60 s). */
  idleMs?: number;
  now?: () => Date;
}

const RULE_LIFETIME_MS = 2 * 60 * 60 * 1000;
const IDLE_MS = 60_000;

export async function downloadVerified(
  entry: ManifestEntry,
  file: string,
  deps: DownloadDeps,
): Promise<void> {
  const purpose: EgressPurpose = {
    applet: 'sites',
    reason: 'download',
    source: { kind: 'download', jobId: deps.installId },
  };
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
      rules.push(deps.gate.allow({ host, port: 443, protocol: 'https', purpose, expiresAt }));
    touch();
    let response: Response;
    try {
      // The bytes as stored: the size and SHA-256 are of those, never of a re-encoding.
      response = await deps.gate.fetch(
        entry.url,
        { signal, headers: { 'accept-encoding': 'identity' } },
        purpose,
      );
    } catch {
      throw new InstallError('network', `${entry.kind} ${entry.version} couldn’t be downloaded`);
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
      throw new InstallError('network', `${entry.kind} ${entry.version} stopped downloading`);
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
