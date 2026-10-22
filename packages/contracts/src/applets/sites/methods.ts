import { z } from 'zod';

import { method, VoidResult } from '#contracts/catalog';
import { EnvironmentKeySchema } from '#contracts/projects';
import { Sha256HexSchema } from '#contracts/protection';
import { BranchNameSchema, BranchPlanRequestSchema, BranchPlanSchema, BranchRefsSchema } from './branches';
import { SITE_LOG_PAGE_LINES, SiteLogOffsetSchema, SiteLogPageSchema } from './logs';
import {
  MAX_RUNTIMES,
  MAX_SITES,
  NodeRuntimeSchema,
  perProcess,
  PhpRuntimeSchema,
  ProcessKeySchema,
  SiteCheckSchema,
  SiteDetectionSchema,
  SiteRuntimeSchema,
  SiteSchema,
} from './sites';

// Local sites design §4.2. The sites work packages are numbered 13.x: the core implements Phase 1 in WP 13.3 and run
// branch in WP 13.7; until then the core answers UNSUPPORTED and the mock answers.

const bySite = z.object({ siteId: z.string() });
const byProcess = z.object({ siteId: z.string(), process: ProcessKeySchema });
const bySiteProcess = z.object({ siteId: z.string(), process: ProcessKeySchema.optional() });
const rootPath = z.string().min(1).max(4096);
const name = z.string().trim().min(1).max(200);
// '' = automatic; else a detected runtime's path, or a binary picked in the file dialog (approved once, §6.2).
const phpSetting = z.string().max(4096);

/** Per detected process: switch it on or off, change its preferred port. */
export const SiteProcessPatchesSchema = perProcess(
  z.strictObject({
    enabled: z.boolean().optional(),
    preferredPort: z.number().int().min(1024).max(65_535).optional(),
  }),
);

export const SitePatchSchema = z.strictObject({
  name: name.optional(),
  environmentKey: EnvironmentKeySchema.optional(),
  phpSetting: phpSetting.optional(),
  processes: SiteProcessPatchesSchema.optional(),
});

export const SITES_METHODS = {
  // That Project's sites first, then the rest; a branch site comes right after its main site.
  'sites.list': method(
    z.object({ projectId: z.string().optional() }),
    z.array(SiteSchema).max(MAX_SITES),
    '13.3',
  ),
  'sites.get': method(bySite, SiteSchema, '13.3'),
  // Reads files only. rootPath must be a Project's root or a folder granted by main's dialog (purpose 'project').
  'sites.detect': method(z.object({ rootPath }), SiteDetectionSchema, '13.3'),
  // Links sites/site to the environment (by default the first tagged local) when projectId is set.
  'sites.create': method(
    z.object({
      rootPath,
      name: name.optional(),
      projectId: z.string().optional(),
      environmentKey: EnvironmentKeySchema.optional(),
      phpSetting: phpSetting.optional(),
      processes: SiteProcessPatchesSchema.optional(),
    }),
    SiteSchema,
    '13.3',
  ),
  'sites.update': method(z.object({ siteId: z.string(), patch: SitePatchSchema }), SiteSchema, '13.3'),
  // Stops the site and forgets the record and its link; touches no file. A branch site needs sites.branches.plan.
  'sites.remove': method(bySite, VoidResult, '13.3'),
  // Answer once spawned; readiness and trouble arrive as sites.state (a process's `problem`), never as a rejection.
  'sites.start': method(bySiteProcess, SiteRuntimeSchema, '13.3'),
  'sites.restart': method(bySiteProcess, SiteRuntimeSchema, '13.3'),
  'sites.stop': method(bySiteProcess, VoidResult, '13.3'),
  // Pages backwards from `before` (default: the end), at most 2,000 lines and 1 MB.
  'sites.logs.read': method(
    z.object({
      siteId: z.string(),
      process: ProcessKeySchema,
      before: SiteLogOffsetSchema.optional(),
      limit: z.number().int().min(1).max(SITE_LOG_PAGE_LINES).default(500),
    }),
    SiteLogPageSchema,
    '13.3',
  ),
  // sites.log events go to the windows that follow; a window's follows end when it closes.
  'sites.logs.follow': method(byProcess, z.object({ end: SiteLogOffsetSchema }), '13.3'),
  'sites.logs.unfollow': method(byProcess, VoidResult, '13.3'),
  'sites.logs.clear': method(byProcess, VoidResult, '13.3'),
  // Every host runtime found, with versions; cached for the core's lifetime unless refresh is set.
  'sites.runtimes': method(
    z.object({ refresh: z.boolean().optional() }),
    z.object({
      php: z.array(PhpRuntimeSchema).max(MAX_RUNTIMES),
      node: z.array(NodeRuntimeSchema).max(MAX_RUNTIMES),
    }),
    '13.3',
  ),
  // beyond spec §4.2: SITES-6's checks, in SITE_CHECK_IDS order. Probes loopback ports only.
  'sites.checks': method(bySite, z.array(SiteCheckSchema).max(64), '13.3'),

  // §9.2: the plan reads only (no fetch, no writes); apply rebuilds it, rejects PREVIEW_REQUIRED when it changed,
  // asks requireApproval, and runs. Progress arrives as sites.branches.progress and sites.branches.finished.
  'sites.branches.plan': method(BranchPlanRequestSchema, BranchPlanSchema, '13.7'),
  'sites.branches.apply': method(
    z.object({ planId: Sha256HexSchema, typed: z.string().max(256).optional() }),
    z.object({ runId: z.string(), siteId: z.string() }),
    '13.7',
  ),
  // Only the window that applied the plan may cancel its run: another origin gets NOT_FOUND.
  'sites.branches.cancel': method(z.object({ runId: z.string() }), VoidResult, '13.7'),
  // The branch site of that Project's branch, or null: how `review` finds what it ran (§4.6).
  'sites.branches.get': method(
    z.object({ projectId: z.string(), branch: BranchNameSchema }),
    SiteSchema.nullable(),
    '13.7',
  ),
  // beyond spec §9.1: the branches the Run branch dialog suggests (BranchRefs). Reads the Project's repository only, with
  // no fetch. A folder that isn't a git repository has none; TOOL_NOT_FOUND (gitNotFound) without git.
  'sites.branches.refs': method(z.object({ projectId: z.string() }), BranchRefsSchema, '13.12'),
} as const;
