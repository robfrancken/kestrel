import { brand } from '@suite/brand';
import { DEPLOY_CI_VARIABLE_PATTERN, SshCiKeyLineSchema } from '@suite/contracts';

import { shellQuote } from '#core/util/shell-quote';
import { UNIX_NAME, unsafeValue } from '../changes/templates';

// What push-to-deploy writes (deploy Phase 4 plan §3.6; DEPLOY-43, review focus 6), each rendered from checked values
// and refused (`unsafeValue`), never escaped, when one doesn't fit: the deploy user's key line, whose forced command
// runs only the environment's deploy script, and the workflow file the user commits. The key line's forced command
// and its comment name the same environment (review of #394): the contract's pattern alone would let them differ.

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

/** A host key file's line as `<type> <blob>`, or null for one the workflow can't pin as it is. */
export function hostKeyLine(text: string): string | null {
  const found = HOST_KEY.exec(text.trim());
  return found ? `${found[1]} ${found[2]}` : null;
}

/** The workflow file, relative to the Project folder. */
export const workflowPath = (environmentKey: string): string =>
  `.github/workflows/${exe}-deploy-${environmentKey}.yml`;

/** The workflow's first line, which tells {brand}'s file from anyone else's. */
export const workflowHeader = (environmentKey: string): string =>
  `# Written by ${brand.name} for push-to-deploy to ${environmentKey}. ${brand.name} replaces it; edit the recipe instead.`;

export interface WorkflowInput {
  environmentKey: string;
  branch: string;
  host: string;
  port: number;
  user: string;
  /** The Server's host keys, each `<type> <blob>`. */
  hostKeys: readonly string[];
}

/**
 * The GitHub Actions workflow: on a push to the branch (a YAML string, refused when GitHub's filter or YAML would read
 * it otherwise), in the GitHub environment named after the {brand} one, it writes the secret's key to the runner's
 * temporary folder, pins the Server's host keys, and sends the pushed commit's SHA to the forced command.
 */
export function workflowText(input: WorkflowInput): string {
  const { environmentKey, branch, host, port, user, hostKeys } = input;
  if (!PLAIN_BRANCH.test(branch) || branch.startsWith('-')) throw unsafeValue('branch');
  if (!(HOST_NAME.test(host) || (host.includes(':') && IPV6.test(host)))) throw unsafeValue('host');
  if (!UNIX_NAME.test(user)) throw unsafeValue('user');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw unsafeValue('port');
  if (hostKeys.length === 0 || !hostKeys.every((key) => hostKeyLine(key) === key))
    throw unsafeValue('hostKeys');
  const known = port === 22 ? host : `[${host}]:${port}`;
  const pinned = hostKeys.map((key) => shellQuote(`${known} ${key}`)).join(' ');
  return [
    workflowHeader(environmentKey),
    `name: ${JSON.stringify(`${brand.name} deploy ${environmentKey}`)}`,
    'on:',
    '  push:',
    `    branches: [${JSON.stringify(branch)}]`,
    'concurrency:',
    `  group: ${JSON.stringify(`${exe}-deploy-${environmentKey}`)}`,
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
    '          umask 077',
    `          printf '%s\\n' "$DEPLOY_KEY" > "$RUNNER_TEMP/deploy_key"`,
    `          printf '%s\\n' ${pinned} > "$RUNNER_TEMP/known_hosts"`,
    '          ssh -i "$RUNNER_TEMP/deploy_key" -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \\',
    `            -o UserKnownHostsFile="$RUNNER_TEMP/known_hosts" -p ${port} -- ${shellQuote(`${user}@${host}`)} "$GITHUB_SHA"`,
    '',
  ].join('\n');
}
