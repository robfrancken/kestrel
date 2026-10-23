import { z } from 'zod';

import { LocalAbsolutePathSchema } from '#contracts/paths';
import { ReviewIdSchema } from './checklists';
import { GitShaSchema } from './repos';

// Review design §3.14 and the Phase 2 plan §3.4: screenshots per step, kept locally and never uploaded (RV6). The
// renderer sends the bytes as base64; the core decides the type from the bytes (never a name or the browser's MIME
// type), walks the whole file, drops its metadata (EXIF, XMP, text chunks) and stores it under the app's data folder.
// Export writes only into a folder the user just chose in main's folder dialog.

export const EVIDENCE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type EvidenceMime = (typeof EVIDENCE_MIMES)[number];

/** One image, decoded. */
export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_PER_SESSION_MAX = 50;
/** Every session's images together; past it, an add is refused (`storageFull`). */
export const EVIDENCE_TOTAL_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Width and height each, and their product: the renderer never decodes a bomb. */
export const EVIDENCE_MAX_SIDE = 16_384;
export const EVIDENCE_MAX_PIXELS = 40_000_000;

/**
 * `data.reason` of INVALID_INPUT from review.evidence.add: not a PNG, JPEG or WebP the core could walk (SVG, GIF,
 * HEIC, a cut-off file …), over EVIDENCE_MAX_BYTES, over the pixel caps, the session's 50th already there, or the 2 GiB
 * total reached.
 */
export const EVIDENCE_REASONS = [
  'unsupportedImage',
  'tooLarge',
  'tooManyPixels',
  'tooMany',
  'storageFull',
] as const;
export type EvidenceReason = (typeof EVIDENCE_REASONS)[number];

/** A stored image. `sha` is the commit the session tested when it was added: it keeps it when Update moves it. */
export interface ReviewEvidence {
  id: string;
  sessionId: string;
  stepId: string;
  mime: EvidenceMime;
  bytes: number;
  width: number;
  height: number;
  sha: string;
  createdAt: string;
}

/** What review.evidence.export wrote: the folder it made inside the chosen one, and how many files. */
export interface EvidenceExport {
  folder: string;
  files: number;
}

/** Base64 of at most EVIDENCE_MAX_BYTES, padded, as `FileReader` and `btoa` write it. */
export const EVIDENCE_DATA_MAX = 4 * Math.ceil(EVIDENCE_MAX_BYTES / 3);
export const EvidenceDataSchema = z.string().min(4).max(EVIDENCE_DATA_MAX).base64();

const side = z.number().int().min(1).max(EVIDENCE_MAX_SIDE);
export const EvidenceMimeSchema = z.enum(EVIDENCE_MIMES);

export const ReviewEvidenceSchema = z.object({
  id: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  stepId: ReviewIdSchema,
  mime: EvidenceMimeSchema,
  bytes: z.number().int().min(1).max(EVIDENCE_MAX_BYTES),
  width: side,
  height: side,
  sha: GitShaSchema,
  createdAt: z.string(),
});

export const EvidenceExportSchema = z.object({
  folder: z.string().min(1).max(4096),
  files: z.number().int().nonnegative(),
});

export const EvidenceAddSchema = z.strictObject({
  sessionId: z.string().min(1).max(256),
  stepId: ReviewIdSchema,
  data: EvidenceDataSchema,
});

export const EvidenceExportParamsSchema = z.strictObject({
  sessionId: z.string().min(1).max(256),
  path: LocalAbsolutePathSchema.max(4096),
});
