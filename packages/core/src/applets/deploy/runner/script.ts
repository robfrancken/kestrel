import {
  DEPLOY_ID_PATTERN,
  DEPLOY_PLAN_COMMITS_MAX,
  DeployCommandSchema,
  DeployCommitSchema,
  DeployPathSchema,
  DeployRefSchema,
  DeployReleaseIdSchema,
  DeploySharedPathSchema,
  isDeployRepository,
  type DeployMigratePreview,
} from '@suite/contracts';

import { checkMarker } from '#core/servers/frame';
import { MASK_PROGRAM } from '#core/servers/logs/scripts';
import { shellQuote } from '#core/util/shell-quote';
import {
  ABANDONED_AFTER_MINUTES,
  deployKeyFile,
  deployKeySsh,
  deployMetaDir,
  deployRunDir,
  otherStrategy,
  RUN_FOLDERS_KEPT,
  stageStrategy,
} from './layout';
import { DEPLOY_EVENT_LINE_MAX_BYTES } from './stream';
import type { ResolvedRecipe, StageInput, StageName, StageScript, StageUpload } from './types';

// The stage script builder (deploy applet design §3.4): one pure function from the run's values to the bash text that
// runs on the server. It is the named builder `suite/no-shell-string` asks for. Every value goes into a DEPLOY_*
// assignment as one shellQuote'd word (arrays as a list of them), JSON fragments are JSON.stringify'd before quoting,
// and numbers are checked integers. stage.sh, the static library after the assignments, only reads those variables
// inside double quotes, and passes recipe lines to `eval` in each step's own `bash -lc` as data: a line such as
// `'; rm -rf / #` stays that step's text. A migration preview's helper goes in through a quoted here-document.

const STAGE_LIBRARY = loadText('./stage.sh');
/** The `.env` parser (deploy Phase 2 plan §3.6): the stage's snapshot and the key editor's scripts both run it. */
export const ENV_KEYS_PROGRAM = loadText('./env-keys.awk');
/** The key editor's own functions on the server (env.ts). */
export const ENV_LIBRARY = loadText('./env.sh');
/** The deploy key's and the git host's functions on the server (repo-key.ts). */
export const REPO_KEY_LIBRARY = loadText('./repo-key.sh');
/** The here-document terminator around a preview's helper; no helper may contain it as a line. */
const PRETEND_END = 'DEPLOY_PRETEND_END';

type PreviewKind = Exclude<DeployMigratePreview, 'none'>;
type Preview = { runtime: 'php' | 'node' | 'ruby'; text: string };
type Helper =
  | '../php/preview-event.php'
  | '../php/pretend.php'
  | '../php/doctrine.php'
  | '../node/prisma.mjs'
  | '../ruby/rails.rb';

function loadText(path: './stage.sh' | './env-keys.awk' | './env.sh' | './repo-key.sh' | Helper): string {
  // Bundled as text through Vite's `?raw`, like the code applet's PHP loader.
  const files = {
    ...import.meta.glob<string>(['./stage.sh', './env-keys.awk', './env.sh', './repo-key.sh'], {
      eager: true,
      query: '?raw',
      import: 'default',
    }),
    ...import.meta.glob<string>(['../php/*.php', '../node/*.mjs', '../ruby/*.rb'], {
      eager: true,
      query: '?raw',
      import: 'default',
    }),
  };
  const text = files[path];
  if (text === undefined) throw new Error(`${path} is missing from the bundle`);
  return text;
}

/** A PHP preview after the shared start that gives it its event: one script, whose first line is the start's `<?php`. */
const phpPreview = (helper: Helper): string =>
  `${loadText('../php/preview-event.php').trimEnd()}\n\n${loadText(helper).replace(/^<\?php\s*\n/, '')}`;

/**
 * Each migration preview (deploy applet design §3.5; 2.66.0): the helper the prepare stage writes into the run folder
 * and pipes to its runtime in the new release, which prints one `migrations` event. Laravel's pretend mode, Doctrine's
 * dry run (a Symfony app), Prisma's own migration files and Rails' recorded statements (2.81.0).
 */
const PREVIEWS: Readonly<Record<PreviewKind, Preview>> = {
  laravel: { runtime: 'php', text: phpPreview('../php/pretend.php') },
  doctrine: { runtime: 'php', text: phpPreview('../php/doctrine.php') },
  prisma: { runtime: 'node', text: loadText('../node/prisma.mjs') },
  rails: { runtime: 'ruby', text: loadText('../ruby/rails.rb') },
};

/** A preview kind's helper as the stage runs it: its runtime and the script piped to it. */
export const previewHelper = (kind: PreviewKind): Preview => PREVIEWS[kind];

