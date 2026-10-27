import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  EVIDENCE_MAX_BYTES,
  EVIDENCE_PER_SESSION_MAX,
  EVIDENCE_TOTAL_MAX_BYTES,
  type ReviewEvidence,
} from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewEvidenceRow } from '#core/store/types';
import { findingRow, harness, sessionEvents, shop, type Harness } from '#core/applets/review/__tests__/fakes';
import { sniff } from '../sniff';
import { strip } from '../strip';
import { base64, concat, exifApp1, fixture } from './images';

// Review Phase 2 plan §3.4 items 1, 2, 6–8 and "Removing": a screenshot is checked, stripped, written to a `.part`
// file and renamed into <dataDir>/review/evidence (mode 0700), and only then gets its row; its id is a uuid and names
// its file, so every id read back is checked for that shape before it names a path. A sweep tidies what an
// interrupted write or a deleted session left behind.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let root: string;
let h: Harness;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-review-evidence-'));
  h = harness(undefined, path.join(root, 'review', 'evidence'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const start = (restart = false) =>
  h.service.sessions.start(
    { repository: shop, number: 128, checklist: { kind: 'file', id: 'smoke' }, restart },
    h.signal,
  );
const files = (): string[] => {
  try {
    return readdirSync(h.evidenceDir).sort();
  } catch {
    return [];
  }
};
const refusal = (reason: string) => ({ code: 'INVALID_INPUT', data: { reason } });
/** A row as another session's screenshot, straight into the store. */
const row = (sessionId: string, patch: Partial<ReviewEvidenceRow> = {}): ReviewEvidenceRow => ({
  id: crypto.randomUUID(),
  sessionId,
  stepId: 'refunds',
  mime: 'image/png',
  bytes: 100,
  width: 1,
  height: 1,
  sha: 'a'.repeat(40),
  sha256: '0'.repeat(64),
  createdAt: '2026-10-21T09:00:00.000Z',
  ...patch,
});

describe('review.evidence.add', () => {
  it('stores the stripped bytes as <uuid>.<ext> and records them on the step', async () => {
    const session = await start();
    const phone = fixture('phone.png');
    const added = await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'refunds',
      data: base64(phone),
    });

    const kept = strip(phone, sniff(phone));
    expect(added.id).toMatch(UUID);
    expect(added).toEqual<ReviewEvidence>({
      id: added.id,
      sessionId: session.id,
      stepId: 'refunds',
      mime: 'image/png',
      bytes: kept.length,
      width: 12,
      height: 8,
      sha: session.testedSha,
      createdAt: h.clock.now.toISOString(),
    });
    expect(files()).toEqual([`${added.id}.png`]);
    const stored = readFileSync(path.join(h.evidenceDir, `${added.id}.png`));
    expect(new Uint8Array(stored)).toEqual(kept);
    expect(h.store.reviewEvidence.get(added.id)?.sha256).toBe(
      createHash('sha256').update(stored).digest('hex'),
    );
    expect(h.service.evidence.list(session.id)).toEqual([added]);
    const step = (await h.service.sessions.get(session.id, h.signal)).steps.find((s) => s.id === 'refunds');
    expect(step?.evidence).toBe(1);
    expect(sessionEvents(h).at(-1)).toEqual({ sessionId: session.id, reason: 'updated' });
  });

  it('stores a photo its EXIF turns at the size it shows', async () => {
    const session = await start();
    const jpeg = fixture('screenshot.jpg');
    const photo = concat(jpeg.subarray(0, 2), exifApp1({ orientation: 6 }), jpeg.subarray(2));
    const added = await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'refunds',
      data: base64(photo),
    });
    expect(added).toMatchObject({ mime: 'image/jpeg', width: 8, height: 12 });
  });

  it.skipIf(process.platform === 'win32')('keeps the folder 0700 and the files 0600', async () => {
    const session = await start();
    mkdirSync(h.evidenceDir, { recursive: true, mode: 0o755 });
    const added = await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'refunds',
      data: base64(fixture('screenshot.jpg')),
    });
    expect(statSync(h.evidenceDir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(h.evidenceDir, `${added.id}.jpg`)).mode & 0o777).toBe(0o600);
  });

  it('takes the extension from the detected type, never from what the tester says it is', async () => {
    const session = await start();
    const webp = await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'refunds',
      data: base64(fixture('meta.webp')),
    });
    expect(webp.mime).toBe('image/webp');
    expect(files()).toEqual([`${webp.id}.webp`]);
    await expect(
      h.service.evidence.add({
        sessionId: session.id,
        stepId: 'refunds',
        data: base64(fixture('drawing-svg.png')),
      }),
    ).rejects.toMatchObject(refusal('unsupportedImage'));
    expect(files()).toEqual([`${webp.id}.webp`]);
  });

  it('refuses base64 the browser would not write, and more than 10 MiB once decoded', async () => {
    const session = await start();
    const add = (data: string) => h.service.evidence.add({ sessionId: session.id, stepId: 'refunds', data });
    await expect(add('AB==')).rejects.toMatchObject(refusal('unsupportedImage'));
    const png = fixture('screenshot.png');
    const big = Buffer.alloc(EVIDENCE_MAX_BYTES + 1);
    big.set(png);
    await expect(add(big.toString('base64'))).rejects.toMatchObject(refusal('tooLarge'));
    expect(files()).toEqual([]);
  });

  it('refuses a session that was started over, an unknown session and an unknown step', async () => {
    const first = await start();
    await start(true);
    const data = base64(fixture('screenshot.png'));
    await expect(
      h.service.evidence.add({ sessionId: first.id, stepId: 'refunds', data }),
    ).rejects.toMatchObject(refusal('superseded'));
    await expect(
      h.service.evidence.add({ sessionId: 'nope', stepId: 'refunds', data }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const current = await start();
    await expect(
      h.service.evidence.add({ sessionId: current.id, stepId: 'nope', data }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(files()).toEqual([]);
  });

  it('keeps at most 50 per session and 2 GiB in all', async () => {
    const session = await start();
    const data = base64(fixture('screenshot.png'));
    for (let i = 0; i < EVIDENCE_PER_SESSION_MAX; i++) h.store.reviewEvidence.insert(row(session.id));
    await expect(
      h.service.evidence.add({ sessionId: session.id, stepId: 'refunds', data }),
    ).rejects.toMatchObject(refusal('tooMany'));

    const other = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    const stepId = other.steps[0]!.id;
    const total = h.store.reviewEvidence.totalBytes();
    h.store.reviewEvidence.insert(row(other.id, { stepId, bytes: EVIDENCE_TOTAL_MAX_BYTES - total - 50 }));
    await expect(h.service.evidence.add({ sessionId: other.id, stepId, data })).rejects.toMatchObject(
      refusal('storageFull'),
    );
    expect(files()).toEqual([]);
  });

  it('counts findings toward the 2 GiB (WP 14.14a)', async () => {
    const session = await start();
    h.store.reviewFindings.insert(findingRow(session, 'refunds', { bytes: EVIDENCE_TOTAL_MAX_BYTES }));
    await expect(
      h.service.evidence.add({
        sessionId: session.id,
        stepId: 'refunds',
        data: base64(fixture('screenshot.png')),
      }),
    ).rejects.toMatchObject(refusal('storageFull'));
  });

  it('removes the file when its row cannot be stored', async () => {
    const session = await start();
    vi.spyOn(h.store.reviewEvidence, 'insert').mockImplementation(() => {
      throw new Error('disk I/O error');
    });
    await expect(
      h.service.evidence.add({
        sessionId: session.id,
        stepId: 'refunds',
        data: base64(fixture('screenshot.png')),
      }),
    ).rejects.toThrow('disk I/O error');
    expect(files()).toEqual([]);
  });
});

describe('review.evidence.get and remove', () => {
  it('returns the stored bytes, and removes the row and its file', async () => {
    const session = await start();
    const jpeg = fixture('photo-gps.jpg');
    const added = await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'refunds',
      data: base64(jpeg),
    });
    const got = await h.service.evidence.get(added.id);
    expect(got.evidence).toEqual(added);
    expect(Buffer.from(got.data, 'base64')).toEqual(Buffer.from(strip(jpeg, sniff(jpeg))));

    await h.service.evidence.remove(added.id);
    expect(h.service.evidence.list(session.id)).toEqual([]);
    expect(files()).toEqual([]);
    await expect(h.service.evidence.get(added.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('never builds a path from an id that is not a uuid', async () => {
    const session = await start();
    writeFileSync(path.join(root, 'outside.png'), fixture('screenshot.png'));
    h.store.reviewEvidence.insert(row(session.id, { id: '../../outside' }));
    for (const id of [
      '../../outside',
      'id-1',
      `${crypto.randomUUID()}/../x`,
      crypto.randomUUID().toUpperCase(),
    ]) {
      await expect(h.service.evidence.get(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(h.service.evidence.remove(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(readdirSync(root)).toContain('outside.png');
  });

  it('drops a row whose file is gone or no longer holds the bytes it stored', async () => {
    const session = await start();
    const data = base64(fixture('screenshot.png'));
    const gone = await h.service.evidence.add({ sessionId: session.id, stepId: 'refunds', data });
    const changed = await h.service.evidence.add({ sessionId: session.id, stepId: 'refunds', data });
    rmSync(path.join(h.evidenceDir, `${gone.id}.png`));
    writeFileSync(path.join(h.evidenceDir, `${changed.id}.png`), fixture('phone.png'));
    for (const id of [gone.id, changed.id])
      await expect(h.service.evidence.get(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(h.service.evidence.list(session.id)).toEqual([]);
  });
});

describe('following the session', () => {
  it('moves the screenshots to the session Start over makes, each with the commit it was taken on', async () => {
    const first = await start();
    const added = await h.service.evidence.add({
      sessionId: first.id,
      stepId: 'refunds',
      data: base64(fixture('screenshot.png')),
    });
    h.github.pullRequests[0]!.headSha = 'b'.repeat(40);
    const next = await start(true);
    expect(h.service.evidence.list(first.id)).toEqual([]);
    expect(h.service.evidence.list(next.id)).toEqual([
      { ...added, sessionId: next.id, sha: first.testedSha },
    ]);
    expect(next.steps.find((step) => step.id === 'refunds')?.evidence).toBe(1);
    expect((await h.service.evidence.get(added.id)).evidence.sha).toBe(first.testedSha);
  });

  it("deletes a removed session's files", async () => {
    const session = await start();
    await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'refunds',
      data: base64(fixture('lossy.webp')),
    });
    h.service.sessions.remove(session.id);
    await vi.waitFor(() => expect(files()).toEqual([]));
  });
});

describe('the sweep', () => {
  it('deletes .part files and files without a row, drops rows without a file, and leaves other names alone', async () => {
    const session = await start();
    const data = base64(fixture('screenshot.png'));
    const kept = await h.service.evidence.add({ sessionId: session.id, stepId: 'refunds', data });
    const lost = await h.service.evidence.add({ sessionId: session.id, stepId: 'refunds', data });
    rmSync(path.join(h.evidenceDir, `${lost.id}.png`));
    const orphan = `${crypto.randomUUID()}.jpg`;
    const part = `${crypto.randomUUID()}.png.part`;
    for (const name of [orphan, part, 'notes.txt']) writeFileSync(path.join(h.evidenceDir, name), 'x');
    h.store.reviewEvidence.insert(row(session.id, { id: '../escape' }));

    await h.service.evidence.sweep();
    expect(files()).toEqual([`${kept.id}.png`, 'notes.txt'].sort());
    expect(h.service.evidence.list(session.id).map((e) => e.id)).toEqual([kept.id]);
  });

  it('drops every row when the folder is gone, and does nothing when there is nothing', async () => {
    await h.service.evidence.sweep();
    const session = await start();
    await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'refunds',
      data: base64(fixture('lossy.webp')),
    });
    rmSync(h.evidenceDir, { recursive: true });
    await h.service.evidence.sweep();
    expect(h.service.evidence.list(session.id)).toEqual([]);
  });

  it('waits for an add in progress, so it never takes a file whose row is on its way', async () => {
    const session = await start();
    const data = base64(fixture('screenshot.png'));
    const adding = h.service.evidence.add({ sessionId: session.id, stepId: 'refunds', data });
    const sweeping = h.service.evidence.sweep();
    const added = await adding;
    await sweeping;
    expect(files()).toEqual([`${added.id}.png`]);
  });
});
