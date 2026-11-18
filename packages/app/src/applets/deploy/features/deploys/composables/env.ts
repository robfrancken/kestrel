import {
  DEPLOY_ENV_NAME_PATTERN,
  type DeployEnvChange,
  type DeployRepoHostKey,
  type DeployTarget,
} from '@suite/contracts';

// The Environment tab's rules (deploy Phase 2 plan §3.6), as plain functions: which Server a call names and its name,
// what a pending .env change says (key names only, never a value), and which of the git host's keys Trust names.

/** The `serverId` a deploy.env.* or deploy.repoKey.* call carries: none for an environment with one Server. */
export const onServer = (
  target: Pick<DeployTarget, 'servers'>,
  serverId: string | null,
): { serverId?: string } => (target.servers.length > 1 && serverId !== null ? { serverId } : {});

/** What a deploy.env.* or deploy.repoKey.* call names: the Project environment, and its Server when it has several. */
export const serverParams = (
  projectId: string,
  target: Pick<DeployTarget, 'environmentKey' | 'servers'>,
  serverId: string | null,
): { projectId: string; environmentKey: string; serverId?: string } => ({
  projectId,
  environmentKey: target.environmentKey,
  ...onServer(target, serverId),
});

/** The name of the Server a tab shows: the one picked, else the environment's only or migrate one; null if unknown. */
export const serverName = (
  target: Pick<DeployTarget, 'server' | 'servers'>,
  serverId: string | null | undefined,
): string | null =>
  target.servers.find((server) => server.id === serverId)?.name ?? target.server?.name ?? null;

export const isEnvName = (name: string): boolean => DEPLOY_ENV_NAME_PATTERN.test(name);

/** "Set A, B; remove C": what Save sends, by key name. */
export function envSummary(
  changes: readonly Pick<DeployEnvChange, 'name' | 'secret'>[],
  t: (key: string, params: Record<string, unknown>) => string,
): string {
  const set = changes.filter((change) => change.secret !== null).map((change) => change.name);
  const removed = changes.filter((change) => change.secret === null).map((change) => change.name);
  return [
    ...(set.length > 0 ? [t('deploy.env.summarySet', { names: set.join(', ') })] : []),
    ...(removed.length > 0 ? [t('deploy.env.summaryRemove', { names: removed.join(', ') })] : []),
  ].join('; ');
}

const KEY_TYPES: readonly DeployRepoHostKey['type'][] = ['ed25519', 'ecdsa', 'rsa'];

/** The host key Trust appends: the strongest type the host offered. */
export function preferredHostKey(keys: readonly DeployRepoHostKey[]): DeployRepoHostKey | null {
  for (const type of KEY_TYPES) {
    const found = keys.find((key) => key.type === type);
    if (found) return found;
  }
  return null;
}
