import { z } from 'zod';

import { EnvironmentKeySchema, ENVIRONMENT_KEY_PATTERN } from '#contracts/projects';
import { RiskClassSchema, Sha256HexSchema } from '#contracts/protection';
import { utf8Text } from '#contracts/text';
import { DeploySshFingerprintSchema } from './env';
import { DeployRungInfoSchema } from '#contracts/server-changes/operations';
import { DEPLOY_SERVERS_MAX } from './recipe';
import { DeployRecordIdSchema, DeployTimeSchema } from './runs';

// Deploy Phase 4 plan §3.6 (2.36.0; DEPLOY-43): push-to-deploy through the user's own CI. The Server gets a deploy
// script rendered from the approved recipe (the same stage script a {brand} deploy runs) and one key line whose
// forced command runs only that script, which deploys only a full SHA already on the recipe's branch. The CI gets the
// private half in one variable (`ciVariable`). The core makes the pair in memory when it plans, hands the private key
// once to main's clipboard (main.copySecret) when the plan applies, and drops it: no result, record, log or window
// ever holds it. The workflow file is written into the Project folder only by deploy.ci.writeWorkflow, on the user's
// press, and the user commits it.
//
// 2.69.0 (brief 2026-11-14, B3): GitLab CI beside GitHub Actions (`provider`); an environment with several Servers,
// deployed as the app deploys them (every Server prepares, then preswitches, then switches: the forced command takes
// exactly `<40-hex sha> <stage>` there); and Servers behind jump hosts, each hop's login holding a line for the same
// key that can only open a tunnel to the hosts it leads to (key place `jump`).

/** Where the workflow lives: `.github/workflows/<exe>-deploy-<env>.yml`, or `.gitlab/ci/<exe>-deploy-<env>.yml`. */
export const DEPLOY_CI_PROVIDERS = ['github', 'gitlab'] as const;
export const DEPLOY_CI_STATES = ['none', 'installed', 'stale'] as const; // stale: the recipe changed since
export const DEPLOY_CI_WORKFLOW_STATES = ['absent', 'ours', 'stale', 'foreign'] as const;
/**
 * `managed`: root's keys file on a Server {brand} provisioned; `home`: the deploy user's ~/.ssh/authorized_keys;
 * `jump` (2.69.0): a jump host's login's ~/.ssh/authorized_keys, for a line that only opens tunnels.
 */
export const DEPLOY_CI_KEY_PLACES = ['managed', 'home', 'jump'] as const;
export const DEPLOY_CI_ACTIONS = ['install', 'rotate', 'revoke'] as const;
export const DEPLOY_CI_WARNINGS = ['deployUserSudo'] as const;
/**
 * What keeps CI from deploying the environment as it is: a jump host the CI can't take (2.69.0: one saved by its ssh
 * config alias alone, without the host and login the CI needs).
 */
export const DEPLOY_CI_PROBLEMS = ['ciNeedsDirectSsh'] as const;

export const DEPLOY_CI_SCRIPT_MAX_BYTES = 256 * 1024;
export const DEPLOY_CI_WORKFLOW_MAX_BYTES = 64 * 1024;
export const DEPLOY_CI_WORKFLOW_PATH_PATTERN =
  /^(?:\.github\/workflows|\.gitlab\/ci)\/[A-Za-z0-9_-]{1,120}\.yml$/;
export const DEPLOY_CI_VARIABLE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export type DeployCiProvider = (typeof DEPLOY_CI_PROVIDERS)[number];
export type DeployCiState = (typeof DEPLOY_CI_STATES)[number];
export type DeployCiWorkflowState = (typeof DEPLOY_CI_WORKFLOW_STATES)[number];
export type DeployCiKeyPlace = (typeof DEPLOY_CI_KEY_PLACES)[number];
export type DeployCiAction = (typeof DEPLOY_CI_ACTIONS)[number];

const environment = ENVIRONMENT_KEY_PATTERN.source.replace(/^\^|\$$/g, '');
/** The environment a key line's forced command deploys. */
const scriptEnvironment = new RegExp(`/ci/deploy-(${environment})\\.sh"`);

