import { z } from 'zod';

import { RiskClassSchema, RungSchema, type RiskClass, type Rung } from '#contracts/protection';
import {
  BranchPullRequestSchema,
  BranchRunOutcomeSchema,
  BranchStepStateSchema,
  type BranchPullRequest,
} from './branches';
import { SiteImageDigestSchema, SiteImageReferenceSchema } from '#contracts/oci-image';
import { SiteImageHealthPathSchema } from './images';
import { CONTAINER_TOOLS, type ContainerTool } from './services';

// An image site's run (images.ts; 2.73.0): its plan, read before anything runs, and its progress, as a branch run's.

/** The steps of an image run, in order. */
export const IMAGE_STEPS = ['pull', 'start', 'health'] as const;
/**
 * `secretsWithheld`: no secret goes into the container, always said; `replacesDigest`: the pull request's image site runs
 * another digest, which this run replaces; `noHealthPath`: the project file names no health path, so the run waits for
 * the port only.
 */
export const IMAGE_WARNINGS = ['secretsWithheld', 'replacesDigest', 'noHealthPath'] as const;

export type ImageStep = (typeof IMAGE_STEPS)[number];
export type ImageWarning = (typeof IMAGE_WARNINGS)[number];

/** What `sites.runImage` hands over, with the Project it runs in. */
export interface ImagePlanRequest {
  projectId: string;
  reference: string;
  digest: string;
  pullRequest?: BranchPullRequest;
}

/** What an image run does, read before anything runs; `planId` is the SHA-256 of its canonical JSON, digest included. */
export interface ImagePlan {
  planId: string;
  site: { name: string; slug: string; url: string };
  reference: string;
  digest: string;
  registry: string; // the host (and port) the runtime pulls from, which the Network ledger notes
  runtime: ContainerTool;
  containerPort: number;
  env: { key: string; value: string }[]; // everything that goes into the container, APP_ENV included
  healthPath: string | null;
  pullRequest: BranchPullRequest | null;
  replaces: { digest: string } | null;
  approval: { riskClass: RiskClass; rung: Rung; typedText: string | null };
  warnings: ImageWarning[];
}

export const ImageStepSchema = z.enum(IMAGE_STEPS);
export const ImageWarningSchema = z.enum(IMAGE_WARNINGS);
const port = z.number().int().min(1).max(65_535);

export const ImagePlanRequestSchema = z.strictObject({
  projectId: z.string().min(1).max(256),
  reference: SiteImageReferenceSchema,
  digest: SiteImageDigestSchema,
  pullRequest: BranchPullRequestSchema.optional(),
});

export const ImagePlanSchema = z.object({
  planId: z.string().regex(/^[0-9a-f]{64}$/),
  site: z.object({ name: z.string().max(256), slug: z.string().max(128), url: z.string().max(2048) }),
  reference: SiteImageReferenceSchema,
  digest: SiteImageDigestSchema,
  registry: z.string().max(260),
  runtime: z.enum(CONTAINER_TOOLS),
  containerPort: port,
  env: z.array(z.object({ key: z.string().max(128), value: z.string().max(4096) })).max(65),
  healthPath: SiteImageHealthPathSchema.nullable(),
  pullRequest: BranchPullRequestSchema.nullable(),
  replaces: z.object({ digest: SiteImageDigestSchema }).nullable(),
  approval: z.object({
    riskClass: RiskClassSchema,
    rung: RungSchema,
    typedText: z.string().max(256).nullable(),
  }),
  warnings: z.array(ImageWarningSchema).max(IMAGE_WARNINGS.length),
});

/** The events of an image run, as a branch run's: by run id and site id, to the window that applied it. */
export const ImageProgressSchema = z.object({
  runId: z.string(),
  siteId: z.string(),
  step: ImageStepSchema,
  state: BranchStepStateSchema,
  // Written by the core, never raw runtime output: a failed step's short reason. The step's own log has the output.
  detail: z.string().max(4096).optional(),
});

export const ImageFinishedSchema = z.object({
  runId: z.string(),
  siteId: z.string(),
  outcome: BranchRunOutcomeSchema,
  step: ImageStepSchema.optional(),
});