/** The line of Rails' helper that the core writes the migrate command's environment into. */
const RAILS_ENV_LINE = 'RAILS_ENV_FROM_MIGRATE = nil';

/**
 * RAILS_ENV, else RACK_ENV, as the migrate command sets it: before it (`RAILS_ENV=production bin/rails db:migrate`) or
 * after it, as rake takes it. Null when it sets neither, or sets one to anything but a plain name.
 */
export function railsEnvOf(run: string): string | null {
  for (const name of ['RAILS_ENV', 'RACK_ENV']) {
    const found = new RegExp(`(?:^|\\s)${name}=(['"]?)([A-Za-z0-9_-]{1,64})\\1(?=[\\s;&|]|$)`).exec(run);
    if (found?.[2] !== undefined) return found[2];
  }
  return null;
}

/**
 * The script the stage pipes to the preview's runtime: the helper, and for Rails' the migrate command's environment
 * written in, so the preview boots the app the migrate step will.
 */
export function previewScript(kind: PreviewKind, run: string): string {
  const { text } = previewHelper(kind);
  const environment = kind === 'rails' ? railsEnvOf(run) : null;
  return environment === null
    ? text
    : text.replace(RAILS_ENV_LINE, `RAILS_ENV_FROM_MIGRATE = '${environment}'`);
}

/** An upload's size as a stage takes it: far above the core's own bound, below what bash's integers hold. */
const UPLOAD_BYTES_MAX = 2 ** 40;