/**
 * The one key line a CI key gets: a forced command naming the deploy script by its absolute path (no `..`), every
 * forwarding, the pty and the user's rc off, an ed25519 key, and `<exe>-ci-<environment>` as its comment, naming the
 * script's environment (2.41.0, the review of #411).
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
  )
  .refine((line) => {
    const script = scriptEnvironment.exec(line)?.[1];
    return script !== undefined && line.endsWith(`-ci-${script}`);
  }, 'The comment names the environment the forced command deploys');

const HOST_NAME = '[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?';
const IPV6 = '[0-9A-Fa-f:.]{2,45}';
const PORT = '[1-9][0-9]{0,4}';
/** A tunnel's end as sshd's permitopen reads it: a host name, or an IPv6 address in brackets, and its port. */
const TUNNEL_END = `(?:${HOST_NAME}|\\[(?=[0-9A-Fa-f:.]*:)${IPV6}\\]):(${PORT})`;
/** A jump host's address as the Server's route saves it: a host name, or an IPv6 address without brackets. */
export const DeployCiJumpHostSchema = z
  .string()
  .regex(new RegExp(`^(?:${HOST_NAME}|(?=[0-9A-Fa-f:.]*:)${IPV6})$`));

/** At most this many tunnel ends on one jump host's line: one per Server or next hop it leads to. */
export const DEPLOY_CI_JUMP_ENDS_MAX = DEPLOY_SERVERS_MAX;

/**
 * A jump host's line for the CI key (2.69.0): `restrict` turns everything off, `port-forwarding` turns tunnels back on
 * only to the `permitopen` ends (the Servers or next hops this hop leads to, at most DEPLOY_CI_JUMP_ENDS_MAX), and
 * `command="/bin/false"` gives any session a command that ends at once, so the key never gets a shell there. ProxyJump's
 * tunnel is a direct-tcpip channel, which the forced command doesn't touch. The comment is `<exe>-cijump-<environment>`,
 * which no Server line's comment can end with.
 */
export const SshCiJumpKeyLineSchema = z
  .string()
  .max(8192)
  .regex(
    new RegExp(
      `^restrict,port-forwarding,(?:permitopen="${TUNNEL_END}",){1,${DEPLOY_CI_JUMP_ENDS_MAX}}command="/bin/false" ` +
        `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43} [a-z0-9_-]{1,40}-cijump-${environment}$`,
    ),
  )
  .refine(
    (line) => [...line.matchAll(/permitopen="[^"]*:([0-9]+)"/g)].every((found) => Number(found[1]) <= 65_535),
    'A port is 1 to 65535',
  );

/**
 * `text`: what deploy.ci.writeWorkflow writes now (2.41.0, the review of #418), so a `mismatch` can show it; `hash`: its
 * SHA-256, which writeWorkflow must name.
 */
export interface DeployCiWorkflow {
  path: string; // relative to the Project folder
  state: DeployCiWorkflowState;
  text: string;
  hash: string;
}

/** Push-to-deploy on one of the environment's Servers (2.69.0). */
export interface DeployCiServerStatus {
  serverId: string;
  state: DeployCiState;
  fingerprint: string | null;
  keyPlace: DeployCiKeyPlace | null;
}

/** The CI key's line on one jump host's login (2.69.0): `keyPlace` is `jump` once there is one. */
export interface DeployCiJumpStatus {
  host: string;
  port: number;
  user: string;
  state: DeployCiState;
  fingerprint: string | null;
  keyPlace: DeployCiKeyPlace | null;
}

/**
 * `serverId`, `state`, `fingerprint` and `keyPlace` are the Server asked for, else the migrate one. 2.69.0: `provider`
 * is the CI the workflow is for (`github` when the call names none); `servers` has every Server of the environment,
 * the migrate one first, and `jumps` every jump host login on their routes, in route order, each login once.
 */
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
  provider: DeployCiProvider;
  servers: DeployCiServerStatus[];
  jumps: DeployCiJumpStatus[];
}

/**
 * `data` of a `ciKey` timeline entry (2.41.0, the review of #411): an applied install, rotate or revoke, with the
 * public fingerprint of the key it put on the Server, or, for revoke, of the one it took away (null when that line's
 * key couldn't be read). Never the key line, the script or the workflow.
 */
export interface DeployCiTimelineData {
  serverId: string;
  action: DeployCiAction;
  fingerprint: string | null;
}

/**
 * One Server's part of a plan (2.69.0): its script (the migrate Server's alone runs the migrations: `migrate`) and its
 * line for the same key, null for what goes.
 */
export interface DeployCiPlanServer {
  serverId: string;
  script: string | null;
  keyLine: string | null;
  keyPlace: DeployCiKeyPlace;
  migrate: boolean;
}

/** One jump host login's line for the same key (2.69.0), null when it goes. */
export interface DeployCiPlanJump {
  host: string;
  port: number;
  user: string;
  keyLine: string | null;
  keyPlace: 'jump';
}

