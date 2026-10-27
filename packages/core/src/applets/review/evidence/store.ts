import { randomUUID } from 'node:crypto';

import {
  EVIDENCE_MAX_BYTES,
  EVIDENCE_PER_SESSION_MAX,
  EVIDENCE_TOTAL_MAX_BYTES,
  isSuiteError,
  SESSIONS_LIST_MAX,
  suiteError,
  type EvidenceExport,
  type ReviewEvidence,
} from '@suite/contracts';

import { sha256 } from '#core/files/hash-cache';
import type { AppStore, ReviewEvidenceRow } from '#core/store/types';
import { accountFor, type ReviewDeps } from '../deps';
import type { Sessions } from '../sessions';
import { exportEvidence } from './export';
import {
  evidenceFolder,
  evidenceName,
  isEvidenceId,
  parseEvidenceName,
  readEvidenceFile,
  removeEvidenceFiles,
  removeRowFiles,
  writeEvidenceFile,
} from './files';
import { jpegOrientation, turnsQuarter } from './orientation';
import { expiredEvidence, pruneRecords } from './retention';
import { evidenceRefusal, sniff } from './sniff';
import { strip } from './strip';

// Review Phase 2 plan §3.4 (REVIEW-11, REVIEW-12): screenshots per step, kept locally and never uploaded (RV6). An
// add decodes the tester's base64 strictly, sniffs and walks the image (sniff.ts), drops its metadata (strip.ts), and
// checks the session's 50 and the 2 GiB in all; the file is written and renamed into place before its row is stored,
// and unlinked when the row can't be. The id is a uuid made here (it names the file), whatever ids the sessions use.
// Adds, the sweep and retention run one at a time, so a sweep never takes a file whose row is on its way. Screenshots
// may show customer data: their bytes are never logged.

export interface Evidence {
  add(params: { sessionId: string; stepId: string; data: string }): Promise<ReviewEvidence>;
  /** Oldest first. NOT_FOUND for an unknown session. */
  list(sessionId: string): ReviewEvidence[];
  /** The metadata and the bytes; NOT_FOUND for an unknown id, and once its file is gone (the row goes too). */
  get(evidenceId: string): Promise<{ evidence: ReviewEvidence; data: string }>;
  remove(evidenceId: string): Promise<void>;
  /** Into a new folder inside the chosen one, whose real path the grant check resolved. */
  export(sessionId: string, folder: { chosen: string; real: string }): Promise<EvidenceExport>;
  /** Retention: deletes closed pull requests' screenshots past review.evidence.retentionDays. Never rejects. */
  prune(): Promise<void>;
  /** At core start: retention, then the `.part` files and files without a row, then rows without a file. Never rejects. */
  sweep(): Promise<void>;
}

/**
 * storageFull when `adding` bytes would pass the 2 GiB that screenshots, captures (Phase 3 plan §3.1.6) and findings
 * (WP 14.14a) share.
 */
export function checkStorage(
  store: Pick<AppStore, 'reviewEvidence' | 'reviewCaptures' | 'reviewFindings'>,
  adding: number,
): void {
  if (
    store.reviewEvidence.totalBytes() +
      store.reviewCaptures.totalBytes() +
      store.reviewFindings.totalBytes() +
      adding >
    EVIDENCE_TOTAL_MAX_BYTES
  )
    throw evidenceRefusal(
      'storageFull',
      'The screenshots of all sessions fill their 2 GB. Delete some first.',
    );
}

const toEvidence = (row: ReviewEvidenceRow): ReviewEvidence => ({
  id: row.id,
  sessionId: row.sessionId,
  stepId: row.stepId,
  mime: row.mime,
  bytes: row.bytes,
  width: row.width,
  height: row.height,
  sha: row.sha,
  createdAt: row.createdAt,
});

/** The decoded bytes of base64 as FileReader and btoa write it (the contract checked the alphabet and padding). */
export function decodeImage(data: string): Uint8Array {
  const bytes = Buffer.from(data, 'base64');
  if (bytes.toString('base64') !== data)
    throw evidenceRefusal('unsupportedImage', 'The image data is not valid base64');
  if (bytes.length > EVIDENCE_MAX_BYTES)
    throw evidenceRefusal('tooLarge', 'A screenshot can be at most 10 MB, so it was not kept');
  return bytes;
}

