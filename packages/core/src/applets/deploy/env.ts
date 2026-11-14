import { createHash } from 'node:crypto';

import {
  DEPLOY_ENV_KEYS_MAX,
  DEPLOY_ENV_NAME_PATTERN,
  DEPLOY_ID_PATTERN,
  DEPLOY_RELEASE_ID_PATTERN,
  suiteError,
  type DeployEnvChange,
  type DeployEnvChangedSince,
  type DeployEnvKeys,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { Protection } from '#core/runtime/protection';
import type { EnvironmentTarget, EnvironmentTargetQuery } from '#core/servers/environment-targets';
import type { OriginPort } from '#core/services';
import type { AppStore } from '#core/store/types';
import { shellQuote } from '#core/util/shell-quote';
import { refusal } from './refusals';
import { framedLines } from '#core/servers/frame';
import {
  assign,
  libraryScript,
  newMarker,
  runRemote,
  runWithInput,
  withSession,
  withSignal,
} from '#core/servers/remote';
import { deployEnvFile, deployMetaDir } from './runner/layout';
import { ENV_KEYS_PROGRAM, ENV_LIBRARY } from './runner/script';
import { targetInfos, type TargetDeps, type UsableTarget } from './targets';
import { approveWrite } from './write-approval';

// The `.env` key editor and the keys changed since the last good deploy (deploy Phase 2 plan §3.6; DEPLOY-17,
// DEPLOY-18). The file stays on the Server: listing parses it there and sends names only, a write sends the new values
// on the write script's stdin as NUL-separated records (never in its command line), and the comparison hashes values
// with a salt kept on the Server. No answer, event, record, log line or error carries a value; the field is named
// `secret`, so the core's redactor scrubs it wherever it is logged by mistake. Each script is env.sh after shellQuote'd
// assignments, with a header line the deploy applet's fake server tells it by.

export const ENV_KEYS_HEADER = '# deploy .env keys (read-only)';
export const ENV_WRITE_HEADER = '# deploy .env write';
export const ENV_CHANGED_HEADER = '# deploy .env keys changed since (read-only)';

type OnServer = { projectId: string; environmentKey: string; serverId?: string };

const script = (header: string, assignments: string[], call: string): string =>
  libraryScript(header, assignments, ENV_LIBRARY, call);

const kinds = (lines: string[][], kind: string): string[] =>
  lines.flatMap(([each, name = '']) => (each === kind && DEPLOY_ENV_NAME_PATTERN.test(name) ? [name] : []));

/** deploy.env.keys' script: the parser with the file, framed with `marker`. */
export function envKeysScript(file: string, marker: string): string {
  return script(
    ENV_KEYS_HEADER,
    [assign('M', marker), assign('F', file), assign('A', ENV_KEYS_PROGRAM)],
    'env_keys',
  );
}

/** The keys of `file` on the Server, by name and emptiness; `exists: false` without one. */
export async function readEnvKeys(
  session: SshSession,
  file: string,
  signal?: AbortSignal,
): Promise<DeployEnvKeys> {
  const marker = newMarker();
  const lines = framedLines(
    await runRemote(session, envKeysScript(file, marker), 'read the .env keys', withSignal(signal)),
    marker,
  );
  if (lines.some(([kind]) => kind === 'missing')) return { file, exists: false, keys: [], truncated: false };
  if (!lines.some(([kind]) => kind === 'exists'))
    throw suiteError('TOOL_FAILED', 'The server didn’t list the .env keys.');
  const keys = lines.flatMap(([kind, name = '', empty]) =>
    kind === 'key' && DEPLOY_ENV_NAME_PATTERN.test(name) ? [{ name, empty: empty === '1' }] : [],
  );
  return {
    file,
    exists: true,
    keys: keys.slice(0, DEPLOY_ENV_KEYS_MAX),
    truncated: keys.length > DEPLOY_ENV_KEYS_MAX,
  };
}

/**
 * A value as the file holds it, so phpdotenv reads back the exact string: always double-quoted, with `\`, `"` and `$`
 * escaped (review of #291: phpdotenv reads any line with `="` as the start of a value over several lines, which only
 * a double-quoted value closes). refuseUnsupportedEnv keeps out what no quoting can hold on one line.
 */
export function envFileValue(value: string): string {
  return `"${value.replace(/["\\$]/g, '\\$&')}"`;
}

/** INVALID_INPUT `unsupportedEnvValue`, naming the key and never the value: a new line, a carriage return or a NUL. */
export function refuseUnsupportedEnv(changes: readonly DeployEnvChange[]): void {
  for (const { name, secret } of changes)
    if (secret !== null && /[\n\r\0]/.test(secret))
      throw refusal(
        'INVALID_INPUT',
        'unsupportedEnvValue',
        `The value of ${name} can’t be written so the app reads it back exactly`,
        'Use one line.',
      );
}

/** The write script: the file, its folder, whether it may create the folder, the count of records, and the removals. */
export function envWriteScript(input: {
  file: string;
  createFolder: boolean;
  removed: readonly string[];
  count: number;
}): string {
  if (!input.file.startsWith('/') || !input.removed.every((name) => DEPLOY_ENV_NAME_PATTERN.test(name)))
    throw new Error('Not a .env file or key name');
  if (!Number.isInteger(input.count) || input.count < 0) throw new Error('Not a count');
  return script(
    ENV_WRITE_HEADER,
    [
      assign('F', input.file),
      assign('D', input.file.slice(0, input.file.lastIndexOf('/')) || '/'),
      `NEW=${input.createFolder ? 1 : 0}`,
      `N=${input.count}`,
      `REMOVE=(${input.removed.map((name) => shellQuote(name)).join(' ')})`,
    ],
    'env_write',
  );
}

/**
 * Sets and removes keys in `file` on the Server. Values go only to the script's stdin; the file is rewritten in its
 * folder and moved into place. `createFolder` lets it make the releases strategy's shared/; a script checkout must be
 * there already (NOT_FOUND `envMissing`).
 */
export async function writeEnv(
  session: SshSession,
  target: { file: string; createFolder: boolean },
  changes: readonly DeployEnvChange[],
  signal?: AbortSignal,
): Promise<void> {
  refuseUnsupportedEnv(changes);
  const set = changes.filter((change): change is { name: string; secret: string } => change.secret !== null);
  const text = envWriteScript({
    ...target,
    removed: changes.filter((change) => change.secret === null).map((change) => change.name),
    count: set.length,
  });
  const records = Buffer.from(
    set.map(({ name, secret }) => `${name}\0${envFileValue(secret)}\0`).join(''),
    'utf8',
  );
  const code = await runWithInput(session, text, records, signal);
  if (code === 0) return;
  if (code === 4)
    throw refusal('NOT_FOUND', 'envMissing', `There is no folder on the server for ${target.file}`);
  if (code === 3)
    throw suiteError(
      'TOOL_FAILED',
      `${target.file} on the server is a link or not a file, so it wasn’t changed.`,
      {
        hint: 'Edit it where it is on the server.',
      },
    );
  if (code === 5)
    throw suiteError(
      'TOOL_FAILED',
      `${target.file} on the server belongs to a group the Server’s user isn’t in, so it wasn’t changed.`,
      {
        hint: 'Add the Server’s user to that group, or connect as root, so the app can still read the file.',
      },
    );
  throw suiteError('TOOL_FAILED', `Could not write the .env keys on the server (exit ${code ?? 'signal'}).`);
}

/** The comparison script: the live file against the snapshot of `releaseId` (none: no baseline). */
export function envChangedScript(input: {
  file: string;
  metaDir: string;
  releaseId: string | null;
  marker: string;
}): string {
  const release =
    input.releaseId !== null && DEPLOY_RELEASE_ID_PATTERN.test(input.releaseId) ? input.releaseId : null;
  return script(
    ENV_CHANGED_HEADER,
    [
      assign('M', input.marker),
      assign('F', input.file),
      assign('A', ENV_KEYS_PROGRAM),
      assign('S', `${input.metaDir}/salt`),
      assign('B', release === null ? '' : `${input.metaDir}/env/${release}.keys`),
      assign('R', release === null ? '' : `${input.metaDir}/releases/${release}.json`),
    ],
    'env_changed',
  );
}

/**
 * The keys added, removed and changed in `file` since `releaseId` went live, and the deploy that made that release;
 * null without its snapshot. NOT_FOUND `envMissing` without a `.env`.
 */
export async function envChangedSince(
  session: SshSession,
  input: { file: string; metaDir: string; releaseId: string | null },
  signal?: AbortSignal,
): Promise<{ deployId: string | null; added: string[]; removed: string[]; changed: string[] } | null> {
  const marker = newMarker();
  const lines = framedLines(
    await runRemote(
      session,
      envChangedScript({ ...input, marker }),
      'compare the .env keys',
      withSignal(signal),
    ),
    marker,
  );
  if (lines.some(([kind]) => kind === 'missing'))
    throw refusal('NOT_FOUND', 'envMissing', `There is no ${input.file} on the server to compare`);
  if (lines.some(([kind]) => kind === 'nobaseline')) return null;
  const baseline = lines.find(([kind]) => kind === 'baseline');
  if (!baseline) throw suiteError('TOOL_FAILED', 'The server didn’t compare the .env keys.');
  const deployId = baseline[1] ?? '';
  const cap = (names: string[]) => names.slice(0, DEPLOY_ENV_KEYS_MAX);
  return {
    deployId: DEPLOY_ID_PATTERN.test(deployId) ? deployId : null,
    added: cap(kinds(lines, 'added')),
    removed: cap(kinds(lines, 'removed')),
    changed: cap(kinds(lines, 'changed')),
  };
}

/** Names for a prompt's summary, cut to fit it (the prompt holds 4,000 characters). */
function named(names: readonly string[]): string {
  const shown: string[] = [];
  let length = 0;
  for (const name of names) {
    if (length + name.length > 1500) return `${shown.join(', ')} and ${names.length - shown.length} more`;
    shown.push(name);
    length += name.length + 2;
  }
  return shown.join(', ');
}

/** "Set A, B; remove C": what a write does, by key name. */
function summaryOf(changes: readonly DeployEnvChange[]): string {
  const set = changes.filter((change) => change.secret !== null).map((change) => change.name);
  const removed = changes.filter((change) => change.secret === null).map((change) => change.name);
  const parts = [...(set.length > 0 ? [`Set ${named(set)}`] : [])];
  if (removed.length > 0) parts.push(`${parts.length > 0 ? 'remove' : 'Remove'} ${named(removed)}`);
  return parts.join('; ');
}

/**
 * The environment's `.env` on its migrate Server and the recipe's PHP, for `sites`' parity (sites Phase 3 plan §3.5,
 * registered in service.ts): read with readEnvKeys, names only. Null when the environment has no deploy target yet.
 */
export async function environmentTarget(
  deps: TargetDeps,
  { projectId, environmentKey }: EnvironmentTargetQuery,
): Promise<EnvironmentTarget | null> {
  const { targets } = await targetInfos(deps, projectId);
  const target = targets.find((info) => info.environment.key === environmentKey)?.target ?? null;
  if (target === null) return null;
  const file = deployEnvFile(target.settings.path, target.recipe.strategy);
  return {
    serverId: target.server.id,
    php: target.recipe.php,
    envKeys: (session, signal) => readEnvKeys(session, file, signal),
  };
}

export interface DeployEnvDeps {
  /** One Server of the environment: the one asked for, else the migrate one (NOT_FOUND `notLinked`). */
  target(params: OnServer): Promise<UsableTarget>;
  protection: Pick<Protection, 'registerPreview' | 'requireApproval'>;
  open(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<SshSession>;
  store: Pick<AppStore, 'deployRuns' | 'servers'>;
}

export interface DeployEnv {
  keys(params: OnServer, origin: OriginPort, signal: AbortSignal): Promise<DeployEnvKeys>;
  set(
    params: OnServer & { changes: DeployEnvChange[] },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<void>;
  changedSince(
    params: { deployId: string; serverId?: string },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<DeployEnvChangedSince>;
}

export function createDeployEnv(deps: DeployEnvDeps): DeployEnv {
  const fileOf = (target: UsableTarget) => deployEnvFile(target.settings.path, target.recipe.strategy);

  return {
    async keys(params, origin, signal) {
      const target = await deps.target(params);
      return withSession(
        () => deps.open(target.server.id, origin, signal),
        (session) => readEnvKeys(session, fileOf(target), signal),
      );
    },

    async set(params, origin, signal) {
      refuseUnsupportedEnv(params.changes);
      const target = await deps.target(params);
      const file = fileOf(target);
      const label = `${target.server.name}:${file}`;
      // The preview binds the approval to each key and its value's own hash, which stays in core memory.
      await approveWrite(
        deps.protection,
        {
          target: label,
          context: { projectId: params.projectId, environmentKey: params.environmentKey },
          summary: `${summaryOf(params.changes)} · ${label}`,
          payload: params.changes.map(({ name, secret }) => [
            name,
            secret === null ? null : createHash('sha256').update(secret, 'utf8').digest('hex'),
          ]),
        },
        origin,
        signal,
      );
      await withSession(
        () => deps.open(target.server.id, origin, signal),
        (session) =>
          writeEnv(
            session,
            { file, createFolder: target.recipe.strategy === 'releases' },
            params.changes,
            signal,
          ),
      );
    },

    async changedSince({ deployId, serverId }, origin, signal) {
      const run = deps.store.deployRuns.get(deployId)?.run;
      if (!run) throw suiteError('NOT_FOUND', `Deploy ${deployId} not found`);
      // A run on several Servers keeps each one's previous release in its leg; one on a single Server, in the run.
      const legs =
        run.servers.length > 0
          ? run.servers
          : [{ serverId: run.serverId, migrate: true, previousReleaseId: run.previousReleaseId }];
      const leg =
        serverId === undefined
          ? (legs.find((each) => each.migrate) ?? legs[0])
          : legs.find((each) => each.serverId === serverId);
      if (!leg) throw refusal('NOT_FOUND', 'notLinked', `Deploy ${deployId} didn’t run on that Server`);
      const legServer = leg.serverId;
      if (legServer === null || !deps.store.servers.get(legServer))
        throw suiteError('NOT_FOUND', `The Server deploy ${deployId} ran on is gone`);
      const found = await withSession(
        () => deps.open(legServer, origin, signal),
        (session) =>
          envChangedSince(
            session,
            {
              file: deployEnvFile(run.path, run.strategy),
              metaDir: deployMetaDir(run.path, run.strategy),
              releaseId: leg.previousReleaseId,
            },
            signal,
          ),
      );
      if (found === null || leg.previousReleaseId === null)
        return { baseline: null, added: [], removed: [], changed: [] };
      const { deployId: by, ...names } = found;
      return { baseline: { releaseId: leg.previousReleaseId, deployId: by }, ...names };
    },
  };
}
