import { brand } from '@suite/brand';
import {
  DeployRepoKeySchema,
  suiteError,
  type DeployRepoHostKey,
  type DeployRepoKey,
  type DeployRepoKeyState,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { Protection } from '#core/runtime/protection';
import type { OriginPort } from '#core/services';
import { refusal } from './refusals';
import { framedLines } from '#core/servers/frame';
import {
  assign,
  bashCommand,
  libraryScript,
  newMarker,
  runRemote,
  withSession,
  withSignal,
} from '#core/servers/remote';
import { deployKeyFile, deployKeySsh, deployMetaDir } from './runner/layout';
import { REPO_KEY_LIBRARY } from './runner/script';
import type { UsableTarget } from './targets';
import { approveWrite } from './write-approval';

// The deploy key and trusting the git host (deploy Phase 2 plan §3.6; DEPLOY-19, D17). ssh-keygen makes the key on the
// Server, in the metadata folder; only its public half and fingerprint leave it, and no script reads the private half.
// The git host is trusted only by the fingerprint the user saw: trustHost scans it again on the Server and appends to
// the SSH user's known_hosts only the key with that fingerprint, never one that replaces a key ssh already trusts. Each
// script is repo-key.sh after shellQuote'd assignments, with a header line the fake server tells it by.

export const REPO_KEY_HEADER = '# deploy repository key (read-only)';
export const REPO_KEY_CREATE_HEADER = '# deploy repository key create';
export const REPO_HOST_TRUST_HEADER = '# deploy repository host trust';

type OnServer = { projectId: string; environmentKey: string; serverId?: string };

/** The git host as the Server reaches it over SSH. */
export interface RepositoryHost {
  name: string;
  port: number;
}

const HOST_NAME = /^(?:[a-z0-9][a-z0-9.-]{0,252}|[0-9a-f:.]{2,45})$/;
const SCP_HOST = /^[A-Za-z0-9_][A-Za-z0-9._-]*@([A-Za-z0-9][A-Za-z0-9.-]*):/;
const COMMENT_MAX = 256;

/** The SSH host of an scp-like or ssh:// repository; null for https:// or a path on the Server, which need no key. */
export function repositoryHost(repository: string | null): RepositoryHost | null {
  if (repository === null) return null;
  let host: RepositoryHost | null = null;
  const scp = SCP_HOST.exec(repository);
  if (scp?.[1] !== undefined) host = { name: scp[1].toLowerCase(), port: 22 };
  else if (repository.startsWith('ssh://'))
    try {
      const url = new URL(repository);
      host = {
        name: url.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase(),
        port: url.port === '' ? 22 : Number(url.port),
      };
    } catch {
      return null;
    }
  return host !== null && HOST_NAME.test(host.name) && host.port >= 1 && host.port <= 65_535 ? host : null;
}

/** The host as known_hosts names it: `host`, or `[host]:port` off port 22. */
const knownHostsName = (host: RepositoryHost): string =>
  host.port === 22 ? host.name : `[${host.name}]:${host.port}`;

/** The key's comment, `<exe> deploy key <server>:<path>`, in the characters the contract takes. */
export function repoKeyComment(serverName: string, path: string): string {
  return Array.from(
    `${brand.executableName} deploy key ${serverName}:${path}`.replace(/[^A-Za-z0-9._@:/ -]/g, '-'),
  )
    .slice(0, COMMENT_MAX)
    .join('');
}

const script = (header: string, assignments: string[], call: string): string =>
  libraryScript(header, assignments, REPO_KEY_LIBRARY, call);

const hostAssignments = (host: RepositoryHost | null): string[] => [
  assign('H', host?.name ?? ''),
  `PORT=${host?.port ?? 22}`,
  assign('HK', host === null ? '' : knownHostsName(host)),
];

export function repoKeyScript(input: {
  marker: string;
  keyFile: string;
  host: RepositoryHost | null;
}): string {
  return script(
    REPO_KEY_HEADER,
    [assign('M', input.marker), assign('K', input.keyFile), ...hostAssignments(input.host)],
    'key_get',
  );
}

export function createRepoKeyScript(input: {
  marker: string;
  keyFile: string;
  metaDir: string;
  comment: string;
  checkout: string | null;
}): string {
  return script(
    REPO_KEY_CREATE_HEADER,
    [
      assign('M', input.marker),
      assign('K', input.keyFile),
      assign('META', input.metaDir),
      assign('C', input.comment),
      assign('P', input.checkout ?? ''),
      assign('KS', deployKeySsh(input.keyFile)),
    ],
    'key_create',
  );
}

export function trustHostScript(input: { host: RepositoryHost; fingerprint: string }): string {
  return script(
    REPO_HOST_TRUST_HEADER,
    [...hostAssignments(input.host), assign('FP', input.fingerprint)],
    'key_trust',
  );
}

/** `<bits> SHA256:<43> <comment> (<TYPE>)`, as `ssh-keygen -l` prints a key. */
const FINGERPRINT_LINE = /^\d+ (SHA256:[A-Za-z0-9+/]{43}) .*\((ED25519|ECDSA|RSA)\)$/;

/** The deploy key from the `pub` and `fingerprint` lines; null without them, TOOL_FAILED for one we didn't make. */
function keyOf(lines: string[][]): DeployRepoKey | null {
  const publicKey = lines.find(([kind]) => kind === 'pub')?.[1]?.trim();
  if (publicKey === undefined) return null;
  const fingerprint = FINGERPRINT_LINE.exec(lines.find(([kind]) => kind === 'fingerprint')?.[1] ?? '')?.[1];
  const parsed = DeployRepoKeySchema.safeParse({
    publicKey,
    fingerprint,
    comment: publicKey.split(' ').slice(2).join(' '),
  });
  if (!parsed.success) throw suiteError('TOOL_FAILED', 'The deploy key on the server isn’t an ed25519 key.');
  return parsed.data;
}

/** The deploy key at `keyFile` (its public half), and the git host as the Server sees it. */
export async function readRepoKey(
  session: SshSession,
  input: { keyFile: string; host: RepositoryHost | null },
  signal?: AbortSignal,
): Promise<DeployRepoKeyState> {
  const marker = newMarker();
  const lines = framedLines(
    await runRemote(session, repoKeyScript({ marker, ...input }), 'read the deploy key', withSignal(signal)),
    marker,
  );
  const fingerprints: DeployRepoHostKey[] = lines.flatMap(([kind, line = '']) => {
    const found = kind === 'hostkey' ? FINGERPRINT_LINE.exec(line) : null;
    return found?.[1] && found[2]
      ? [{ type: found[2].toLowerCase() as DeployRepoHostKey['type'], fingerprint: found[1] }]
      : [];
  });
  return {
    key: keyOf(lines),
    host:
      input.host === null
        ? null
        : {
            ...input.host,
            known: lines.some(([kind, value]) => kind === 'known' && value === '1'),
            fingerprints: fingerprints.slice(0, 8),
          },
  };
}

/** The script's exit code and output: these refusals are told apart by their exit codes. */
const exec = (session: SshSession, text: string, signal?: AbortSignal) =>
  session.exec(bashCommand(text), withSignal(signal));

const failed = (what: string, code: number | null) =>
  suiteError('TOOL_FAILED', `Could not ${what} on the server (exit ${code ?? 'signal'}).`);

/**
 * Makes the deploy key at `keyFile`, once: INVALID_INPUT `repoKeyExists` when one is there. `checkout` is the script
 * strategy's clone, whose git then uses the key (core.sshCommand).
 */
export async function createRepoKey(
  session: SshSession,
  input: { keyFile: string; metaDir: string; comment: string; checkout: string | null },
  signal?: AbortSignal,
): Promise<DeployRepoKey> {
  const marker = newMarker();
  const result = await exec(session, createRepoKeyScript({ marker, ...input }), signal);
  if (result.code === 3)
    throw refusal('INVALID_INPUT', 'repoKeyExists', `${input.keyFile} is on the server already`);
  if (result.code === 4)
    throw suiteError('TOOL_FAILED', `${input.checkout ?? ''} on the server isn’t a git clone`, {
      hint: 'Check out the app there first.',
    });
  if (result.code !== 0) throw failed('create the deploy key', result.code);
  const key = keyOf(framedLines(result.stdout, marker));
  if (key === null) throw suiteError('TOOL_FAILED', 'The server didn’t answer with the deploy key.');
  return key;
}

/**
 * Appends to the SSH user's known_hosts the git host's key with `fingerprint`, scanned again now. INVALID_INPUT
 * `hostKeyChanged` when the host no longer offers it, or when ssh already trusts another key of its type there.
 */
export async function trustRepoHost(
  session: SshSession,
  input: { host: RepositoryHost; fingerprint: string },
  signal?: AbortSignal,
): Promise<void> {
  const { code } = await exec(session, trustHostScript(input), signal);
  const name = `${input.host.name}:${input.host.port}`;
  if (code === 3)
    throw refusal(
      'INVALID_INPUT',
      'hostKeyChanged',
      `${name} doesn’t offer the key you saw any more`,
      'Compare its fingerprints with the ones the git host publishes again.',
    );
  if (code === 5)
    throw refusal(
      'INVALID_INPUT',
      'hostKeyChanged',
      `The server already trusts another key of that type for ${name}`,
      'If the git host changed its key, remove the old one from the SSH user’s known_hosts on the server first.',
    );
  if (code === 6)
    throw suiteError(
      'TOOL_FAILED',
      'The SSH user’s ~/.ssh or known_hosts on the server is a link or another user’s, so nothing was trusted.',
      { hint: 'Make them the SSH user’s own files, then try again.' },
    );
  if (code !== 0) throw failed('trust the git host', code);
}

export interface DeployRepoKeysDeps {
  /** One Server of the environment: the one asked for, else the migrate one (NOT_FOUND `notLinked`). */
  target(params: OnServer): Promise<UsableTarget>;
  protection: Pick<Protection, 'registerPreview' | 'requireApproval'>;
  open(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<SshSession>;
}

export interface DeployRepoKeys {
  get(params: OnServer, origin: OriginPort, signal: AbortSignal): Promise<DeployRepoKeyState>;
  create(params: OnServer, origin: OriginPort, signal: AbortSignal): Promise<DeployRepoKey>;
  trustHost(
    params: OnServer & { fingerprint: string },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<void>;
}

export function createDeployRepoKeys(deps: DeployRepoKeysDeps): DeployRepoKeys {
  const keyFileOf = (target: UsableTarget) =>
    deployKeyFile(deployMetaDir(target.settings.path, target.recipe.strategy));
  const onServer = <T>(
    target: UsableTarget,
    origin: OriginPort,
    signal: AbortSignal,
    use: (s: SshSession) => Promise<T>,
  ) => withSession(() => deps.open(target.server.id, origin, signal), use);
  const context = (params: OnServer) => ({
    projectId: params.projectId,
    environmentKey: params.environmentKey,
  });

  return {
    async get(params, origin, signal) {
      const target = await deps.target(params);
      const host = repositoryHost(target.recipe.repository);
      return onServer(target, origin, signal, (session) =>
        readRepoKey(session, { keyFile: keyFileOf(target), host }, signal),
      );
    },

    async create(params, origin, signal) {
      const target = await deps.target(params);
      const { path } = target.settings;
      const comment = repoKeyComment(target.server.name, path);
      await approveWrite(
        deps.protection,
        {
          target: target.label,
          context: context(params),
          summary: `Create a deploy key · ${target.label}`,
          payload: { comment },
        },
        origin,
        signal,
      );
      return onServer(target, origin, signal, (session) =>
        createRepoKey(
          session,
          {
            keyFile: keyFileOf(target),
            metaDir: deployMetaDir(path, target.recipe.strategy),
            comment,
            checkout: target.recipe.strategy === 'script' ? path : null,
          },
          signal,
        ),
      );
    },

    async trustHost(params, origin, signal) {
      const target = await deps.target(params);
      const host = repositoryHost(target.recipe.repository);
      if (host === null)
        throw refusal('INVALID_INPUT', 'noRepositoryHost', 'The repository needs no SSH host key');
      const { fingerprint } = params;
      await approveWrite(
        deps.protection,
        {
          target: target.label,
          context: context(params),
          summary: `Trust ${host.name}:${host.port} (${fingerprint}) · ${target.label}`,
          payload: { host, fingerprint },
        },
        origin,
        signal,
      );
      await onServer(target, origin, signal, (session) =>
        trustRepoHost(session, { host, fingerprint }, signal),
      );
    },
  };
}