export function createEvidence(
  deps: ReviewDeps,
  sessions: Pick<Sessions, 'live' | 'changed' | 'view'>,
): Evidence {
  const { store, events, logger, evidenceDir } = deps;
  const notFound = () => suiteError('NOT_FOUND', 'That screenshot was not found');

  let queue: Promise<unknown> = Promise.resolve();
  /** Runs `task` after the ones before it. */
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  const find = (evidenceId: string): ReviewEvidenceRow => {
    const row = isEvidenceId(evidenceId) ? store.reviewEvidence.get(evidenceId) : null;
    if (!row) throw notFound();
    return row;
  };

  const changed = (sessionIds: Iterable<string>): void => {
    for (const sessionId of new Set(sessionIds))
      events.broadcast('review.sessions.changed', { sessionId, reason: 'updated' });
  };

  /** Removes the rows, then their files, and tells the windows their sessions changed. */
  async function drop(rows: readonly ReviewEvidenceRow[]): Promise<void> {
    for (const row of rows) store.reviewEvidence.remove(row.id);
    await removeRowFiles(deps, rows);
    changed(rows.map((row) => row.sessionId));
  }

  /** The stored bytes; a row whose file is gone or changed is dropped. */
  async function read(row: ReviewEvidenceRow): Promise<Uint8Array | null> {
    const bytes = await readEvidenceFile(evidenceDir, row);
    if (bytes === null) await drop([row]);
    return bytes;
  }

  /** Runs a background task, logging what it threw by code only. */
  const quietly = (what: string, task: () => Promise<void>): Promise<void> =>
    serial(task).catch((error: unknown) =>
      logger.warn(what, {
        code: isSuiteError(error) ? error.code : (error as { code?: unknown } | null)?.code,
      }),
    );

  const prune = (): Promise<void> =>
    quietly('Deleting the screenshots past their retention failed', async () => {
      const { captures, findings } = pruneRecords(store, deps.now());
      const rows = expiredEvidence(store, deps.now());
      if (rows.length > 0) await drop(rows);
      if (rows.length + captures + findings > 0)
        logger.debug('Deleted the screenshots of closed pull requests past their retention', {
          deleted: rows.length,
          captures,
          findings,
        });
    });

  async function tidy(): Promise<void> {
    const names = await evidenceFolder(evidenceDir);
    const stored = new Map<string, string>();
    const leftovers: string[] = [];
    for (const name of names ?? []) {
      const parsed = parseEvidenceName(name);
      if (parsed?.part) leftovers.push(name);
      else if (parsed) stored.set(parsed.id, name);
    }
    const orphans = store.reviewEvidence.orphans([...stored.keys()]).map((id) => stored.get(id)!);
    await removeEvidenceFiles(evidenceDir, [...leftovers, ...orphans], logger);
    // Evidence moves with its session, so only sessions that aren't superseded have any.
    const present = new Set(stored.values());
    const lost = store.reviewSessions
      .list({}, SESSIONS_LIST_MAX)
      .flatMap((session) => store.reviewEvidence.list(session.id))
      .filter((row) => {
        const name = evidenceName(row);
        return name === null || !present.has(name);
      });
    for (const row of lost) store.reviewEvidence.remove(row.id);
    changed(lost.map((row) => row.sessionId));
    const removed = leftovers.length + orphans.length;
    if (removed + lost.length > 0)
      logger.debug('Swept the screenshots folder', { files: removed, rows: lost.length });
  }

  return {
    add({ sessionId, stepId, data }) {
      return serial(async () => {
        const session = sessions.live(sessionId);
        if (!session.steps.some((step) => step.id === stepId))
          throw suiteError('NOT_FOUND', `Step ${stepId} not found`);
        if (store.reviewEvidence.list(session.id).length >= EVIDENCE_PER_SESSION_MAX)
          throw evidenceRefusal('tooMany', `A session keeps at most ${EVIDENCE_PER_SESSION_MAX} screenshots`);
        const raw = decodeImage(data);
        const image = sniff(raw);
        const bytes = strip(raw, image);
        // The size it shows: a photo its EXIF turns a quarter is as wide as it is stored tall.
        const turned = turnsQuarter(jpegOrientation(raw, image));
        checkStorage(store, bytes.length);
        const row: ReviewEvidenceRow = {
          id: randomUUID(),
          sessionId: session.id,
          stepId,
          mime: image.mime,
          bytes: bytes.length,
          width: turned ? image.height : image.width,
          height: turned ? image.width : image.height,
          sha: session.testedSha,
          sha256: sha256(bytes),
          createdAt: deps.now().toISOString(),
        };
        await writeEvidenceFile(evidenceDir, row, bytes);
        let current;
        try {
          // Again: the session may have been started over or deleted while the file was written.
          current = sessions.live(sessionId);
          store.reviewEvidence.insert(row);
        } catch (error) {
          await removeRowFiles(deps, [row]);
          throw error;
        }
        sessions.changed(current, {}, 'updated');
        return toEvidence(row);
      });
    },

    list(sessionId) {
      if (!store.reviewSessions.get(sessionId))
        throw suiteError('NOT_FOUND', `Session ${sessionId} not found`);
      return store.reviewEvidence.list(sessionId).slice(0, EVIDENCE_PER_SESSION_MAX).map(toEvidence);
    },

    async get(evidenceId) {
      const row = find(evidenceId);
      const bytes = await read(row);
      if (bytes === null) throw notFound();
      return { evidence: toEvidence(row), data: Buffer.from(bytes).toString('base64') };
    },

    async remove(evidenceId) {
      const row = find(evidenceId);
      store.reviewEvidence.remove(row.id);
      await removeRowFiles(deps, [row]);
      const session = store.reviewSessions.get(row.sessionId);
      if (session) sessions.changed(session, {}, 'updated');
    },

    async export(sessionId, folder) {
      const row = store.reviewSessions.get(sessionId);
      if (!row) throw suiteError('NOT_FOUND', `Session ${sessionId} not found`);
      return exportEvidence({
        session: sessions.view(row),
        evidence: store.reviewEvidence.list(row.id),
        captures: store.reviewCaptures.list(row.id),
        tester: accountFor(deps.accounts, row.repository.host)?.login ?? null,
        read,
        folder,
      });
    },

    prune,

    sweep: async () => {
      await prune();
      await quietly('Sweeping the screenshots folder failed', tidy);
    },
  };
}