function integer(value: number, min: number, max: number, what: string): string {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${what} must be ${min}–${max}`);
  return String(value);
}

const assign = (name: string, value: string): string => `${name}=${shellQuote(value)}`;
const assignList = (name: string, values: readonly string[]): string =>
  `${name}=(${values.map((value) => shellQuote(value)).join(' ')})`;

/** JSON members without the braces, for the lines stage.sh completes on the server. */
const jsonMembers = (members: Record<string, string>): string => JSON.stringify(members).slice(1, -1);

/** `host:port:127.0.0.1` for curl --resolve, so the check reaches this server's own web server. */
function healthResolve(url: string): string {
  const parsed = new URL(url);
  const port = parsed.port !== '' ? parsed.port : parsed.protocol === 'https:' ? '443' : '80';
  return `${parsed.hostname}:${port}:127.0.0.1`;
}

/** The stages that go on with a prepared release: activate, or preswitch then switch on several Servers (§3.7). */
const CONTINUES_PREPARE: readonly StageName[] = ['activate', 'preswitch', 'switch'];

/** Switches only to a release that isn't live yet: a rollback, and a switch run again after a hard kill (review of #279). */
const NOT_LIVE_YET =
  '[ "$DEPLOY_RELEASE_ID" != "$DEPLOY_PREVIOUS_ID" ] || deploy_fail "Release $DEPLOY_RELEASE_ID is already live."';

/** The recipe's migrations, as this Server runs them: none on a Server that isn't the migrate one. */
const migrations = (input: StageInput) => (input.migrate === false ? null : input.recipe.migrate);

const lists = (list: string, variable: string): string =>
  `deploy_run_list ${list} \${${variable}[@]+"\${${variable}[@]}"}`;

/** Migrate and the before-switch lines. */
const beforeSwitchOf = (input: StageInput): string[] => [
  ...(migrations(input) === null ? [] : ['deploy_run migrate "$DEPLOY_MIGRATE"']),
  lists('beforeSwitch', 'DEPLOY_BEFORE_SWITCH'),
];

/** From the switch on. A release that stays live after its health check records its .env keys (§3.6 of Phase 2). */
const FROM_SWITCH = [
  'deploy_switch',
  lists('afterSwitch', 'DEPLOY_AFTER_SWITCH'),
  'deploy_health',
  'deploy_env_snapshot',
  'deploy_prune',
  'deploy_unlock',
];

interface StagePreview {
  kind: PreviewKind;
  run: string; // the migrate command
}

/** The recipe's preview, when it has one and runs its migrations here. */
const previewOf = (input: StageInput): StagePreview | null => {
  const migrate = migrations(input);
  return migrate === null || migrate.preview === 'none' ? null : { kind: migrate.preview, run: migrate.run };
};

const runtimeOf = (preview: StagePreview | null): string =>
  preview === null ? '' : previewHelper(preview.kind).runtime;

/** Writes the preview's helper into the run folder, through a quoted here-document. */
function writePretend({ kind, run }: StagePreview): string[] {
  const text = previewScript(kind, run);
  if (text.split('\n').some((line) => line.trim() === PRETEND_END))
    throw new Error(`The ${kind} preview contains its here-document terminator`);
  return [`cat > "$DEPLOY_RUN/pretend" <<'${PRETEND_END}'`, text.trimEnd(), PRETEND_END];
}

/** Activate's steps, in the three parts that preswitch and switch share without copying them: the prepared release. */
const RESUME = [
  'deploy_resume_lock',
  'DEPLOY_RELEASE="$DEPLOY_PATH/releases/$DEPLOY_RELEASE_ID"',
  'DEPLOY_WORKDIR=$DEPLOY_RELEASE',
  'export DEPLOY_RELEASE DEPLOY_WORKDIR',
  '[ -d "$DEPLOY_RELEASE" ] || deploy_fail "Release $DEPLOY_RELEASE_ID is not on this server."',
  'deploy_set_previous',
  'deploy_link_php',
];

function body(input: StageInput): string[] {
  const preview = previewOf(input);
  const beforeSwitch = beforeSwitchOf(input);
  const fromSwitch = FROM_SWITCH;
  switch (input.stage) {
    case 'prepare': {
      // The upload source unpacks the archive the core sent in place of fetch and checkout (deploy Phase 2 plan PR 18).
      const source = input.upload === undefined ? ['deploy_fetch', 'deploy_checkout'] : ['deploy_unpack'];
      const lines = ['deploy_lock preparing', ...source, 'deploy_shared'];
      lines.push(lists('build', 'DEPLOY_BUILD'));
      if (preview !== null) lines.push(...writePretend(preview), 'deploy_pretend');
      return [...lines, 'DEPLOY_KEEP_LOCK=true'];
    }
    case 'activate':
      return [...RESUME, ...beforeSwitch, ...fromSwitch];
    case 'preswitch':
      // Keeps the lock, `activating`, for the switch stage the core starts once every Server got here.
      return [...RESUME, ...beforeSwitch, 'DEPLOY_KEEP_LOCK=true'];
    case 'switch':
      return [...RESUME, NOT_LIVE_YET, ...fromSwitch];
    case 'rollback':
      return [
        'deploy_lock activating',
        'DEPLOY_COMMIT=$(deploy_meta_field "$DEPLOY_META/releases/$DEPLOY_RELEASE_ID.json" sha)',
        'DEPLOY_RELEASE="$DEPLOY_PATH/releases/$DEPLOY_RELEASE_ID"',
        'DEPLOY_WORKDIR=$DEPLOY_RELEASE',
        'export DEPLOY_COMMIT DEPLOY_RELEASE DEPLOY_WORKDIR',
        'deploy_set_previous',
        NOT_LIVE_YET,
        'deploy_link_php',
        'deploy_switch',
        lists('afterSwitch', 'DEPLOY_AFTER_SWITCH'),
        'deploy_health',
        'deploy_env_snapshot',
        'deploy_unlock',
      ];
    case 'script':
      return ['deploy_lock activating', 'deploy_link_php', lists('steps', 'DEPLOY_STEPS'), 'deploy_unlock'];
  }
}

const valid = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown): boolean =>
  schema.safeParse(value).success;

/**
 * The contract's rules again, here where the values meet bash: quoting already keeps them data, and these keep git
 * from reading a ref as an option and `rm -rf` in the shared step inside the release.
 */
function check(input: StageInput): void {
  const { recipe } = input;
  checkMarker(input.marker, 'A stage marker');
  // The id also names the run folder and the header comment, so it must be one plain path segment.
  if (!DEPLOY_ID_PATTERN.test(input.deployId)) throw new Error('A deploy id is one path segment');
  if (!valid(DeployPathSchema, input.path)) throw new Error('A deploy path is absolute and plain');
  // Where the metadata folder goes depends on the strategy, and the runner finds a run folder again by its stage.
  if (input.strategy !== stageStrategy(input.stage))
    throw new Error(`The ${input.stage} stage doesn't belong to the ${input.strategy} strategy`);
  // Several Servers run these at once: a Server that migrated by default would migrate on every Server (review of #279).
  if ((input.stage === 'preswitch' || input.stage === 'switch') && input.migrate === undefined)
    throw new Error(`The ${input.stage} stage needs to know whether this Server migrates`);
  if (!valid(DeployRefSchema, input.branch)) throw new Error('Not a branch name');
  const ref = input.stage === 'rollback' ? DeployReleaseIdSchema : DeployRefSchema;
  if (!valid(ref, input.ref)) throw new Error('Not a ref');
  // Only branches and tags are deployed: never a code host's other refs (refs/pull/*), which nobody merged.
  if (/^refs\//.test(input.ref) && !/^refs\/(?:heads|tags)\//.test(input.ref))
    throw new Error('Not a ref: only branches, tags and commits deploy');
  if (input.releaseId !== null && !valid(DeployReleaseIdSchema, input.releaseId))
    throw new Error('Not a release id');
  if (input.sha !== null && !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(input.sha))
    throw new Error('Not a full SHA');
  if (!isDeployRepository(recipe.repository)) throw new Error('Not a repository the server can fetch');
  if (recipe.php !== null && !/^\d+\.\d+$/.test(recipe.php)) throw new Error('Not a PHP version');
  if (!recipe.shared.every((path) => valid(DeploySharedPathSchema, path)))
    throw new Error('A shared path leaves the release');
  const lines = [...recipe.build, ...recipe.beforeSwitch, ...recipe.afterSwitch, ...recipe.steps];
  if (recipe.migrate !== null) lines.push(recipe.migrate.run);
  if (!lines.every((line) => valid(DeployCommandSchema, line)))
    throw new Error('A command line is not one line of text');
  if (input.upload !== undefined) checkUpload(input, input.upload);
}

/**
 * The upload source (deploy Phase 2 plan PR 18) unpacks into a new release, so only a releases prepare takes one
 * (`upload` needs the releases strategy), of the full SHA it archived, with that commit's list as the plan shows it.
 */
function checkUpload(input: StageInput, upload: StageUpload): void {
  if (input.stage !== 'prepare') throw new Error(`The ${input.stage} stage takes no upload`);
  if (input.sha === null) throw new Error('An upload names the full SHA it archived');
  const { commit, commits, more } = upload.commits;
  if (!valid(DeployCommitSchema, commit) || commit.sha !== input.sha)
    throw new Error('An upload’s commits name another commit');
  if (commits.length > DEPLOY_PLAN_COMMITS_MAX || !commits.every((c) => valid(DeployCommitSchema, c)))
    throw new Error('An upload’s commits are not a plan’s');
  if (!Number.isInteger(more) || more < 0)
    throw new Error('An upload’s count of other commits is not a count');
  if (!Number.isInteger(upload.bytes) || upload.bytes < 1 || upload.bytes > UPLOAD_BYTES_MAX)
    throw new Error('An upload’s size is a positive number of bytes');
  if (!/^[0-9a-f]{64}$/.test(upload.sha256)) throw new Error('An upload’s SHA-256 is 64 hex characters');
}

/** The DEPLOY_* assignments a stage starts with, one per line, each `NAME=<value>`. */
function assignmentsOf(input: StageInput): string[] {
  const { recipe } = input;
  const metaDir = deployMetaDir(input.path, input.strategy);
  const continues = CONTINUES_PREPARE.includes(input.stage);
  const releaseId = continues || input.stage === 'rollback' ? (input.releaseId ?? '') : '';
  if ((continues || input.stage === 'rollback') && releaseId === '')
    throw new Error(`The ${input.stage} stage needs a release`);
  const health = recipe.healthCheck;
  const kind = input.stage === 'rollback' ? 'rollback' : 'deploy';
  return [
    assign('DEPLOY_STAGE', input.stage),
    assign('DEPLOY_ID', input.deployId),
    assign('DEPLOY_MARKER', input.marker),
    assign('DEPLOY_PATH', input.path),
    assign('DEPLOY_META', metaDir),
    assign('DEPLOY_OTHER_META', deployMetaDir(input.path, otherStrategy(input.strategy))),
    assign('DEPLOY_ENVIRONMENT', input.environmentKey),
    assign('DEPLOY_BRANCH', input.branch),
    assign('DEPLOY_REF', input.ref),
    assign('DEPLOY_REPOSITORY', recipe.repository),
    assign('DEPLOY_COMMIT', continues || input.upload !== undefined ? (input.sha ?? '') : ''),
    assign('DEPLOY_RELEASE_ID', releaseId),
    assign('DEPLOY_PHP', recipe.php ?? ''),
    assign('DEPLOY_MIGRATE', migrations(input)?.run ?? ''),
    // The runtime the preview's helper is piped to; none without a preview.
    assign('DEPLOY_PRETEND_RUNTIME', runtimeOf(previewOf(input))),
    assign('DEPLOY_MASK_PROGRAM', MASK_PROGRAM),
    assign('DEPLOY_ENV_KEYS_PROGRAM', ENV_KEYS_PROGRAM),
    assign('DEPLOY_KEY_SSH', deployKeySsh(deployKeyFile(metaDir))),
    assign('DEPLOY_BY_JSON', JSON.stringify(input.by)),
    assign('DEPLOY_META_HEAD', jsonMembers({ branch: input.branch, deployId: input.deployId, by: input.by })),
    assign(
      'DEPLOY_HISTORY_HEAD',
      jsonMembers({
        deployId: input.deployId,
        kind,
        branch: input.branch,
        by: input.by,
        startedAt: input.startedAt,
      }),
    ),
    assign('DEPLOY_HEALTH_URL', health?.url ?? ''),
    assign('DEPLOY_HEALTH_RESOLVE', health === null ? '' : healthResolve(health.url)),
    `DEPLOY_HEALTH_EXPECT=${integer(health?.expectStatus ?? 200, 100, 599, 'expectStatus')}`,
    `DEPLOY_HEALTH_TIMEOUT=${integer(health?.timeoutSeconds ?? 30, 1, 300, 'timeoutSeconds')}`,
    `DEPLOY_TIMEOUT_MINUTES=${integer(recipe.timeoutMinutes, 1, 240, 'timeoutMinutes')}`,
    `DEPLOY_KEEP_RELEASES=${integer(recipe.keepReleases, 2, 50, 'keepReleases')}`,
    // A Server that runs no migrations records none in its release (review of #279).
    `DEPLOY_MIGRATION_COUNT=${migrations(input) === null ? 0 : integer(input.migrationCount, 0, 100_000, 'migrationCount')}`,
    `DEPLOY_RUNS_KEPT=${RUN_FOLDERS_KEPT}`,
    `DEPLOY_EVENT_MAX_BYTES=${DEPLOY_EVENT_LINE_MAX_BYTES}`,
    `DEPLOY_ABANDONED_MINUTES=${ABANDONED_AFTER_MINUTES}`,
    assignList('DEPLOY_SHARED_PATHS', recipe.shared),
    assignList('DEPLOY_BUILD', recipe.build),
    assignList('DEPLOY_BEFORE_SWITCH', recipe.beforeSwitch),
    assignList('DEPLOY_AFTER_SWITCH', recipe.afterSwitch),
    assignList('DEPLOY_STEPS', recipe.steps),
    ...(input.upload === undefined
      ? []
      : [
          `DEPLOY_UPLOAD_BYTES=${input.upload.bytes}`,
          assign('DEPLOY_UPLOAD_SHA256', input.upload.sha256),
          // The `commits` event the stage prints as is: JSON on one line, its control characters escaped.
          assign('DEPLOY_UPLOAD_COMMITS', JSON.stringify({ type: 'commits', ...input.upload.commits })),
        ]),
  ];
}

/** The stage's bash script. Pure: the same input gives the same text. */
export function buildStageScript(input: StageInput): StageScript {
  check(input);
  const metaDir = deployMetaDir(input.path, input.strategy);
  const runDir = deployRunDir(input.path, input.strategy, input.deployId);
  const text = [
    '#!/usr/bin/env bash',
    `# deploy ${input.deployId}, stage ${input.stage}: written by the deploy applet, run detached on this server.`,
    ...assignmentsOf(input),
    STAGE_LIBRARY.trimEnd(),
    ...body(input),
    'DEPLOY_DONE=true',
    '',
  ].join('\n');
  return {
    stage: input.stage,
    deployId: input.deployId,
    runDir,
    path: input.path,
    metaDir,
    marker: input.marker,
    text,
  };
}

// ── Push-to-deploy (deploy Phase 4 plan §3.6; DEPLOY-43, review focus 6) ──────────────────────────────────────────

const HEX = '[0123456789abcdef]';
const DIGIT = '[0123456789]';

/**
 * The forced command's own part: start the deploy detached into the run's log, follow the log until the deploy ends,
 * and exit 0 only when it succeeded. The detached run skips it. `stage` names the stage's pid and status files. A
 * staged run (several Servers) has one log for all its stages, so each follows it from where it ends now, and clears
 * what a stage of the same name left there.
 */
function ciFollow(stage: string, staged: boolean): string[] {
  const file = (kind: 'pid' | 'status') => `"$DEPLOY_CI_RUN/${stage}.${kind}"`;
  return [
    'if [ "${1-}" != detached ]; then',
    '  DEPLOY_CI_RUN="$DEPLOY_META/runs/$DEPLOY_ID"',
    '  mkdir -p -- "$DEPLOY_CI_RUN" && chmod 700 "$DEPLOY_META" "$DEPLOY_CI_RUN" || exit 1',
    '  (umask 077 && : >> "$DEPLOY_CI_RUN/log") || exit 1',
    ...(staged
      ? [
          '  DEPLOY_CI_FROM=$(( $(wc -c < "$DEPLOY_CI_RUN/log") + 1 ))',
          `  rm -f -- ${file('pid')} ${file('status')}`,
        ]
      : []),
    '  (setsid nohup bash "$0" detached "$DEPLOY_ID" </dev/null >>"$DEPLOY_CI_RUN/log" 2>&1 &)',
    `  for _ in $(seq 50); do [ -s ${file('pid')} ] && break; sleep 0.1; done`,
    `  DEPLOY_CI_PID=$(head -n 1 -- ${file('pid')} 2>/dev/null)`,
    "  [[ $DEPLOY_CI_PID =~ ^[0123456789]+$ ]] || { printf '%s\\n' 'The deploy did not start.' >&2; exit 1; }",
    staged
      ? '  tail -c "+$DEPLOY_CI_FROM" --pid="$DEPLOY_CI_PID" -f -- "$DEPLOY_CI_RUN/log"'
      : '  tail -n +1 --pid="$DEPLOY_CI_PID" -f -- "$DEPLOY_CI_RUN/log"',
    `  grep -q '"result":"ok"' -- ${file('status')} 2>/dev/null`,
    '  exit',
    'fi',
  ];
}

/** What the push-to-deploy script is rendered from: one environment's resolved recipe, releases strategy, fetched. */
export interface CiScriptInput {
  path: string;
  environmentKey: string;
  branch: string;
  recipe: ResolvedRecipe;
}

/** The stage the CI's scripts render their assignments from, checked as every stage is. */
function ciStage(input: CiScriptInput, migrate?: boolean): StageInput {
  const stage: StageInput = {
    stage: 'prepare',
    deployId: 'ci',
    marker: '0'.repeat(32),
    path: input.path,
    strategy: 'releases',
    recipe: input.recipe,
    environmentKey: input.environmentKey,
    branch: input.branch,
    ref: input.branch,
    releaseId: null,
    sha: null,
    by: 'ci',
    startedAt: '',
    migrationCount: 0,
    ...(migrate === undefined ? {} : { migrate }),
  };
  check(stage);
  return stage;
}

/** The stage's assignments with the CI's runtime lines in place of the named ones ('' leaves one out). */
const ciAssignments = (stage: StageInput, runtime: Record<string, string>): string[] =>
  assignmentsOf(stage)
    .map((line) => runtime[line.slice(0, line.indexOf('='))] ?? line)
    .filter((line) => line !== '');

/** A new run's id, from the clock and the SHA, or the detached run's, from its arguments. */
const CI_RUN_ID =
  `if [ "\${1-}" = detached ] && [[ \${2-} =~ ^ci-${DIGIT}{8}-${DIGIT}{6}-${HEX}{12}$ ]]; then DEPLOY_ID=$2; ` +
  'else DEPLOY_ID="ci-$(date -u +%Y%m%d-%H%M%S)-${DEPLOY_SHA:0:12}"; fi';
const CI_MARKER = "DEPLOY_MARKER=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \\n')";
const ciMetaHead = (branch: string) =>
  `DEPLOY_META_HEAD=${shellQuote(`"branch":${branch},"deployId":"`)}"$DEPLOY_ID"'","by":"ci"'`;
const ciHistoryHead = (branch: string, startedAt: string) =>
  `DEPLOY_HISTORY_HEAD='"deployId":"'"$DEPLOY_ID"` +
  `${shellQuote(`","kind":"deploy","branch":${branch},"by":"ci","startedAt":"`)}` +
  `"${startedAt}"'"'`;
/** Some branch or tag holding the commit isn't enough: it must be on the recipe's branch. */
const ON_BRANCH =
  'deploy_git merge-base --is-ancestor "$DEPLOY_COMMIT" "refs/heads/$DEPLOY_BRANCH" || ' +
  '{ deploy_say "$DEPLOY_COMMIT is not on $DEPLOY_BRANCH: nothing deployed."; exit 2; }';
const FETCHED = ['deploy_lock preparing', 'deploy_fetch', ON_BRANCH, 'deploy_checkout', 'deploy_shared'];

/**
 * The CI key's forced command: the commit comes only from $SSH_ORIGINAL_COMMAND, which must be one full lowercase SHA
 * (written out, not a range, so no locale widens it), else it exits 2 before anything runs. Then the same library a
 * deploy from the app runs, as one stage under the same lock: fetch, the commit on the recipe's branch (exit 2 if
 * not), checkout, shared, build, migrate, switch, health. The run's id, marker and start come from the SHA and the
 * clock; its history and release say "by":"ci". Pure: the same recipe gives the same text, so the core can tell the
 * installed script from a stale one.
 *
 * The deploy runs detached from the SSH channel, as a stage from the app does (review of #411): the forced command
 * starts the same script again under setsid nohup, with `detached` and the run's id as its arguments (sshd passes a
 * forced command none), its output appended to the run's log, and follows that log until it ends. A cancelled workflow
 * or a runner's timeout stops only the follow; the deploy finishes and frees the lock. The forced command exits 0 only
 * when the deploy succeeded. With a migration preview, its helper counts the pending migrations into the run folder,
 * never into the CI's log, so the release records how many ran and a rollback from it warns.
 */
export function buildCiScript(input: CiScriptInput): string {
  const stage = ciStage(input);
  const branch = JSON.stringify(input.branch);
  const assignments = ciAssignments(stage, {
    DEPLOY_STAGE: assign('DEPLOY_STAGE', 'ci'),
    DEPLOY_ID: CI_RUN_ID,
    DEPLOY_MARKER: CI_MARKER,
    DEPLOY_REF: 'DEPLOY_REF=$DEPLOY_SHA',
    DEPLOY_META_HEAD: ciMetaHead(branch),
    DEPLOY_HISTORY_HEAD: ciHistoryHead(branch, '$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)'),
  });
  const preview = previewOf(stage);
  const counted = preview === null ? [] : [...writePretend(preview), 'deploy_count_pending'];
  const body = [
    ...FETCHED,
    lists('build', 'DEPLOY_BUILD'),
    // Built: the release stays, as a prepared one does, whatever happens from the switch on.
    "DEPLOY_NEW_RELEASE=''",
    'deploy_write_owner activating',
    'deploy_link_php',
    ...counted,
    ...beforeSwitchOf(stage),
    ...FROM_SWITCH,
  ];
  return [
    '#!/usr/bin/env bash',
    `# push-to-deploy to ${input.environmentKey}: written by the deploy applet from the approved recipe.`,
    'DEPLOY_SHA=${SSH_ORIGINAL_COMMAND-}',
    `if ! [[ $DEPLOY_SHA =~ ^(${HEX}{40}|${HEX}{64})$ ]]; then`,
    "  printf '%s\\n' 'Push-to-deploy takes one full commit SHA, and nothing else.' >&2",
    '  exit 2',
    'fi',
    ...assignments,
    ...ciFollow('ci', false),
    STAGE_LIBRARY.trimEnd(),
    ...body,
    'DEPLOY_DONE=true',
    '',
  ].join('\n');
}

/** The stages a staged push-to-deploy script takes (brief 2026-11-14, B3), after the SHA. */
export const CI_STAGES = ['prepare', 'preswitch', 'switch', 'abort'] as const;

/** The migrations the migrate Server's preswitch counted, for its switch to record in the release. */
const CI_MIGRATIONS = '"$DEPLOY_RUN/ci-migrations"';

/**
 * The CI key's forced command on one of several Servers (brief 2026-11-14, B3; 2.69.0): $SSH_ORIGINAL_COMMAND must be
 * exactly `<40-hex sha> <stage>`, the stage one of CI_STAGES, else it exits 2 before anything runs. The CI runs every
 * Server's prepare, then every preswitch, then every switch, as the app's coordinated switch does (deploy Phase 2 plan
 * §3.7), and `abort` on every Server when one failed before any switch.
 *
 * - prepare starts the run under the lock: fetch, the commit on the recipe's branch, checkout, shared and build. It
 *   leaves the lock `prepared`, naming the run and its release.
 * - preswitch, switch and abort continue the run this commit's prepare left in the lock, and only that one: its id
 *   ends with the SHA's first 12 characters and its release with the first 7. A preswitch goes on only from a
 *   prepare that ended. It counts the pending migrations and runs them on the migrate Server only (`migrate`), then
 *   the before-switch lines. The switch checks the preswitch ended ok (the library's own check), then switches,
 *   checks health and records the count in the release.
 * - abort removes the run's release, never the live one, and frees its lock, as the app's cleanup does. It refuses
 *   while a stage of the run is still running, and does nothing for a commit with nothing prepared.
 *
 * Each stage but abort runs detached and is followed, as buildCiScript's run is, in the run's one log. The history's
 * start comes from the run's id, so every stage writes the same.
 */
export function buildCiStageScript(input: CiScriptInput & { migrate: boolean }): string {
  const stage = ciStage(input, input.migrate);
  const branch = JSON.stringify(input.branch);
  const assignments = ciAssignments(stage, {
    DEPLOY_STAGE: 'DEPLOY_STAGE=$DEPLOY_CI_STAGE',
    DEPLOY_ID: '',
    DEPLOY_MARKER: CI_MARKER,
    DEPLOY_REF: 'DEPLOY_REF=$DEPLOY_SHA',
    DEPLOY_COMMIT: `if [ "$DEPLOY_STAGE" = prepare ]; then DEPLOY_COMMIT=''; else DEPLOY_COMMIT=$DEPLOY_SHA; fi`,
    DEPLOY_RELEASE_ID: '',
    DEPLOY_META_HEAD: '',
    DEPLOY_HISTORY_HEAD: '',
  });
  const fieldOf = (key: string) =>
    `$(sed -n 's/.*"${key}":"\\([^"]*\\)".*/\\1/p' -- "$DEPLOY_META/lock/owner.json" 2>/dev/null | head -n 1)`;
  const pid = `$(sed -n 's/.*"pid":\\(${DIGIT}*\\).*/\\1/p' -- "$DEPLOY_META/lock/owner.json" 2>/dev/null | head -n 1)`;
  const refuse = (message: string, code: number) =>
    `{ printf '%s\\n' ${shellQuote(message)}${code === 0 ? '' : ' >&2'}; exit ${code}; }`;
  const preview = previewOf(stage);
  const counted =
    preview === null
      ? []
      : [
          ...writePretend(preview),
          'deploy_count_pending',
          `printf '%s\\n' "$DEPLOY_MIGRATION_COUNT" > ${CI_MIGRATIONS}`,
        ];
  return [
    '#!/usr/bin/env bash',
    `# push-to-deploy to ${input.environmentKey} on one of several Servers: written by the deploy applet from the approved recipe.`,
    `if ! [[ \${SSH_ORIGINAL_COMMAND-} =~ ^(${HEX}{40})\\ (${CI_STAGES.join('|')})$ ]]; then`,
    "  printf '%s\\n' 'Push-to-deploy takes one full commit SHA and a stage (prepare, preswitch, switch or abort), and nothing else.' >&2",
    '  exit 2',
    'fi',
    'DEPLOY_SHA=${BASH_REMATCH[1]}',
    'DEPLOY_CI_STAGE=${BASH_REMATCH[2]}',
    ...assignments,
    // The run this commit's prepare started on this Server, from the lock it left: its id and its release.
    'if [ "$DEPLOY_STAGE" = prepare ]; then',
    `  ${CI_RUN_ID}`,
    "  DEPLOY_RELEASE_ID=''",
    'else',
    `  DEPLOY_ID=${fieldOf('deployId')}`,
    `  DEPLOY_RELEASE_ID=${fieldOf('releaseId')}`,
    `  if ! [[ $DEPLOY_ID =~ ^ci-${DIGIT}{8}-${DIGIT}{6}-\${DEPLOY_SHA:0:12}$ ]] ||`,
    `    ! [[ $DEPLOY_RELEASE_ID =~ ^${DIGIT}{8}-${DIGIT}{6}-\${DEPLOY_SHA:0:7}$ ]]; then`,
    `    [ "$DEPLOY_STAGE" != abort ] || ${refuse('Nothing of this commit is prepared on this server.', 0)}`,
    `    ${refuse('No deploy of this commit is prepared on this server.', 1)}`,
    '  fi',
    `  if [ "$DEPLOY_STAGE" = preswitch ] && [ "${fieldOf('state')}" != prepared ]; then`,
    `    ${refuse('This commit’s prepare has not ended on this server.', 1)}`,
    '  fi',
    'fi',
    ciMetaHead(branch),
    ciHistoryHead(
      branch,
      '${DEPLOY_ID:3:4}-${DEPLOY_ID:7:2}-${DEPLOY_ID:9:2}T${DEPLOY_ID:12:2}:${DEPLOY_ID:14:2}:${DEPLOY_ID:16:2}.000Z',
    ),
    'if [ "$DEPLOY_STAGE" = abort ]; then',
    `  if kill -0 "${pid}" 2>/dev/null; then`,
    `    ${refuse('A stage of this deploy is still running on this server, so nothing was removed.', 1)}`,
    '  fi',
    '  if [ "$(readlink -- "$DEPLOY_PATH/current" 2>/dev/null)" != "releases/$DEPLOY_RELEASE_ID" ]; then',
    '    rm -rf -- "$DEPLOY_PATH/releases/$DEPLOY_RELEASE_ID" "$DEPLOY_META/releases/$DEPLOY_RELEASE_ID.json" \\',
    '      "$DEPLOY_META/env/$DEPLOY_RELEASE_ID.keys"',
    '  fi',
    '  rm -rf -- "$DEPLOY_META/lock"',
    '  printf \'%s\\n\' "Removed what this server prepared for $DEPLOY_SHA, and its lock."',
    '  exit 0',
    'fi',
    ...ciFollow('$DEPLOY_STAGE', true),
    STAGE_LIBRARY.trimEnd(),
    'case "$DEPLOY_STAGE" in',
    'prepare)',
    ...FETCHED,
    lists('build', 'DEPLOY_BUILD'),
    'DEPLOY_KEEP_LOCK=true',
    ';;',
    'preswitch)',
    ...RESUME,
    ...counted,
    ...beforeSwitchOf(stage),
    'DEPLOY_KEEP_LOCK=true',
    ';;',
    'switch)',
    `DEPLOY_MIGRATION_COUNT=$(head -c 16 -- ${CI_MIGRATIONS} 2>/dev/null || true)`,
    `[[ $DEPLOY_MIGRATION_COUNT =~ ^${DIGIT}+$ ]] || DEPLOY_MIGRATION_COUNT=0`,
    ...RESUME,
    NOT_LIVE_YET,
    ...FROM_SWITCH,
    ';;',
    'esac',
    'DEPLOY_DONE=true',
    '',
  ].join('\n');
}
