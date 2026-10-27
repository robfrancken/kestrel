import {
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_PIXELS,
  EVIDENCE_MAX_SIDE,
  EVIDENCE_PER_SESSION_MAX,
  repoSlug,
  suiteError,
  type EvidenceExport,
  type EvidenceMime,
  type EvidenceReason,
  type ReviewEvidence,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { shortSha } from './github';
import { liveSession, mockReview, session } from './sessions';

// Screenshots in the mock (review Phase 2 plan §3.4): kept in memory with their base64 bytes. Like the core, the type
// comes from the bytes (PNG, JPEG or WebP) and the size from the header, so the UI can show each refusal; the mock
// doesn't strip metadata (the core does, WP 14.10). Export writes into the mock's pretend file system, where every
// absolute path counts as chosen, as chart.export's does.

const ext: Record<EvidenceMime, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

const refused = (reason: EvidenceReason | 'superseded', message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

function bytesOf(data: string): Uint8Array {
  return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
}

const u16be = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const u16le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32be = (b: Uint8Array, at: number) => u16be(b, at) * 65_536 + u16be(b, at + 2);
const ascii = (b: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...b.subarray(at, at + length));

/** The image's type and size from its header, or null when it is none of the three the core keeps. */
function sniff(b: Uint8Array): { mime: EvidenceMime; width: number; height: number } | null {
  if (
    b.length >= 24 &&
    u32be(b, 0) === 0x89504e47 &&
    u32be(b, 4) === 0x0d0a1a0a &&
    ascii(b, 12, 4) === 'IHDR'
  )
    return { mime: 'image/png', width: u32be(b, 16), height: u32be(b, 20) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // The first start-of-frame segment has the size.
    for (let at = 2; at + 9 < b.length;) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { mime: 'image/jpeg', width: u16be(b, at + 7), height: u16be(b, at + 5) };
      at += 2 + u16be(b, at + 2);
    }
    return null;
  }
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const chunk = ascii(b, 12, 4);
    if (chunk === 'VP8X') return { mime: 'image/webp', width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
    if (chunk === 'VP8L')
      return {
        mime: 'image/webp',
        width: (u16le(b, 21) & 0x3fff) + 1,
        height: (((b[22]! >> 6) | (b[23]! << 2) | (b[24]! << 10)) & 0x3fff) + 1,
      };
    if (chunk === 'VP8 ')
      return { mime: 'image/webp', width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  return null;
}

/** review.evidence.add. */
/** A 1 × 1 PNG, as a pasted screenshot or the review window's capture would arrive. */
export const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * The image's type, size and bytes, refused as the core refuses it: too large, not PNG, JPEG or WebP, or too many
 * pixels. Review Phase 3 plan §3.2.2: the overlay's mock-up is checked the same way, and never kept.
 */
export function checkImage(data: string): {
  mime: EvidenceMime;
  width: number;
  height: number;
  bytes: number;
} {
  const bytes = bytesOf(data);
  if (bytes.length > EVIDENCE_MAX_BYTES) throw refused('tooLarge', 'A screenshot can be at most 10 MB');
  const found = sniff(bytes);
  if (found === null || found.width < 1 || found.height < 1)
    throw refused('unsupportedImage', 'Only PNG, JPEG and WebP images can be kept');
  if (
    found.width > EVIDENCE_MAX_SIDE ||
    found.height > EVIDENCE_MAX_SIDE ||
    found.width * found.height > EVIDENCE_MAX_PIXELS
  )
    throw refused('tooManyPixels', 'The image is too large to show');
  return { ...found, bytes: bytes.length };
}

export function addEvidence(
  mock: MockState,
  params: { sessionId: string; stepId: string; data: string },
): ReviewEvidence {
  const s = liveSession(mock, params.sessionId);
  if (!s.steps.some((step) => step.id === params.stepId))
    throw suiteError('NOT_FOUND', `Step ${params.stepId} not found`);
  const store = mockReview(mock).evidence;
  if (
    [...store.values()].filter((kept) => kept.evidence.sessionId === s.id).length >= EVIDENCE_PER_SESSION_MAX
  )
    throw refused('tooMany', `A session keeps at most ${EVIDENCE_PER_SESSION_MAX} screenshots`);
  const { bytes, ...found } = checkImage(params.data);
  const evidence: ReviewEvidence = {
    id: mock.id(),
    sessionId: s.id,
    stepId: params.stepId,
    ...found,
    bytes,
    sha: s.testedSha,
    createdAt: mock.iso(),
  };
  store.set(evidence.id, { evidence, data: params.data });
  mock.events.broadcast('review.sessions.changed', { sessionId: s.id, reason: 'updated' });
  return structuredClone(evidence);
}

export function listEvidence(mock: MockState, sessionId: string): ReviewEvidence[] {
  session(mock, sessionId);
  return [...mockReview(mock).evidence.values()]
    .filter((kept) => kept.evidence.sessionId === sessionId)
    .map((kept) => structuredClone(kept.evidence));
}

export function getEvidence(mock: MockState, evidenceId: string): { evidence: ReviewEvidence; data: string } {
  const kept = mockReview(mock).evidence.get(evidenceId);
  if (!kept) throw suiteError('NOT_FOUND', `Screenshot ${evidenceId} not found`);
  return structuredClone(kept);
}

export function removeEvidence(mock: MockState, evidenceId: string): void {
  const { evidence } = getEvidence(mock, evidenceId);
  mockReview(mock).evidence.delete(evidenceId);
  mock.events.broadcast('review.sessions.changed', { sessionId: evidence.sessionId, reason: 'updated' });
}

/** review.evidence.export: `<path>/<owner>-<name>-<number>-<sha7>[-n]/` with the images and report.md. */
export function exportEvidence(mock: MockState, params: { sessionId: string; path: string }): EvidenceExport {
  const s = session(mock, params.sessionId);
  // A GitLab namespace's groups are joined with '-', so the folder stays one level deep (review Phase 3 plan §6.2).
  const owner = s.repository.owner.replace(/\//g, '-');
  const base = `${params.path.replace(/[\\/]+$/, '')}/${owner}-${s.repository.name}-${s.number}-${shortSha(s.testedSha)}`;
  const taken = (folder: string) => [...mock.files.keys()].some((file) => file.startsWith(`${folder}/`));
  let folder = base;
  for (let n = 2; taken(folder); n++) {
    if (n > 20) throw suiteError('INVALID_INPUT', 'Too many exports of this session in that folder');
    folder = `${base}-${n}`;
  }
  const images = listEvidence(mock, s.id);
  images.forEach((evidence, index) => {
    const name = `${String(index + 1).padStart(2, '0')}-${evidence.stepId}.${ext[evidence.mime]}`;
    mock.files.set(`${folder}/${name}`, getEvidence(mock, evidence.id).data);
  });
  const rows = s.steps.map((step) => `| ${step.title} | ${step.result ?? 'Not tested'} | ${step.evidence} |`);
  const report = [
    `# ${repoSlug(s.repository)}#${s.number} at ${shortSha(s.testedSha)}`,
    '',
    '| Step | Result | Screenshots |',
    '| --- | --- | --- |',
    ...rows,
  ].join('\n');
  mock.files.set(`${folder}/report.md`, report);
  return { folder, files: images.length + 1 };
}
