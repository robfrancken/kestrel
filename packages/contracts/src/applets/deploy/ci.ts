import { z } from 'zod';

import { EnvironmentKeySchema, ENVIRONMENT_KEY_PATTERN } from '#contracts/projects';
import { RiskClassSchema, Sha256HexSchema } from '#contracts/protection';
import { utf8Text } from '#contracts/text';
import { DeploySshFingerprintSchema } from './env';
import { DeployRecordIdSchema, DeployRungInfoSchema, DeployTimeSchema } from './runs';

// Deploy Phase 4 plan §3.6 (2.36.0; DEPLOY-43): push-to-deploy through the user's own CI. The Server gets a deploy
// script rendered from the approved recipe (the same stage script a {brand} deploy runs) and one key line whose
// forced command runs only that script, which deploys only a full SHA already on the recipe's branch. The CI gets the
// private half in one variable (`ciVariable`). The core makes the pair in memory when it plans, hands the private key
// once to main's clipboard (main.copySecret) when the plan applies, and drops it: no result, record, log or window
// ever holds it. The workflow file is written into the Project folder only by deploy.ci.writeWorkflow, on the user's
// press, and the user commits it.

export const DEPLOY_CI_STATES = ['none', 'installed', 'stale'] as const; // stale: the recipe changed since
export const DEPLOY_CI_WORKFLOW_STATES = ['absent', 'ours', 'stale', 'foreign'] as const;
/** `managed`: root's keys file on a Server {brand} provisioned; `home`: the deploy user's ~/.ssh/authorized_keys. */
export const DEPLOY_CI_KEY_PLACES = ['managed', 'home'] as const;
export const DEPLOY_CI_ACTIONS = ['install', 'rotate', 'revoke'] as const;
export const DEPLOY_CI_WARNINGS = ['deployUserSudo'] as const;
/** What keeps CI from deploying the environment as it is: a jump host the CI can't take. */
export const DEPLOY_CI_PROBLEMS = ['ciNeedsDirectSsh'] as const;

export const DEPLOY_CI_SCRIPT_MAX_BYTES = 256 * 1024;
export const DEPLOY_CI_WORKFLOW_MAX_BYTES = 64 * 1024;
export const DEPLOY_CI_WORKFLOW_PATH_PATTERN = /^\.github\/workflows\/[A-Za-z0-9_-]{1,120}\.yml$/;
export const DEPLOY_CI_VARIABLE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export type DeployCiState = (typeof DEPLOY_CI_STATES)[number];
export type DeployCiWorkflowState = (typeof DEPLOY_CI_WORKFLOW_STATES)[number];
export type DeployCiKeyPlace = (typeof DEPLOY_CI_KEY_PLACES)[number];
export type DeployCiAction = (typeof DEPLOY_CI_ACTIONS)[number];

const environment = ENVIRONMENT_KEY_PATTERN.source.replace(/^\^|\$$/g, '');

/**
 * The one key line a CI key gets: a forced command naming the deploy script by its absolute path (no `..`), every
 * forwarding, the pty and the user's rc off, an ed25519 key, and `<exe>-ci-<environment>` as its comment.
 */
export const SshCiKeyLineSchema = z
  .string()
  .max(1024)
  .regex(
    new RegExp(
      `^command="(?:/[A-Za-z0-9_.-]+)+/ci/deploy-${environment}\\.sh",no-port-forwarding,no-agent-forwarding,` +
        `no-X11-forwarding,no-pty,no-user-rc ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43} ` +
        `[a-z0-9_-]{1,40}-ci-${environment}$`,
    ),
  )
  .refine(
    (line) =>
      !line
        .split('"')[1]
        ?.split('/')
        .some((part) => part === '..' || part === '.'),
    'No . or ..',
  );

/** `hash`: the SHA-256 of the text deploy.ci.writeWorkflow writes now, which it must name. */
export interface DeployCiWorkflow {
  path: string; // relative to the Project folder
  state: DeployCiWorkflowState;
  hash: string;
}

