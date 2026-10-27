import {
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MIMES,
  EVIDENCE_REASONS,
  toSuiteError,
  type EvidenceMime,
  type EvidenceReason,
  type ReviewSession,
} from '@suite/contracts';

// Screenshots in the renderer (review Phase 2 plan §3.4, "UI"). The renderer only checks the browser's type and the
// size for quick feedback: the core decides from the bytes. Images are shown from the bytes the core sends back, as a
// Blob of the type it detected, never from a file path.

/** The `accept` of Add screenshot…'s file input. */
export const EVIDENCE_ACCEPT = EVIDENCE_MIMES.join(',');

/** Why the renderer won't send `file`, from its type and size; null to let the core decide. */
export function quickRefusal(file: Blob): EvidenceReason | null {
  if (!(EVIDENCE_MIMES as readonly string[]).includes(file.type)) return 'unsupportedImage';
  return file.size > EVIDENCE_MAX_BYTES ? 'tooLarge' : null;
}

/** The core's refusal reason, when `error` is one (INVALID_INPUT with `data.reason`). */
export function refusalOf(error: unknown): EvidenceReason | null {
  const e = toSuiteError(error);
  if (e.code !== 'INVALID_INPUT') return null;
  const reason = (e.data as { reason?: unknown } | undefined)?.reason;
  return (EVIDENCE_REASONS as readonly unknown[]).includes(reason) ? (reason as EvidenceReason) : null;
}

/** The files a paste or a drop carries; none for text. */
export const filesOf = (transfer: Pick<DataTransfer, 'files'> | null | undefined): File[] => [
  ...(transfer?.files ?? []),
];

const CHUNK = 0x8000;

/** Base64 of the bytes, as review.evidence.add takes them. */
export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += CHUNK)
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  return btoa(binary);
}

/** The core's base64 as a Blob of the type the core detected. */
export const blobOf = (data: string, mime: EvidenceMime): Blob =>
  new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type: mime });

/**
 * The image as a PNG, for Copy image: Chromium's clipboard writes PNG only (review design §3.14). Chromium decodes it
 * (the core capped its size) and a canvas encodes it again.
 */
export async function toPng(image: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas to draw the image on');
    context.drawImage(bitmap, 0, 0);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    bitmap.close();
  }
}

type T = (key: string, params?: Record<string, unknown>) => string;

/** "70 B", "412 KB", "1.4 MB". */
export function sizeText(bytes: number, t: T, locale: string): string {
  const number = (value: number, digits: number): string =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  if (bytes < 1024) return t('review.evidence.size.bytes', { n: number(bytes, 0) });
  if (bytes < 1024 * 1024) return t('review.evidence.size.kilobytes', { n: number(bytes / 1024, 0) });
  return t('review.evidence.size.megabytes', { n: number(bytes / (1024 * 1024), 1) });
}

/**
 * What changes when a step's screenshots do, here or in another window (an add, a delete, a capture): the session and
 * each step's count. Null without a session.
 */
export const evidenceKey = (session: Pick<ReviewSession, 'id' | 'steps'> | null): string | null =>
  session ? `${session.id}:${session.steps.map((step) => step.evidence).join(',')}` : null;
