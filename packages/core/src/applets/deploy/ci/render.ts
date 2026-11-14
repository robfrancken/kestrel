import { brand } from '@suite/brand';
import {
  DEPLOY_CI_JUMP_ENDS_MAX,
  DEPLOY_CI_VARIABLE_PATTERN,
  SshCiJumpKeyLineSchema,
  SshCiKeyLineSchema,
  type DeployCiProvider,
} from '@suite/contracts';

import { shellQuote } from '#core/util/shell-quote';
import { UNIX_NAME, unsafeValue } from '../changes/templates';

// What push-to-deploy writes (deploy Phase 4 plan §3.6; DEPLOY-43, review focus 6), each rendered from checked values
// and refused (`unsafeValue`), never escaped, when one doesn't fit: the deploy user's key line, whose forced command
// runs only the environment's deploy script, and the workflow file the user commits. The key line's forced command
// and its comment name the same environment (review of #394): the contract's pattern alone would let them differ.
//
// 2.69.0 (brief 2026-11-14, B3): a GitLab CI job beside the GitHub workflow, several Servers deployed stage by stage
// as the app deploys them, and Servers behind jump hosts, whose logins get a line that only opens tunnels.

const exe = brand.executableName;

/** The CI variable the private key goes in: `<EXE>_DEPLOY_KEY`. */
export const CI_VARIABLE = `${exe.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_DEPLOY_KEY`;
if (!DEPLOY_CI_VARIABLE_PATTERN.test(CI_VARIABLE)) throw new Error(`${CI_VARIABLE} isn't a CI variable name`);

const OPTIONS = 'no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty,no-user-rc';
const ED25519 = /^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/;
/** An absolute home of plain segments, none of them `.` or `..`. */
export const PLAIN_HOME = /^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9_.-]+)+$/;
const HOST_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IPV6 = /^[0-9A-Fa-f:.]{2,45}$/;
/** Only what a branch name and GitHub's branch filter read alike: no pattern character, nothing YAML reads. */
const PLAIN_BRANCH = /^[A-Za-z0-9._/-]{1,255}$/;
const HOST_KEY = /^(ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa) ([A-Za-z0-9+/]+={0,3})(?: .*)?$/;

/** The image a GitLab job runs in: a supported Alpine, pinned, with only openssh-client added. */
export const GITLAB_IMAGE = 'alpine:3.22';

/** The key line's comment, which names the environment too. */
export const ciComment = (environmentKey: string): string => `${exe}-ci-${environmentKey}`;

/** The deploy script on the Server, in the deploy user's home. */
export const ciScriptPath = (home: string, environmentKey: string): string =>
  `${home}/.${exe}/ci/deploy-${environmentKey}.sh`;

/** The environment a key line is {brand}'s for: its forced command's and its comment's, when both name the same. */
export function keyLineEnvironment(line: string): string | null {
  if (!SshCiKeyLineSchema.safeParse(line).success) return null;
  const environment = /\/ci\/deploy-([a-z][a-z0-9-]*)\.sh"/.exec(line)?.[1];
  return environment !== undefined && line.endsWith(` ${ciComment(environment)}`) ? environment : null;
}

/** The key line for `publicKey` (`ssh-ed25519 <blob>`): its forced command runs only the environment's script. */
export function ciKeyLine(home: string, environmentKey: string, publicKey: string): string {
  if (!PLAIN_HOME.test(home)) throw unsafeValue('home');
  if (!ED25519.test(publicKey)) throw unsafeValue('publicKey');
  const line = `command="${ciScriptPath(home, environmentKey)}",${OPTIONS} ${publicKey} ${ciComment(environmentKey)}`;
  if (keyLineEnvironment(line) !== environmentKey) throw unsafeValue('keyLine');
  return line;
}

/** A jump host login's line's comment: no Server line's comment ends with it. */
export const ciJumpComment = (environmentKey: string): string => `${exe}-cijump-${environmentKey}`;

/** The environment a jump host's line is {brand}'s for, by its comment; null for any other line. */
export function jumpLineEnvironment(line: string): string | null {
  if (!SshCiJumpKeyLineSchema.safeParse(line).success) return null;
  const environment = new RegExp(` ${exe}-cijump-([a-z][a-z0-9-]*)$`).exec(line)?.[1];
  return environment ?? null;
}

/** A host or tunnel end the CI names: a host name or an IPv6 address, and its port. */
export interface CiEnd {
  host: string;
  port: number;
}

function checkEnd(end: CiEnd): void {
  if (!(HOST_NAME.test(end.host) || (end.host.includes(':') && IPV6.test(end.host))))
    throw unsafeValue('host');
  if (!Number.isInteger(end.port) || end.port < 1 || end.port > 65_535) throw unsafeValue('port');
}

