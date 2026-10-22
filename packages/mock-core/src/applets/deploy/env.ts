import { brand } from '@suite/brand';
import type {
  DeployEnvChange,
  DeployEnvChangedSince,
  DeployEnvKeys,
  DeployRepoHost,
  DeployRepoKey,
  DeployRepoKeyState,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { registerPreview, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { fakeSha } from './canned';
import { runRecord } from './queries';
import { refusal } from './refusals';
import { deployFolder, type FakeDeployFolder } from './store';
import { serverOf, usableTarget, type UsableTarget } from './target';

// The `.env` keys and the deploy key in the mock (deploy Phase 2 plan §3.6). Values live only in the fake folder: no
// result, prompt, event, notification or error carries one. Writes walk the `write` rung, summarised by key names.

type OnServer = { projectId: string; environmentKey: string; serverId?: string };

/** GitHub's published ed25519 host key fingerprint; any other host gets a stable fake one. */
const GITHUB_ED25519 = 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU';

/** 43 characters of base64 from a seed: the shape of an ed25519 key's body and a SHA256 fingerprint. */
const fakeBase64 = (seed: string): string => btoa(fakeSha(seed) + fakeSha(`${seed}!`)).slice(0, 43);

function located(
  mock: MockState,
  params: OnServer,
): { target: UsableTarget; folder: FakeDeployFolder; file: string; label: string } {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const server = serverOf(target, params.serverId);
  const { path } = target.settings;
  const file = target.recipe.strategy === 'releases' ? `${path}/shared/.env` : `${path}/.env`;
  return { target, folder: deployFolder(mock, server.id, path), file, label: `${server.name}:${file}` };
}

/** deploy.env.keys: names and emptiness, in file order. */
export function envKeys(mock: MockState, params: OnServer): DeployEnvKeys {
  const { folder, file } = located(mock, params);
  return {
    file,
    exists: folder.env,
    keys: [...folder.envValues].map(([name, value]) => ({ name, empty: value === '' })),
    truncated: false,
  };
}

/** phpdotenv reads back the exact string only without a new line or NUL, and not with both `'` and `${`. */
const unsupported = (value: string): boolean =>
  /[\n\r\0]/.test(value) || (value.includes("'") && value.includes('${'));

/** Walks the `write` rung for `summary`, previewed by `payload`'s hash. */
async function approveWrite(
  mock: MockState,
  target: UsableTarget,
  label: string,
  summary: string,
  payload: unknown,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const previewHash = await sha256Hex(JSON.stringify({ applet: 'deploy', target: label, payload }));
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: 'write',
    target: label,
    payloadHash: previewHash,
    summary,
  });
  await requireApproval(
    mock,
    {
      applet: 'deploy',
      riskClass: 'write',
      target: label,
      context: { projectId: target.project.id, environmentKey: target.environment.key },
      previewHash,
      summary,
    },
    origin,
    signal,
  );
}

/** deploy.env.set: names in the summary, each value's own hash in the preview; nothing comes back. */
export async function setEnv(
  mock: MockState,
  params: OnServer & { changes: DeployEnvChange[] },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const { target, folder, label } = located(mock, params);
  for (const change of params.changes)
    if (change.secret !== null && unsupported(change.secret))
      throw refusal(
        'INVALID_INPUT',
        'unsupportedEnvValue',
        `The value of ${change.name} can’t be written so the app reads it back exactly`,
        'Use one line, without both a single quote and ${.',
      );
  const set = params.changes.filter((c) => c.secret !== null).map((c) => c.name);
  const removed = params.changes.filter((c) => c.secret === null).map((c) => c.name);
  const summary = [
    ...(set.length > 0 ? [`Set ${set.join(', ')}`] : []),
    ...(removed.length > 0 ? [`remove ${removed.join(', ')}`] : []),
  ].join('; ');
  const payload = await Promise.all(
    params.changes.map(async (c) => [c.name, c.secret === null ? null : await sha256Hex(c.secret)]),
  );
  await approveWrite(mock, target, label, `${summary} · ${label}`, payload, origin, signal);
  for (const change of params.changes)
    if (change.secret === null) folder.envValues.delete(change.name);
    else folder.envValues.set(change.name, change.secret);
  folder.env = true;
}

