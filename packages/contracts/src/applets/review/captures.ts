import { z } from 'zod';

import { CAPTURE_REQUEST_ID_PATTERN } from '#contracts/capture';
import { ReviewIdSchema } from './checklists';
import { EvidenceDataSchema } from './evidence';
import { GitShaSchema } from './repos';

// Review Phase 3 plan §3.1.6 (WP 14.15): what the review window captures per step, from the DevTools Protocol in main.
// The core redacts it and keeps it local: never a header but `content-type`, never a body or a cookie; query values
// elided and secret-looking text replaced. Posted text carries counts only. The capture and snapshot design (§3.3)
// joins each request to the router's capture by the `X-Request-Id` the router sets on its response.

export const CAPTURE_LIMITS = {
  /** Kept per capture, the newest first; the rest are counted in `dropped`. */
  consoleEntries: 500,
  requests: 500,
  /** What main keeps per window between captures, before the core's caps. */
  mainEntries: 2_000,
  text: 2_000,
  url: 2_048,
  failed: 200,
  perSession: 50,
} as const;

export const CONSOLE_LEVELS = ['debug', 'log', 'info', 'warn', 'error'] as const;
export type ConsoleLevel = (typeof CONSOLE_LEVELS)[number];

export interface CaptureConsoleEntry {
  level: ConsoleLevel;
  text: string;
  source: { url: string; line: number } | null;
  at: string;
}

export interface CaptureRequest {
  method: string;
  url: string; // query values elided
  type: string; // the DevTools Protocol's resource type: document, xhr, fetch, script …
  status: number | null;
  mime: string | null;
  bytes: number | null;
  ms: number | null;
  failed: string | null; // the error text of a failed load
  blocked: boolean; // refused by the window's egress rules
  requestId: string | null; // the router's X-Request-Id on the response, when it sent one
}

/**
 * Review Phase 3 plan §3.6 (2.65.0): the two views of a side-by-side window. `branch` is the session's target, `base`
 * the base branch run as its own site (`pr-<n>-base`). Each view has its own partition.
 */
export const COMPARE_SIDES = ['base', 'branch'] as const;
export type CompareSide = (typeof COMPARE_SIDES)[number];
export const CompareSideSchema = z.enum(COMPARE_SIDES);

export interface ReviewCapture {
  id: string;
  sessionId: string;
  stepId: string;
  evidenceId: string | null; // the screenshot taken with it
  sha: string; // the commit the session tested when it was taken
  url: string;
  console: CaptureConsoleEntry[];
  network: CaptureRequest[];
  dropped: { console: number; network: number };
  createdAt: string;
  side?: CompareSide; // 2.65.0: which view of a side-by-side window; absent for a window with one view
}

/** A capture without its entries, for lists. */
export interface ReviewCaptureSummary {
  id: string;
  sessionId: string;
  stepId: string;
  evidenceId: string | null;
  sha: string;
  url: string;
  counts: { console: number; errors: number; requests: number; failed: number };
  createdAt: string;
  side?: CompareSide;
}

const count = z.number().int().nonnegative();
const url = z.string().max(CAPTURE_LIMITS.url);

export const ConsoleLevelSchema = z.enum(CONSOLE_LEVELS);

export const CaptureConsoleEntrySchema = z.object({
  level: ConsoleLevelSchema,
  text: z.string().max(CAPTURE_LIMITS.text),
  source: z.object({ url, line: count }).nullable(),
  at: z.string().max(64),
});

export const CaptureRequestSchema = z.object({
  // Any HTTP method token (RFC 9110): one odd method never fails the whole capture.
  method: z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,32}$/),
  url,
  type: z.string().regex(/^[A-Za-z]{1,32}$/),
  status: z.number().int().min(0).max(999).nullable(),
  mime: z.string().max(255).nullable(),
  bytes: count.nullable(),
  ms: z.number().nonnegative().nullable(),
  failed: z.string().max(CAPTURE_LIMITS.failed).nullable(),
  blocked: z.boolean(),
  requestId: z.string().max(64).regex(CAPTURE_REQUEST_ID_PATTERN).nullable().default(null),
});

const dropped = z.object({ console: count, network: count });

export const ReviewCaptureSchema = z.object({
  id: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  stepId: ReviewIdSchema,
  evidenceId: z.string().min(1).max(256).nullable(),
  sha: GitShaSchema,
  url,
  console: z.array(CaptureConsoleEntrySchema).max(CAPTURE_LIMITS.consoleEntries),
  network: z.array(CaptureRequestSchema).max(CAPTURE_LIMITS.requests),
  dropped,
  createdAt: z.string(),
  side: CompareSideSchema.optional(),
});

export const ReviewCaptureSummarySchema = z.object({
  id: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  stepId: ReviewIdSchema,
  evidenceId: z.string().min(1).max(256).nullable(),
  sha: GitShaSchema,
  url,
  counts: z.object({ console: count, errors: count, requests: count, failed: count }),
  createdAt: z.string(),
  side: CompareSideSchema.optional(),
});

/** What main's capture answers (main.reviewWindow.capture): its buffers, before the core redacts and caps them. */
export const MainCaptureSchema = z.object({
  png: EvidenceDataSchema,
  url,
  title: z.string().max(1_024),
  console: z.array(CaptureConsoleEntrySchema).max(CAPTURE_LIMITS.mainEntries),
  network: z.array(CaptureRequestSchema).max(CAPTURE_LIMITS.mainEntries),
  dropped,
});
