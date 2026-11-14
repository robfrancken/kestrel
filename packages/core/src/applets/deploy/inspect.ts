import {
  DEPLOY_CHECK_DETAIL_MAX_BYTES,
  DEPLOY_CHECK_IDS,
  isSuiteError,
  type DeployCheck,
  type DeployCheckId,
  type DeployCheckStatus,
  type DeployLock,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { redact } from '#core/server/logger';
import { abandoned } from './active';
import { recipeCommands } from './recipe';
import { framedLines } from '#core/servers/frame';
import { assign, newMarker, runRemote } from '#core/servers/remote';
import {
  deployGitDir,
  deployKeyFile,
  deployKeySsh,
  deployMetaDir,
  otherStrategy,
  SCRIPT_NEEDS_A_CLONE,
} from './runner/layout';
import type { ServerDeployState, ServerLock } from './runner/types';
import type { UsableTarget } from './targets';
import { cutUtf8 } from './text';

// deploy.inspect (deploy applet design §2.1 step 4, §3.8; DEPLOY-3): read-only checks on the Server, each with a fix.
// One probe script reports facts (versions, what is at the path, whether the repository answers *from the server*),
// and the runner's read of the metadata folder gives the lock and the live release. Nothing is written, no recipe line
// runs, and shared/.env is only tested for (`test -f`), never read. Details are the server's own text, redacted and
// capped; the core never logs them.

/** The probe's first line, so the deploy applet's tests can tell it apart. */
export const CHECKS_HEADER = '# deploy checks (read-only)';

const GIB = 1024 * 1024;

/** The probe: one `say <id> <fact> <text>` line per check, framed with `marker`. */
export function checksScript(target: UsableTarget, marker: string): string {
  const { recipe, settings } = target;
  const php = recipe.php === null ? 'php' : `php${recipe.php}`;
  return [
    CHECKS_HEADER,
    assign('M', marker),
    assign('P', settings.path),
    assign('META', deployMetaDir(settings.path, recipe.strategy)),
    assign('O', deployMetaDir(settings.path, otherStrategy(recipe.strategy))),
    assign('G', deployGitDir(settings.path)),
    assign('R', recipe.strategy === 'script' ? '' : (recipe.repository ?? '')),
    // git reaches the repository with the deploy key once there is one (deploy Phase 2 plan §3.6), as the fetch does.
    assign('K', deployKeyFile(deployMetaDir(settings.path, recipe.strategy))),
    assign('KS', deployKeySsh(deployKeyFile(deployMetaDir(settings.path, recipe.strategy)))),
    assign('S', recipe.strategy),
    assign('X', php),
    `say() { printf '\\036%s\\037%s\\037%s\\037%s\\n' "$M" "$1" "$2" "$(printf '%s' "$3" | tr -d '\\036\\037\\r\\n' | head -c 1000)"; }`,
    `have() { command -v "$1" >/dev/null 2>&1; }`,
    `nearest() { local d=$1; while [ ! -d "$d" ]; do d=$(dirname -- "$d"); done; printf '%s' "$d"; }`,
    `say bash ok "$BASH_VERSION"`,
    `if have git; then say git ok "$(git --version 2>&1 | head -n 1)"; else say git missing ''; fi`,
    `if [ -f "$K" ]; then GS=$KS; else GS='ssh -o BatchMode=yes'; fi`,
    `if [ -z "$R" ]; then say repository none ''`,
    `elif ! have git; then say repository nogit ''`,
    `elif GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="$GS" timeout 20 git ls-remote --heads "$R" >/dev/null 2>&1; then say repository ok ''`,
    `else say repository unreachable "$?"; fi`,
    `if [ -d "$P" ]; then if [ -w "$P" ]; then say path ok ''; else say path readonly ''; fi`,
    `elif [ -w "$(nearest "$P")" ]; then say path missing ''; else say path denied "$(nearest "$P")"; fi`,
    // A script's checkout must be a plain clone's top folder: its own .git folder holds the metadata folder (layout.ts).
    // A folder inside a bigger clone has no .git; git names the clone's top folder for the check's detail.
    `if [ "$S" = script ]; then if [ -d "$G" ] && [ ! -L "$G" ]; then say layout checkout ''`,
    `elif [ -L "$G" ]; then say layout gitlink ''`,
    `elif [ ! -d "$P" ]; then say layout nocheckout ''`,
    `elif [ ! -e "$G" ] && T=$(git -C "$P" rev-parse --show-toplevel 2>/dev/null); then say layout subfolder "$T"`,
    `else say layout nogit ''; fi`,
    `elif [ ! -e "$P" ]; then say layout fresh ''`,
    `elif [ -e "$P/current" ] && [ ! -L "$P/current" ]; then say layout realcurrent ''`,
    `elif [ -d "$P/releases" ] || [ -d "$META" ]; then say layout ok "$(find "$P/releases" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')"`,
    `elif [ -z "$(ls -A -- "$P" 2>/dev/null)" ]; then say layout fresh ''`,
    `else say layout foreign ''; fi`,
    // Before #173 a script deploy kept these in the path's own metadata folder, in the working tree: the other strategy's.
    'if [ "$S" = script ]; then f=; for n in lock runs history.jsonl; do if [ -e "$O/$n" ]; then f="$f, $n"; fi; done;' +
      ' [ -z "$f" ] || say leftovers found "${f#, }"; fi',
    `if [ "$S" = script ]; then E="$P/.env"; else E="$P/shared/.env"; fi`,
    `if [ -f "$E" ]; then say env ok ''; else say env missing ''; fi`,
    `if have "$X"; then say php ok "$("$X" -r 'echo PHP_VERSION;' 2>/dev/null)"; else say php missing ''; fi`,
    `if have composer; then say composer ok "$(COMPOSER_NO_INTERACTION=1 composer --version --no-ansi 2>/dev/null | head -n 1)"; else say composer missing ''; fi`,
    `if have curl; then say curl ok "$(curl --version 2>/dev/null | head -n 1)"; else say curl missing ''; fi`,
    `say disk ok "$(df -Pk -- "$(nearest "$P")" 2>/dev/null | awk 'NR==2 {print $4}')"`,
  ].join('\n');
}

const check = (
  id: DeployCheckId,
  status: DeployCheckStatus,
  detail: string,
  hint: string | null = null,
): DeployCheck => ({
  id,
  status,
  detail: cutUtf8(redact(detail) as string, DEPLOY_CHECK_DETAIL_MAX_BYTES),
  hint,
});

const notChecked = (id: DeployCheckId, why: string): DeployCheck => check(id, 'warn', `Not checked: ${why}`);

/**
 * The lock as the UI shows it: breakable once its process is gone, or a prepared deploy is abandoned (§3.7). A prepared
 * lock's process is always gone (the runner writes prepare's own PID, which exits once the plan is ready), so a prepared
 * deploy waiting for approval is breakable only once abandoned (review of #154). So is a Server's preswitch's, which
 * waits for the other Servers' (deploy Phase 2 plan §3.7): its lock stays unbreakable for a stage's timeout from when
 * the wait began, since breaking it would leave that Server out of a switch the others make (review of #279).
 */
export function lockView(lock: ServerLock, now: number, stageTimeoutMinutes: number): DeployLock {
  const waiting = lock.waiting === true && now - Date.parse(lock.since) < stageTimeoutMinutes * 60 * 1000;
  return {
    deployId: lock.deployId,
    by: lock.by,
    state: lock.state,
    since: lock.since,
    breakable: (!lock.alive && lock.state !== 'prepared' && !waiting) || abandoned(lock, now),
  };
}

/** The migration previews that run PHP on the server: Laravel's and Doctrine's (2.66.0). */
const PHP_PREVIEWS: ReadonlySet<string> = new Set(['laravel', 'doctrine']);

/** Whether a recipe line mentions a tool, so its absence fails rather than warns. */
const uses = (target: UsableTarget, tool: string): boolean =>
  recipeCommands(target.recipe).some((line) => line.includes(tool)) ||
  (tool === 'php' &&
    (target.recipe.php !== null || PHP_PREVIEWS.has(target.recipe.migrate?.preview ?? 'none')));

function probeChecks(target: UsableTarget, facts: Map<string, [string, string]>): DeployCheck[] {
  const { recipe, settings } = target;
  const releases = recipe.strategy === 'releases';
  const out: DeployCheck[] = [];
  const fact = (id: DeployCheckId, build: (code: string, text: string) => DeployCheck): void => {
    const found = facts.get(id);
    out.push(found ? build(...found) : notChecked(id, 'the server didn’t answer'));
  };
  fact('bash', (_code, text) => check('bash', 'ok', `GNU bash ${text}`));
  fact('git', (code, text) =>
    code === 'ok'
      ? check('git', 'ok', text)
      : check('git', releases ? 'fail' : 'warn', 'git is not installed', 'Install git on the server.'),
  );
  fact('repository', (code, text) => {
    if (code === 'ok') return check('repository', 'ok', `git ls-remote ${recipe.repository ?? ''} answered`);
    if (code === 'none')
      return releases
        ? check(
            'repository',
            'fail',
            'No repository to fetch from',
            'Set recipe.repository, or give the Project a git remote.',
          )
        : check('repository', 'ok', 'The script strategy fetches nothing');
    if (code === 'nogit') return check('repository', 'fail', 'Needs git', 'Install git on the server.');
    return check(
      'repository',
      'fail',
      `git ls-remote ${recipe.repository ?? ''} failed (exit ${text})`,
      'Give the server read access to the repository with a deploy key, and trust the git host’s key there.',
    );
  });
  fact('path', (code, text) => {
    if (code === 'ok') return check('path', 'ok', `${settings.path} is writable`);
    if (code === 'missing')
      return releases
        ? check('path', 'warn', `${settings.path} doesn’t exist yet`, 'The first deploy creates it.')
        : check('path', 'fail', `${settings.path} doesn’t exist`, 'Check out the app there first.');
    if (code === 'readonly')
      return check(
        'path',
        'fail',
        `${settings.path} isn’t writable`,
        'Give the Server’s user write access to it.',
      );
    return check(
      'path',
      'fail',
      `${settings.path} can’t be created in ${text}`,
      'Create it, owned by the Server’s user.',
    );
  });
  fact('layout', (code, text) => {
    switch (code) {
      case 'ok':
        return check('layout', 'ok', `releases/, shared/ and current (${text} releases)`);
      case 'fresh':
        return check(
          'layout',
          'warn',
          'No releases yet',
          'The first deploy creates releases/, shared/ and its metadata folder.',
        );
      case 'realcurrent':
        return check(
          'layout',
          'fail',
          'current is a folder, not a link to a release',
          'Deploys never move an existing site: move it aside first.',
        );
      case 'checkout': {
        const detail = `${settings.path} is the checkout the steps run in`;
        const leftovers = facts.get('leftovers')?.[1];
        if (leftovers === undefined) return check('layout', 'ok', detail);
        const earlier = deployMetaDir(settings.path, otherStrategy(recipe.strategy));
        return check(
          'layout',
          'warn',
          `${detail}, but ${earlier} still holds ${leftovers} from an earlier version`,
          `Deploys keep them in ${deployMetaDir(settings.path, recipe.strategy)} now: remove them from ${earlier} once no deploy runs.`,
        );
      }
      case 'gitlink':
        return check(
          'layout',
          'fail',
          `${settings.path}/.git is a symbolic link`,
          `${SCRIPT_NEEDS_A_CLONE}: clone the app there, with a .git folder of its own.`,
        );
      case 'subfolder':
        return check(
          'layout',
          'fail',
          `${settings.path} is inside the git clone at ${text}`,
          `${SCRIPT_NEEDS_A_CLONE}, so a folder inside one, such as a monorepo’s app, isn’t supported: deploy from a clone whose top folder is the app.`,
        );
      case 'nocheckout':
        return check('layout', 'fail', `${settings.path} has no checkout`, 'Check out the app there first.');
      case 'nogit':
        return check(
          'layout',
          'fail',
          `${settings.path} is not a git checkout`,
          `${SCRIPT_NEEDS_A_CLONE}: clone the app there.`,
        );
      default:
        return check(
          'layout',
          'fail',
          `${settings.path} holds files that aren’t a deploy layout`,
          'Use an empty folder, or move the files aside.',
        );
    }
  });
  fact('env', (code) => {
    const file = releases ? 'shared/.env' : '.env';
    return code === 'ok'
      ? check('env', 'ok', `${file} exists`)
      : check('env', 'warn', `${file} is missing`, `Create ${file} on the server with the app’s settings.`);
  });
  for (const [id, tool] of [
    ['php', recipe.php === null ? 'php' : `php${recipe.php}`],
    ['composer', 'composer'],
  ] as const)
    fact(id, (code, text) =>
      code === 'ok'
        ? check(id, 'ok', id === 'php' ? `${tool}: PHP ${text}` : text)
        : check(
            id,
            uses(target, id) ? 'fail' : 'warn',
            `${tool} is not installed`,
            `Install ${tool} on the server.`,
          ),
    );
  fact('curl', (code, text) =>
    code === 'ok'
      ? check('curl', 'ok', text)
      : check(
          'curl',
          recipe.healthCheck === null ? 'warn' : 'fail',
          'curl is not installed',
          'Install curl on the server: the health check needs it.',
        ),
  );
  fact('disk', (_code, text) => {
    const kib = Number(text);
    if (!Number.isFinite(kib) || text === '') return notChecked('disk', 'df gave no answer');
    const shown = `${(kib / GIB).toFixed(1)} GB free`;
    if (kib < GIB / 10)
      return check('disk', 'fail', shown, 'Free some space: a release needs room to build.');
    if (kib < GIB) return check('disk', 'warn', shown, 'Builds may run out of space.');
    return check('disk', 'ok', shown);
  });
  return out;
}

/**
 * The other strategy's lock at the path: it stops a deploy as this strategy's own does, but this strategy never breaks
 * it, so the check carries no `lock` to break.
 */
function otherLockCheck(target: UsableTarget, owner: ServerLock, now: number): DeployCheck {
  const where = `${deployMetaDir(target.settings.path, otherStrategy(target.recipe.strategy))}/lock`;
  const { by, state, since, breakable } = lockView(owner, now, target.recipe.timeoutMinutes);
  return check(
    'lock',
    'warn',
    `Held by ${by}: ${state} since ${since}, in ${where}`,
    breakable
      ? `That deploy looks abandoned, and deploys never break the other strategy’s lock: if nobody is deploying, remove ${where} on the server.`
      : 'Wait for that deploy to finish: it uses the other strategy, or an earlier version.',
  );
}

function stateChecks(target: UsableTarget, state: ServerDeployState | null, now: number): DeployCheck[] {
  if (state === null)
    return [
      notChecked('lock', 'the server didn’t answer'),
      notChecked('current', 'the server didn’t answer'),
    ];
  const lock = state.lock && lockView(state.lock, now, target.recipe.timeoutMinutes);
  return [
    lock
      ? {
          ...check(
            'lock',
            'warn',
            `Held by ${lock.by}: ${lock.state} since ${lock.since}`,
            lock.breakable
              ? 'That deploy looks abandoned: break the lock if nobody is deploying.'
              : 'Wait for that deploy to finish.',
          ),
          lock,
        }
      : state.otherLock
        ? otherLockCheck(target, state.otherLock, now)
        : check('lock', 'ok', 'No deploy holds the lock'),
    target.recipe.strategy === 'script'
      ? check('current', 'ok', 'The script strategy runs in place, with no current link')
      : state.current !== null
        ? check('current', 'ok', `current → releases/${state.current}`)
        : check('current', 'warn', 'No release is live yet'),
  ];
}

/** Every check in DEPLOY_CHECK_IDS' order. A Server that can't be reached fails `ssh`, and the rest aren't checked. */
export async function inspectTarget(
  target: UsableTarget,
  deps: {
    open: () => Promise<SshSession>;
    read: (session: SshSession) => Promise<ServerDeployState>;
    now: () => number;
    signal?: AbortSignal;
  },
): Promise<DeployCheck[]> {
  let session: SshSession;
  try {
    session = await deps.open();
  } catch (error) {
    if (isSuiteError(error) && error.code === 'CANCELLED') throw error;
    const message = isSuiteError(error) ? error.message : 'The SSH connection failed';
    return DEPLOY_CHECK_IDS.map((id) =>
      id === 'ssh'
        ? check('ssh', 'fail', message, 'Check the Server in Settings → Servers, then run the checks again.')
        : notChecked(id, 'no SSH connection'),
    );
  }
  try {
    const marker = newMarker();
    const facts = new Map<string, [string, string]>();
    try {
      const output = await runRemote(session, checksScript(target, marker), 'run the checks', {
        ...(deps.signal ? { signal: deps.signal } : {}),
      });
      for (const [id = '', code = '', text = ''] of framedLines(output, marker)) facts.set(id, [code, text]);
    } catch (error) {
      if (isSuiteError(error) && error.code === 'CANCELLED') throw error;
    }
    const state = await deps.read(session).catch((error: unknown) => {
      if (isSuiteError(error) && error.code === 'CANCELLED') throw error;
      return null;
    });
    const byId = new Map(
      [
        check('ssh', 'ok', `Connected to ${target.server.name}`),
        ...probeChecks(target, facts),
        ...stateChecks(target, state, deps.now()),
      ].map((c) => [c.id, c]),
    );
    return DEPLOY_CHECK_IDS.map((id) => byId.get(id) ?? notChecked(id, 'the server didn’t answer'));
  } finally {
    await session.close();
  }
}