/** `host:port`, an IPv6 address in brackets: as permitopen and ProxyJump read it. */
const endOf = ({ host, port }: CiEnd): string => `${host.includes(':') ? `[${host}]` : host}:${port}`;

/**
 * A jump host login's line for `publicKey` (2.69.0): `restrict` turns everything off, `port-forwarding` turns tunnels
 * back on only to `ends` (the next hops or Servers this login leads to), and `command="/bin/false"` ends any session
 * at once, so the key never gets a shell there. ProxyJump's tunnel is a direct-tcpip channel, which the forced command
 * doesn't touch.
 */
export function ciJumpKeyLine(environmentKey: string, publicKey: string, ends: readonly CiEnd[]): string {
  if (!ED25519.test(publicKey)) throw unsafeValue('publicKey');
  if (ends.length === 0 || ends.length > DEPLOY_CI_JUMP_ENDS_MAX) throw unsafeValue('ends');
  ends.forEach(checkEnd);
  const opens = ends.map((end) => `permitopen="${endOf(end)}",`).join('');
  const line = `restrict,port-forwarding,${opens}command="/bin/false" ${publicKey} ${ciJumpComment(environmentKey)}`;
  if (jumpLineEnvironment(line) !== environmentKey) throw unsafeValue('keyLine');
  return line;
}

/** A host key file's line as `<type> <blob>`, or null for one the workflow can't pin as it is. */
export function hostKeyLine(text: string): string | null {
  const found = HOST_KEY.exec(text.trim());
  return found ? `${found[1]} ${found[2]}` : null;
}

/** The workflow file, relative to the Project folder: GitHub's own folder, or `.gitlab/ci/` for an include. */
export const workflowPath = (provider: DeployCiProvider, environmentKey: string): string =>
  provider === 'gitlab'
    ? `.gitlab/ci/${exe}-deploy-${environmentKey}.yml`
    : `.github/workflows/${exe}-deploy-${environmentKey}.yml`;

/** The workflow's first line, which tells {brand}'s file from anyone else's. */
export const workflowHeader = (environmentKey: string): string =>
  `# Written by ${brand.name} for push-to-deploy to ${environmentKey}. ${brand.name} replaces it; edit the recipe instead.`;

/** A host the CI connects to, as the login it signs in with, and its host keys, each `<type> <blob>`, to pin. */
export interface CiHost extends CiEnd {
  user: string;
  hostKeys: readonly string[];
}

/** A Server the CI deploys, and the jump hosts on its way to it, in order. */
export interface CiRoute extends CiHost {
  hops: readonly CiHost[];
}

export interface WorkflowInput {
  provider: DeployCiProvider;
  environmentKey: string;
  branch: string;
  /** Every Server the CI deploys, the migrate one first. */
  servers: readonly CiRoute[];
}

function checkHost(host: CiHost): void {
  checkEnd(host);
  if (!UNIX_NAME.test(host.user)) throw unsafeValue('user');
  if (host.hostKeys.length === 0 || !host.hostKeys.every((key) => hostKeyLine(key) === key))
    throw unsafeValue('hostKeys');
}

/** Where the job keeps the key, the pinned host keys and the ssh config, and the commit it deploys. */
const JOB = {
  github: { dir: '$RUNNER_TEMP', sha: '$GITHUB_SHA' },
  gitlab: { dir: '$DEPLOY_DIR', sha: '$CI_COMMIT_SHA' },
} as const;

/** The ssh command to one Server, sending `input`: through its jump hosts with the job's ssh config, else directly. */
function sshTo(route: CiRoute, dir: string, input: string): string[] {
  const login = shellQuote(`${route.user}@${route.host}`);
  if (route.hops.length === 0)
    return [
      `ssh -i "${dir}/deploy_key" -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \\`,
      `  -o UserKnownHostsFile="${dir}/known_hosts" -p ${route.port} -- ${login} ${input}`,
    ];
  // ProxyJump passes only -F to the jump hosts' ssh, never -i or -o: the key and the pins go in the config file.
  const hops = shellQuote(route.hops.map((hop) => `${hop.user}@${endOf(hop)}`).join(','));
  return [`ssh -F "${dir}/ssh_config" -J ${hops} -p ${route.port} -- ${login} ${input}`];
}

/**
 * The job's shell: the key to a file only this job reads, every host's keys pinned, then the deploy. One Server takes
 * the commit's SHA; several go stage by stage, as the app deploys them: every Server prepares (together), then each
 * preswitches in turn (the migrate Server first), then every Server switches (together). A failure before any switch
 * aborts every Server, so nothing live changed.
 */