/**
 * What install, rotate or revoke changes, for one approval at the `deploy` rung: the script, the key line and the
 * workflow text, exactly (null for what goes). `hash` covers them all; deploy.ci.apply must name it. The workflow's own
 * `hash` is its text's SHA-256, which deploy.ci.writeWorkflow names.
 *
 * 2.69.0: the plan covers every Server of the environment (`servers`, the migrate one first; `serverId`, `script`,
 * `keyLine` and `keyPlace` repeat that first one) and every jump host login on their routes (`jumps`), all for one key
 * and one approval. `provider` is the CI the workflow is for.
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
  provider: DeployCiProvider;
  servers: DeployCiPlanServer[];
  jumps: DeployCiPlanJump[];
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const DeployCiActionSchema = z.enum(DEPLOY_CI_ACTIONS);
export const DeployCiProviderSchema = z.enum(DEPLOY_CI_PROVIDERS);
export const DeployCiKeyPlaceSchema = z.enum(DEPLOY_CI_KEY_PLACES);
export const DeployCiWorkflowPathSchema = z.string().regex(DEPLOY_CI_WORKFLOW_PATH_PATTERN);

/** Every jump host login on the routes of an environment's Servers: each Server takes at most four hops. */
export const DEPLOY_CI_JUMPS_MAX = DEPLOY_SERVERS_MAX * 4;

const jumpLogin = {
  host: DeployCiJumpHostSchema,
  port: z.number().int().min(1).max(65_535),
  user: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/),
};
const ciState = z.enum(DEPLOY_CI_STATES);

export const DeployCiServerStatusSchema = z.object({
  serverId: DeployRecordIdSchema,
  state: ciState,
  fingerprint: DeploySshFingerprintSchema.nullable(),
  keyPlace: DeployCiKeyPlaceSchema.nullable(),
});

export const DeployCiJumpStatusSchema = z.object({
  ...jumpLogin,
  state: ciState,
  fingerprint: DeploySshFingerprintSchema.nullable(),
  keyPlace: DeployCiKeyPlaceSchema.nullable(),
});

export const DeployCiPlanServerSchema = z.object({
  serverId: DeployRecordIdSchema,
  script: utf8Text(DEPLOY_CI_SCRIPT_MAX_BYTES, 'A CI deploy script').nullable(),
  keyLine: SshCiKeyLineSchema.nullable(),
  keyPlace: DeployCiKeyPlaceSchema,
  migrate: z.boolean(),
});

export const DeployCiPlanJumpSchema = z.object({
  ...jumpLogin,
  keyLine: SshCiJumpKeyLineSchema.nullable(),
  keyPlace: z.literal('jump'),
});

/** The 2.69.0 fields, which a core before it leaves out: GitHub, and only the one Server the plan or status names. */
const several = <S extends z.ZodTypeAny, J extends z.ZodTypeAny>(server: S, jump: J) => ({
  provider: DeployCiProviderSchema.default('github'),
  servers: z
    .array(server)
    .max(DEPLOY_SERVERS_MAX)
    .default(() => []),
  jumps: z
    .array(jump)
    .max(DEPLOY_CI_JUMPS_MAX)
    .default(() => []),
});

export const DeployCiStatusSchema = z.object({
  projectId: DeployRecordIdSchema,
  environmentKey: EnvironmentKeySchema,
  serverId: DeployRecordIdSchema,
  state: ciState,
  fingerprint: DeploySshFingerprintSchema.nullable(),
  keyPlace: DeployCiKeyPlaceSchema.nullable(),
  workflow: z.object({
    path: DeployCiWorkflowPathSchema,
    state: z.enum(DEPLOY_CI_WORKFLOW_STATES),
    text: utf8Text(DEPLOY_CI_WORKFLOW_MAX_BYTES, 'A workflow file'),
    hash: Sha256HexSchema,
  }),
  ciVariable: z.string().regex(DEPLOY_CI_VARIABLE_PATTERN),
  problems: z.array(z.enum(DEPLOY_CI_PROBLEMS)).max(DEPLOY_CI_PROBLEMS.length),
  ...several(DeployCiServerStatusSchema, DeployCiJumpStatusSchema),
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
  ...several(DeployCiPlanServerSchema, DeployCiPlanJumpSchema),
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

export const DeployCiTimelineDataSchema = z.strictObject({
  serverId: DeployRecordIdSchema,
  action: DeployCiActionSchema,
  fingerprint: DeploySshFingerprintSchema.nullable(),
});
