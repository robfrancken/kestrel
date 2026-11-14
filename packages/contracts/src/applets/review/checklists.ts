import { z } from 'zod';

import { EnvironmentKeySchema, FORBIDDEN_FILE_KEYS, keyPathsNamed } from '#contracts/projects';
import { parseRepoText } from './repos';

// Review design §3.3: the project file's `review` section, which is data only and never executed. Checklists count
// only from the pull request's base branch (RV4). The whole schema, `paths` and `gates` included, lands now so Phase 2
// needs no file-format change.

/** A checklist's or a step's id. */
export const REVIEW_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const REVIEW_LIMITS = {
  checklists: 20,
  checklistName: 80,
  steps: 100,
  stepTitle: 200,
  stepDetail: 2_000,
  paths: 50,
  checkName: 100,
} as const;

/** The check run's name when neither the checklist nor the section names one (RV7): never the product's name. */
export const DEFAULT_CHECK_NAME = 'QA';

export const GATE_MODES = ['off', 'advisory', 'required'] as const;
export type GateMode = (typeof GATE_MODES)[number];

/**
 * Review Phase 3 plan §3.2.3: who a checklist or a step is for. A session runs in one of these modes and keeps the
 * steps for it (stepsForMode); a step with no roles is for everyone.
 */
export const REVIEW_ROLES = ['qa', 'design', 'product'] as const;
export type ReviewRole = (typeof REVIEW_ROLES)[number];

/** A step as the file writes it: a title, or an object. */
export type ReviewStepInput =
  | string
  | {
      id?: string;
      title: string;
      detail?: string;
      paths?: string[];
      roles?: ReviewRole[];
      [key: string]: unknown;
    };

export interface ReviewChecklistInput {
  id: string;
  name: string;
  default?: boolean;
  check?: string;
  roles?: ReviewRole[]; // Phase 3: the steps without their own roles take these
  steps: ReviewStepInput[];
  [key: string]: unknown;
}

/** The `review` section of the project file, as written. Keys this version doesn't know are kept. */
export interface ReviewSection {
  repository?: string; // host/owner/name; Phase 3: host/group/sub/name on GitLab
  check?: string;
  checklists?: ReviewChecklistInput[];
  gates?: Record<string, GateMode>; // Phase 2: environment key → mode; unknown keys are ignored
  [key: string]: unknown;
}

/** A step, normalised: string steps get their title slugified as the id, de-duplicated with -2, -3 … */
export interface ReviewChecklistStep {
  id: string;
  title: string;
  detail: string | null;
  paths: string[]; // globs, used from Phase 2 to mark steps for re-testing
  roles: ReviewRole[]; // Phase 3: its own roles, else its checklist's; empty is everyone
}

/** A checklist, normalised: `check` is resolved from the checklist, else the section, else DEFAULT_CHECK_NAME. */
export interface ReviewChecklist {
  id: string;
  name: string;
  default: boolean;
  check: string;
  steps: ReviewChecklistStep[];
}

export const ReviewIdSchema = z.string().regex(REVIEW_ID_PATTERN);
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/, 'One line');
export const CheckNameSchema = oneLine(REVIEW_LIMITS.checkName);
export const StepTitleSchema = oneLine(REVIEW_LIMITS.stepTitle);
export const GateModeSchema = z.enum(GATE_MODES);
export const ReviewRoleSchema = z.enum(REVIEW_ROLES);
/** One to three roles, each once. */
const RolesSchema = z
  .array(ReviewRoleSchema)
  .min(1)
  .max(REVIEW_ROLES.length)
  .refine((roles) => new Set(roles).size === roles.length, 'Each role once');

const glob = z.string().min(1).max(512);

const StepInputSchema = z.union([
  StepTitleSchema,
  z.looseObject({
    id: ReviewIdSchema.optional(),
    title: StepTitleSchema,
    detail: z.string().max(REVIEW_LIMITS.stepDetail).optional(),
    paths: z.array(glob).max(REVIEW_LIMITS.paths).optional(),
    roles: RolesSchema.optional(),
  }),
]);

const ChecklistInputSchema = z.looseObject({
  id: ReviewIdSchema,
  name: oneLine(REVIEW_LIMITS.checklistName),
  default: z.boolean().optional(),
  check: CheckNameSchema.optional(),
  roles: RolesSchema.optional(),
  steps: z.array(StepInputSchema).min(1).max(REVIEW_LIMITS.steps),
});