/** deploy.env.changedSince: names only, against the snapshot of the release live before the run. */
export function changedSince(
  mock: MockState,
  params: { deployId: string; serverId?: string },
): DeployEnvChangedSince {
  const record = runRecord(mock, params.deployId);
  const leg =
    params.serverId === undefined ? record.legs[0] : record.legs.find((l) => l.serverId === params.serverId);
  if (!leg) throw refusal('NOT_FOUND', 'notLinked', `Deploy ${params.deployId} didn’t run on that Server`);
  const folder = deployFolder(mock, leg.serverId, record.run.path);
  if (!folder.env) throw refusal('NOT_FOUND', 'envMissing', 'There is no .env file to compare');
  const releaseId = leg.previousReleaseId;
  const snapshot = releaseId === null ? undefined : folder.envSnapshots.get(releaseId);
  if (releaseId === null || snapshot === undefined)
    return { baseline: null, added: [], removed: [], changed: [] };
  const deployId = folder.releases.find((r) => r.releaseId === releaseId)?.deployId ?? null;
  const live = folder.envValues;
  return {
    baseline: { releaseId, deployId },
    added: [...live.keys()].filter((name) => !snapshot.has(name)),
    removed: [...snapshot.keys()].filter((name) => !live.has(name)),
    changed: [...live]
      .filter(([name, value]) => snapshot.has(name) && snapshot.get(name) !== value)
      .map(([name]) => name),
  };
}

/** The repository's SSH host, as the Server reaches it; null for a repository that needs no key. */
function repositoryHost(target: UsableTarget, known: boolean): DeployRepoHost | null {
  const repository = target.recipe.repository ?? '';
  const scp = /^[^@]+@([^:]+):/.exec(repository);
  let name: string | null = scp?.[1] ?? null;
  let port = 22;
  if (name === null && repository.startsWith('ssh://')) {
    const url = new URL(repository);
    name = url.hostname;
    port = url.port === '' ? 22 : Number(url.port);
  }
  if (name === null) return null;
  const fingerprint = name === 'github.com' ? GITHUB_ED25519 : `SHA256:${fakeBase64(name)}`;
  return { name, port, known, fingerprints: [{ type: 'ed25519', fingerprint }] };
}

export function getRepoKey(mock: MockState, params: OnServer): DeployRepoKeyState {
  const { target, folder } = located(mock, params);
  return { key: folder.repoKey && { ...folder.repoKey }, host: repositoryHost(target, folder.hostKnown) };
}

/** deploy.repoKey.create: once per deploy path; only the public half comes back. */
export async function createRepoKey(
  mock: MockState,
  params: OnServer,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<DeployRepoKey> {
  const { target, folder } = located(mock, params);
  const server = serverOf(target, params.serverId);
  if (folder.repoKey)
    throw refusal(
      'INVALID_INPUT',
      'repoKeyExists',
      `${server.name}:${target.settings.path} already has a deploy key`,
    );
  const comment = `${brand.executableName} deploy key ${server.name}:${target.settings.path}`;
  const label = `${server.name}:${target.settings.path}`;
  await approveWrite(mock, target, label, `Create a deploy key · ${label}`, { comment }, origin, signal);
  const seed = `${server.id}${target.settings.path}`;
  const key: DeployRepoKey = {
    publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${fakeBase64(seed)} ${comment}`,
    fingerprint: `SHA256:${fakeBase64(`${seed}:fingerprint`)}`,
    comment,
  };
  folder.repoKey = key;
  return { ...key };
}

/** deploy.repoKey.trustHost: only the key whose fingerprint the user saw. */
export async function trustHost(
  mock: MockState,
  params: OnServer & { fingerprint: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const { target, folder, label } = located(mock, params);
  const host = repositoryHost(target, folder.hostKnown);
  if (host === null) throw refusal('INVALID_INPUT', 'noRepositoryHost', 'The repository needs no host key');
  if (!host.fingerprints.some((key) => key.fingerprint === params.fingerprint))
    throw refusal(
      'INVALID_INPUT',
      'hostKeyChanged',
      `${host.name}’s key isn’t the one you saw`,
      'Compare its fingerprints again.',
    );
  await approveWrite(
    mock,
    target,
    label,
    `Trust ${host.name}:${host.port} (${params.fingerprint}) · ${label}`,
    params.fingerprint,
    origin,
    signal,
  );
  folder.hostKnown = true;
}

/** The deploy scenario's staging .env, and its snapshot from when the live release went live. */
export function seedEnv(folder: FakeDeployFolder, liveReleaseId: string | null): void {
  const before = new Map([
    ['APP_ENV', 'staging'],
    ['APP_KEY', 'base64:c3RhZ2luZy1vbGQta2V5'],
    ['DB_PASSWORD', 'staging-db-pass'],
    ['MAIL_PASSWORD', ''],
    ['OLD_FLAG', '1'],
  ]);
  if (liveReleaseId !== null) folder.envSnapshots.set(liveReleaseId, before);
  folder.envValues = new Map([
    ...before,
    ['APP_KEY', 'base64:c3RhZ2luZy1uZXcta2V5'],
    ['MAIL_HOST', 'smtp.example.com'],
  ]);
  folder.env = true;
}