export interface DeployCiStatus {
  projectId: string;
  environmentKey: string;
  serverId: string;
  state: DeployCiState;
  fingerprint: string | null; // the installed key's
  keyPlace: DeployCiKeyPlace | null;
  workflow: DeployCiWorkflow;
  ciVariable: string; // the CI variable the private key goes in: `<EXE>_DEPLOY_KEY`
  problems: (typeof DEPLOY_CI_PROBLEMS)[number][];
}

/**
 * What install, rotate or revoke changes, for one approval at the `deploy` rung: the script, the key line and the
 * workflow text, exactly (null for what goes). `hash` covers them all; deploy.ci.apply must name it. The workflow's own
 * `hash` is its text's SHA-256, which deploy.ci.writeWorkflow names.
 */
export interface DeployCiPlan {
  planId: string;
  projectId: string;
  environmentKey: string;
  serverId: string;
  action: DeployCiAction;
  script: string | null;
  keyLine: string | null;
  fingerprint: string | null;
  keyPlace: DeployCiKeyPlace;
  workflow: { path: string; text: string; hash: string } | null;
  riskClass: z.infer<typeof RiskClassSchema>;
  rung: z.infer<typeof DeployRungInfoSchema>;
  warnings: (typeof DEPLOY_CI_WARNINGS)[number][];
  hash: string;
  createdAt: string;
  expiresAt: string;
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const DeployCiActionSchema = z.enum(DEPLOY_CI_ACTIONS);
export const DeployCiKeyPlaceSchema = z.enum(DEPLOY_CI_KEY_PLACES);
export const DeployCiWorkflowPathSchema = z.string().regex(DEPLOY_CI_WORKFLOW_PATH_PATTERN);

export const DeployCiStatusSchema = z.object({
  projectId: DeployRecordIdSchema,
  environmentKey: EnvironmentKeySchema,
  serverId: DeployRecordIdSchema,
  state: z.enum(DEPLOY_CI_STATES),
  fingerprint: DeploySshFingerprintSchema.nullable(),
  keyPlace: DeployCiKeyPlaceSchema.nullable(),
  workflow: z.object({
    path: DeployCiWorkflowPathSchema,
    state: z.enum(DEPLOY_CI_WORKFLOW_STATES),
    hash: Sha256HexSchema,
  }),
  ciVariable: z.string().regex(DEPLOY_CI_VARIABLE_PATTERN),
  problems: z.array(z.enum(DEPLOY_CI_PROBLEMS)).max(DEPLOY_CI_PROBLEMS.length),
});

export const DeployCiPlanSchema = z.object({
  planId: DeployRecordIdSchema,
  projectId: DeployRecordIdSchema,
  environmentKey: EnvironmentKeySchema,
  serverId: DeployRecordIdSchema,
  action: DeployCiActionSchema,
  script: utf8Text(DEPLOY_CI_SCRIPT_MAX_BYTES, 'A CI deploy script').nullable(),
  keyLine: SshCiKeyLineSchema.nullable(),
  fingerprint: DeploySshFingerprintSchema.nullable(),
  keyPlace: DeployCiKeyPlaceSchema,
  workflow: z
    .object({
      path: DeployCiWorkflowPathSchema,
      text: utf8Text(DEPLOY_CI_WORKFLOW_MAX_BYTES, 'A workflow file'),
      hash: Sha256HexSchema,
    })
    .nullable(),
  riskClass: RiskClassSchema,
  rung: DeployRungInfoSchema,
  warnings: z.array(z.enum(DEPLOY_CI_WARNINGS)).max(DEPLOY_CI_WARNINGS.length),
  hash: Sha256HexSchema,
  createdAt: DeployTimeSchema,
  expiresAt: DeployTimeSchema,
});

/**
 * `copied`: main put the private key on the clipboard (install and rotate); `jobId`: the job that wrote a managed keys
 * file, null when the deploy user's own session wrote ~/.ssh/authorized_keys.
 */
export const DeployCiApplyResultSchema = z.object({
  fingerprint: DeploySshFingerprintSchema.nullable(),
  copied: z.boolean(),
  jobId: DeployRecordIdSchema.nullable(),
});
