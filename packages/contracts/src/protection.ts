import { z } from 'zod';

import { AppletIdSchema } from './applets';
import { EnvironmentTagSchema, type EnvironmentTag } from './connections';

// Suite principles and shell design §4: every risky action in every applet declares a risk class, and a policy maps
// each class to a rung per environment tag. The core enforces it with requireApproval (F3, WP 11.3). The project
// file's team floor (`ProjectSafety`) lives in projects.ts, next to the file it belongs to.

export const RISK_CLASSES = ['write', 'destructive', 'execute', 'deploy', 'provision'] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

/** Lightest to strictest (§4.1). */
export const RUNGS = ['allow', 'confirm', 'preview', 'typed', 'block'] as const;
export type Rung = (typeof RUNGS)[number];

/** A rung's index in RUNGS: higher is stricter. */
export function rungRank(rung: Rung): number {
  return RUNGS.indexOf(rung);
}

export function stricterRung(a: Rung, b: Rung): Rung {
  return rungRank(b) > rungRank(a) ? b : a;
}

export type ClassRungs = Record<RiskClass, Rung>;

export interface EnvironmentPolicy extends ClassRungs {
  readOnlyByDefault: boolean; // code runs start at the database-enforced read-only level (amendment §11)
}

export type SafetyLadder = Record<EnvironmentTag, EnvironmentPolicy>;

const relaxed: EnvironmentPolicy = {
  write: 'allow',
  destructive: 'confirm',
  execute: 'allow',
  deploy: 'allow',
  provision: 'confirm',
  readOnlyByDefault: false,
};

/**
 * §4.2: local, development and testing allow·confirm·allow·allow·confirm; staging confirm·typed·confirm·confirm·
 * confirm; production preview·typed·confirm·typed·typed with readOnlyByDefault (amendment §11). Frozen.
 */
export const DEFAULT_SAFETY_LADDER: Readonly<SafetyLadder> = Object.freeze({
  local: Object.freeze({ ...relaxed }),
  development: Object.freeze({ ...relaxed }),
  testing: Object.freeze({ ...relaxed }),
  staging: Object.freeze({
    write: 'confirm',
    destructive: 'typed',
    execute: 'confirm',
    deploy: 'confirm',
    provision: 'confirm',
    readOnlyByDefault: false,
  }),
  production: Object.freeze({
    write: 'preview',
    destructive: 'typed',
    execute: 'confirm',
    deploy: 'typed',
    provision: 'typed',
    readOnlyByDefault: true,
  }),
});

/** One environment's team floor (§4.3): rungs only, no flags. */
export type SafetyFloor = Partial<ClassRungs>;

/** Class by class, the strictest of several floors (a connection linked to several Project environments). */
export function mergeFloors(floors: readonly SafetyFloor[]): SafetyFloor {
  const merged: SafetyFloor = {};
  for (const floor of floors)
    for (const riskClass of RISK_CLASSES) {
      const rung = floor[riskClass];
      if (rung === undefined) continue;
      const current = merged[riskClass];
      merged[riskClass] = current === undefined ? rung : stricterRung(current, rung);
    }
  return merged;
}

/**
 * Where a rung came from. 'connection' is a database connection's own safe mode (SQL in the database applet);
 * requireApproval never reports it. 'gate' (deploy Phase 2 plan §3.10): an unmet `required` release gate raised the
 * rung (ApprovalRequest.atLeastFrom); requireApproval reports it once WP 15.8 lands.
 */
export const RUNG_SOURCES = ['default', 'personal', 'team', 'connection', 'gate'] as const;
export type RungSource = (typeof RUNG_SOURCES)[number];

/** The Project environment whose team floor set a rung: shown as "team: …" in Settings and every confirm dialog. */
export interface TeamOrigin {
  projectName: string;
  environmentKey: string;
}

/** safety.effectivePolicy's result (coordinator decision 2026-10-14). */
export interface EffectiveSafetyPolicy {
  tag: EnvironmentTag;
  environment: { projectId: string; key: string; name: string } | null; // null for a tag-only context
  rungs: ClassRungs;
  sources: Record<RiskClass, RungSource>;
  flags: { readOnlyByDefault: boolean }; // the personal policy's flags; floors carry none
  team: TeamOrigin | null; // the floor's origin, when one applies
  protected: boolean; // rungRank(rungs.execute) > rungRank('allow')
}

/** An environment is protected when its effective `execute` rung is above `allow` (coordinator decision). */
export function isProtected(policy: Pick<EffectiveSafetyPolicy, 'rungs'>): boolean {
  return rungRank(policy.rungs.execute) > rungRank('allow');
}

/**
 * The stricter of floor and personal policy, class by class; pure, shared by the core, the mock and the UI. A rung's
 * source is 'team' only when the floor is strictly stricter, else 'personal' when it differs from the default.
 */