export const ReviewSectionSchema = z
  .looseObject({
    repository: z
      .string()
      .refine((text) => /^[^/\s]+(?:\/[^/\s]+){2,}$/.test(text) && parseRepoText(text) !== null, {
        message: 'Expected host/owner/name',
      })
      .optional(),
    check: CheckNameSchema.optional(),
    checklists: z.array(ChecklistInputSchema).max(REVIEW_LIMITS.checklists).optional(),
    gates: z.record(EnvironmentKeySchema, GateModeSchema).optional(),
  })
  .superRefine((section, ctx) => {
    for (const path of keyPathsNamed(section, FORBIDDEN_FILE_KEYS))
      ctx.addIssue({
        code: 'custom',
        path,
        message: 'Personal or secret data is not allowed in the project file',
      });
    const checklists = section.checklists ?? [];
    if (checklists.filter((checklist) => checklist.default === true).length > 1)
      ctx.addIssue({ code: 'custom', path: ['checklists'], message: 'At most one checklist is the default' });
    const ids = new Set<string>();
    checklists.forEach((checklist, index) => {
      if (ids.has(checklist.id))
        ctx.addIssue({
          code: 'custom',
          path: ['checklists', index, 'id'],
          message: 'Duplicate checklist id',
        });
      ids.add(checklist.id);
      const stepIds = new Set<string>();
      checklist.steps.forEach((step, stepIndex) => {
        if (typeof step === 'string' || step.id === undefined) return;
        if (stepIds.has(step.id))
          ctx.addIssue({
            code: 'custom',
            path: ['checklists', index, 'steps', stepIndex, 'id'],
            message: 'Duplicate step id',
          });
        stepIds.add(step.id);
      });
    });
  });

export const ReviewChecklistStepSchema = z.object({
  id: ReviewIdSchema,
  title: StepTitleSchema,
  detail: z.string().max(REVIEW_LIMITS.stepDetail).nullable(),
  paths: z.array(glob).max(REVIEW_LIMITS.paths),
  roles: z.array(ReviewRoleSchema).max(REVIEW_ROLES.length).default([]),
});

export const ReviewChecklistSchema = z.object({
  id: ReviewIdSchema,
  name: z.string().min(1).max(REVIEW_LIMITS.checklistName),
  default: z.boolean(),
  check: CheckNameSchema,
  steps: z.array(ReviewChecklistStepSchema).min(1).max(REVIEW_LIMITS.steps),
});

/** A title as an id: lowercase letters and digits joined by '-', at most 64 characters; 'step' when nothing is left. */
export function slugifyStepTitle(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // the accents NFKD split off
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'step' : slug;
}

/** Ids for steps that have none: their slugified titles, never one already taken (`taken` is updated). */
export function uniqueStepId(title: string, taken: Set<string>): string {
  const base = slugifyStepTitle(title);
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** The section's checklists, normalised (ReviewChecklist). `section` must have passed ReviewSectionSchema. */
export function reviewChecklists(section: ReviewSection): ReviewChecklist[] {
  return (section.checklists ?? []).map((checklist) => {
    const taken = new Set(
      checklist.steps.flatMap((step) => (typeof step !== 'string' && step.id !== undefined ? [step.id] : [])),
    );
    return {
      id: checklist.id,
      name: checklist.name,
      default: checklist.default === true,
      check: checklist.check ?? section.check ?? DEFAULT_CHECK_NAME,
      steps: checklist.steps.map((step) =>
        typeof step === 'string'
          ? {
              id: uniqueStepId(step, taken),
              title: step,
              detail: null,
              paths: [],
              roles: checklist.roles ?? [],
            }
          : {
              id: step.id ?? uniqueStepId(step.title, taken),
              title: step.title,
              detail: step.detail ?? null,
              paths: step.paths ?? [],
              roles: step.roles ?? checklist.roles ?? [],
            },
      ),
    };
  });
}

/** The built-in smoke checklist (§3.3): used when the base branch has no checklist, or an invalid one. */
export const BUILT_IN_CHECKLIST: ReviewChecklist = Object.freeze({
  id: 'smoke',
  name: 'Smoke test',
  default: true,
  check: DEFAULT_CHECK_NAME,
  steps: [
    'The site loads without errors',
    'Signing in and out works',
    'The change works as the pull request describes',
    'Nothing nearby that the change touches is broken',
    'No errors appear in the browser console',
  ].map((title) => ({ id: slugifyStepTitle(title), title, detail: null, paths: [], roles: [] })),
});

/** Review Phase 3 plan §3.2.3: the steps a session in `mode` keeps, the ones for everyone included, in order. */
export function stepsForMode<T extends Pick<ReviewChecklistStep, 'roles'>>(
  steps: readonly T[],
  mode: ReviewRole,
): T[] {
  return steps.filter((step) => step.roles.length === 0 || step.roles.includes(mode));
}