function jobShell(input: WorkflowInput): string[] {
  const { dir, sha } = JOB[input.provider];
  const hosts = input.servers.flatMap((route) => [...route.hops, route]);
  const pinned = [
    ...new Set(
      hosts.flatMap((host) =>
        host.hostKeys.map((key) =>
          shellQuote(`${host.port === 22 ? host.host : `[${host.host}]:${host.port}`} ${key}`),
        ),
      ),
    ),
  ].join(' ');
  const key =
    input.provider === 'gitlab'
      ? [`printf '%s\\n' "$(cat "$${CI_VARIABLE}")" > "${dir}/deploy_key"`]
      : [`printf '%s\\n' "$DEPLOY_KEY" > "${dir}/deploy_key"`];
  const config = input.servers.some((route) => route.hops.length > 0)
    ? [
        `printf '%s\\n' 'Host *' "  IdentityFile \\"${dir}/deploy_key\\"" '  IdentitiesOnly yes' \\`,
        `  '  StrictHostKeyChecking yes' "  UserKnownHostsFile \\"${dir}/known_hosts\\"" '  BatchMode yes' > "${dir}/ssh_config"`,
      ]
    : [];
  const [only] = input.servers;
  const deploy =
    input.servers.length === 1 && only !== undefined
      ? sshTo(only, dir, `"${sha}"`)
      : stagedDeploy(input.servers, dir, sha);
  return [
    ...(input.provider === 'gitlab'
      ? ['set -eu', 'apk add --no-cache openssh-client', 'DEPLOY_DIR=$(mktemp -d)']
      : []),
    'umask 077',
    ...key,
    `printf '%s\\n' ${pinned} > "${dir}/known_hosts"`,
    ...config,
    ...deploy,
  ];
}

function stagedDeploy(servers: readonly CiRoute[], dir: string, sha: string): string[] {
  const each = servers.map((_, i) => `on${i + 1}`);
  const lines = servers.flatMap((route, i) => {
    const ssh = sshTo(route, dir, `"${sha} $1"`);
    return [`on${i + 1}() {`, ...ssh.map((line) => `  ${line}`), '}'];
  });
  return [
    ...lines,
    `fail() { ${each.map((on) => `${on} abort || true; `).join('')}exit 1; }`,
    `all() { pids=''; ok=0; ${each.map((on) => `${on} "$1" & pids="$pids $!"; `).join('')}` +
      'for pid in $pids; do wait "$pid" || ok=1; done; return "$ok"; }',
    'all prepare || fail',
    ...each.map((on) => `${on} preswitch || fail`),
    'all switch',
  ];
}

/**
 * The workflow: on a push to the branch (a YAML string, refused when the CI's filter or YAML would read it
 * otherwise), in the CI environment named after the {brand} one, one deploy at a time. GitHub's takes the key from the
 * environment's secret; GitLab's job, which `.gitlab-ci.yml` includes, runs in a pinned Alpine and takes it from a
 * File-type variable.
 */
export function workflowText(input: WorkflowInput): string {
  const { provider, environmentKey, branch, servers } = input;
  if (!PLAIN_BRANCH.test(branch) || branch.startsWith('-')) throw unsafeValue('branch');
  if (servers.length === 0) throw unsafeValue('servers');
  for (const route of servers) [route, ...route.hops].forEach(checkHost);
  const group = JSON.stringify(`${exe}-deploy-${environmentKey}`);
  if (provider === 'gitlab')
    return [
      workflowHeader(environmentKey),
      `${exe}-deploy-${environmentKey}:`,
      '  stage: deploy',
      `  image: ${GITLAB_IMAGE}`,
      `  environment: ${JSON.stringify(environmentKey)}`,
      `  resource_group: ${group}`,
      '  rules:',
      `    - if: '$CI_COMMIT_BRANCH == ${JSON.stringify(branch)}'`,
      '  script:',
      '    - |',
      ...jobShell(input).map((line) => `      ${line}`),
      '',
    ].join('\n');
  return [
    workflowHeader(environmentKey),
    `name: ${JSON.stringify(`${brand.name} deploy ${environmentKey}`)}`,
    'on:',
    '  push:',
    `    branches: [${JSON.stringify(branch)}]`,
    'concurrency:',
    `  group: ${group}`,
    '  cancel-in-progress: false',
    'jobs:',
    '  deploy:',
    '    runs-on: ubuntu-latest',
    `    environment: ${JSON.stringify(environmentKey)}`,
    '    steps:',
    '      - name: Deploy the pushed commit',
    '        env:',
    `          DEPLOY_KEY: \${{ secrets.${CI_VARIABLE} }}`,
    '        run: |',
    ...jobShell(input).map((line) => `          ${line}`),
    '',
  ].join('\n');
}