export function effectivePolicy(input: {
  tag: EnvironmentTag;
  environment: EffectiveSafetyPolicy['environment'];
  personal: SafetyLadder;
  floor: (TeamOrigin & { rungs: SafetyFloor }) | null;
}): EffectiveSafetyPolicy {
  const personal = input.personal[input.tag];
  const defaults = DEFAULT_SAFETY_LADDER[input.tag];
  const rungs = {} as ClassRungs;
  const sources = {} as Record<RiskClass, RungSource>;
  for (const riskClass of RISK_CLASSES) {
    const mine = personal[riskClass];
    const floor = input.floor?.rungs[riskClass];
    if (floor !== undefined && rungRank(floor) > rungRank(mine)) {
      rungs[riskClass] = floor;
      sources[riskClass] = 'team';
    } else {
      rungs[riskClass] = mine;
      sources[riskClass] = mine === defaults[riskClass] ? 'default' : 'personal';
    }
  }
  return {
    tag: input.tag,
    environment: input.environment,
    rungs,
    sources,
    flags: { readOnlyByDefault: personal.readOnlyByDefault },
    team:
      input.floor === null
        ? null
        : { projectName: input.floor.projectName, environmentKey: input.floor.environmentKey },
    protected: isProtected({ rungs }),
  };
}

export type ApprovalContext =
  { projectId: string; environmentKey: string } | { tag: EnvironmentTag; name: string };

/** requireApproval's request (§4.4). `summary` may span lines (writes, findings); `link` deep-links to the item. */
export interface ApprovalRequest {
  applet: string;
  riskClass: RiskClass;
  target: string; // "shop-prod", "web-1:/var/www/shop/current"
  context: ApprovalContext;
  previewHash?: string; // sha-256 of the exact payload previewed, lowercase hex
  summary: string;
  link?: string;
  // Review of #147: one more floor, stricter than the environment's rung when the action calls for it (a deploy whose
  // migration preview failed asks at `typed` at least). The rung's source stays where the rest came from.
  atLeast?: Rung;
  // Deploy Phase 2 plan §3.10: what `atLeast` stands for. 'gate' reports the source `gate` when `atLeast` is what
  // raised the rung; requireApproval ignores it until WP 15.8.
  atLeastFrom?: 'gate';
}

export interface PreviewRegistration {
  applet: string;
  riskClass: RiskClass;
  target: string;
  payloadHash: string;
  summary: string;
}

/** How long a registered preview stays valid (§4.4). */
export const PREVIEW_TTL_MS = 15 * 60 * 1000;

/** `data` of PREVIEW_REQUIRED. */
export interface PreviewRequiredData {
  riskClass: RiskClass;
  target: string;
  reason: 'missing' | 'expired' | 'mismatch';
}

/** A deep link to one item (§5.2) in an approval, a timeline event or a notification: ids only, never a payload. */
export const ItemLinkSchema = z.string().min(1).max(2048);

/** A SHA-256 digest as lowercase hex: approval payloads here, SQL file versions in sql-files.ts. */
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const summary = z.string().min(1).max(4000);

export const RiskClassSchema = z.enum(RISK_CLASSES);
export const RungSchema = z.enum(RUNGS);
export const RungSourceSchema = z.enum(RUNG_SOURCES);

const classRungsShape = {
  write: RungSchema,
  destructive: RungSchema,
  execute: RungSchema,
  deploy: RungSchema,
  provision: RungSchema,
};

export const EnvironmentPolicySchema = z.strictObject({ ...classRungsShape, readOnlyByDefault: z.boolean() });

/** Strict: every tag, every class, nothing else. */
export const SafetyLadderSchema = z.strictObject({
  local: EnvironmentPolicySchema,
  development: EnvironmentPolicySchema,
  testing: EnvironmentPolicySchema,
  staging: EnvironmentPolicySchema,
  production: EnvironmentPolicySchema,
});

/** Every class optional; anything that isn't a class key with a rung value is rejected. */
export const SafetyFloorSchema = z.strictObject({
  write: RungSchema.optional(),
  destructive: RungSchema.optional(),
  execute: RungSchema.optional(),
  deploy: RungSchema.optional(),
  provision: RungSchema.optional(),
});

export const TeamOriginSchema = z.object({ projectName: z.string(), environmentKey: z.string() });

export const EffectiveSafetyPolicySchema = z.object({
  tag: EnvironmentTagSchema,
  environment: z.object({ projectId: z.string(), key: z.string(), name: z.string() }).nullable(),
  rungs: z.object(classRungsShape),
  sources: z.object({
    write: RungSourceSchema,
    destructive: RungSourceSchema,
    execute: RungSourceSchema,
    deploy: RungSourceSchema,
    provision: RungSourceSchema,
  }),
  flags: z.object({ readOnlyByDefault: z.boolean() }),
  team: TeamOriginSchema.nullable(),
  protected: z.boolean(),
});

export const ApprovalContextSchema = z.union([
  z.strictObject({ projectId: z.string(), environmentKey: z.string() }),
  z.strictObject({ tag: EnvironmentTagSchema, name: z.string() }),
]);

export const ApprovalRequestSchema = z.object({
  applet: AppletIdSchema,
  riskClass: RiskClassSchema,
  target: z.string().min(1),
  context: ApprovalContextSchema,
  previewHash: Sha256HexSchema.optional(),
  summary,
  link: ItemLinkSchema.optional(),
  atLeast: RungSchema.optional(),
  atLeastFrom: z.literal('gate').optional(),
});

export const PreviewRegistrationSchema = z.object({
  applet: AppletIdSchema,
  riskClass: RiskClassSchema,
  target: z.string().min(1),
  payloadHash: Sha256HexSchema,
  summary,
});

export const PreviewRequiredDataSchema = z.object({
  riskClass: RiskClassSchema,
  target: z.string(),
  reason: z.enum(['missing', 'expired', 'mismatch']),
});
