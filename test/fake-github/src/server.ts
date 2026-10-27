import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { brand } from '@suite/brand';
import {
  fixtureRepos,
  MOCK_LOGIN,
  type MockPull,
  type MockRecord,
  type MockRepo,
} from '@suite/mock-core/review-fixtures';

// The fake GitHub (review design §5.1): a loopback HTTP server with exactly the endpoints the core uses, the device
// flow included, serving the mock's repositories and pull requests (`@suite/mock-core/review-fixtures`, data only, so
// Playwright never loads the mock's runtime), so the contract cases run unchanged on the mock and on the core. Web and
// API share one base URL. Every request is recorded, with the kind of credential it carried but never the credential.
//
// Credentials: device-flow access tokens (`ghu_fake_<n>`, App user tokens: they may create check runs) and personal
// access tokens (`ghp_…` or `github_pat_…`, which may not); anything starting `bad` is refused.
//
// Review Phase 2 (plan §3.9): compare, branch rules and protection, the pull requests of a commit, check runs,
// statuses, reviews and the search across repositories, from the same fixtures. A check run names the App that made
// it: a token's device-flow client ID for one posted here, FAKE_APP_CLIENT_ID for the fixtures' own, and another App's
// for a fixture marked `thisApp: false`. Posted reviews, check runs and statuses land where these reads see them. Client IDs steer the
// device flow as the mock's do: `Iv1.denied`, `Iv1.expired`, `Iv1.slow` (one slow_down first), `Iv1.pending` (never
// approved); any other is approved on its first poll.

export interface FakeGitHubOptions {
  /** The device flow's polling interval; default 1 s, so tests stay quick. */
  intervalSeconds?: number;
  /** How long an access token lasts; default GitHub's 8 hours. */
  accessTokenSeconds?: number;
  /** The most items a page holds, whatever per_page asks; default GitHub's 100. Small values test paging. */
  maxPerPage?: number;
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  /** What the Authorization header held: never the credential itself. */
  auth: 'app' | 'pat' | 'refused' | 'none';
}

export interface CannedResponse {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface FakeGitHub {
  /** http://127.0.0.1:<port>, the web host and the API alike. */
  readonly url: string;
  readonly requests: RecordedRequest[];
  /** The next request matching `method` and `path` gets `response` instead (a 401, a 403, a 5xx, a redirect …). */
  respondNext(match: { method?: string; path: string | RegExp }, response: CannedResponse): void;
  /** Refuses every access token issued so far with a 401; refresh tokens still work. */
  expireAccessTokens(): void;
  /** Refuses every refresh token too: only a new sign-in helps. */
  revokeRefreshTokens(): void;
  /** Someone pushed: the pull request's head moves to `sha`. */
  push(repo: string, number: number, sha: string): void;
  /** The history of `repo` the commit list reads, newest first (review Phase 3 plan §3.4's range walk). */
  setHistory(repo: string, commits: { sha: string; parents: string[] }[]): void;
  /** Someone changed the pull request's base branch (review Phase 2 plan §3.2). */
  retarget(repo: string, number: number, base: string): void;
  close(): Promise<void>;
}

const OWNER = 'acme';
/** The App the fixtures' own check runs come from: the client ID test builds sign in with (core accounts/hosts.ts). */
export const FAKE_APP_CLIENT_ID = 'Iv1.test';
const FAKE_APP_ID = 4242;
const OTHER_APP = { id: 9999, client_id: 'Iv1.other', slug: 'other-ci' };
const PROJECT_FILE = `.${brand.executableName}/project.json`;
const USER_CODE = 'WDJB-MJHT';

interface Tokens {
  /** Each access token's expiry and the client ID of the App it signs in with. */
  access: Map<string, { expiresAt: number; clientId: string }>;
  refresh: Map<string, string>;
  next: number;
}

/** A check run or commit status, as the reads return it. `at` is in ms. */
interface Run {
  id: number;
  kind: MockRecord['kind'];
  sha: string;
  name: string;
  conclusion: string;
  description: string;
  summary: string;
  app: { id: number; client_id: string; slug: string };
  at: number;
}

interface Review {
  id: number;
  number: number;
  sha: string;
  login: string;
  state: string;
  at: number;
}

/** The base marker a sign-off's check run ends with (review Phase 2 plan §3.2; `<` and `>` escaped in the base). */
const checkMarker = (base: string, head: string): string =>
  `<!-- suite:review-check v1 base=${JSON.stringify(base).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')} head=${head} -->`;

interface Comment {
  id: number;
  number: number;
  repo: string;
  login: string;
  body: string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** A posted field as text: what the host keeps of a string, '' for anything else. */
export const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export const json = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
};

/** A weak ETag of an answer's JSON, as the fakes send on GETs. */
export const etagOf = (body: unknown): string =>
  `W/"${createHash('sha1').update(JSON.stringify(body)).digest('hex')}"`;

/**
 * The requests a fake received, and the canned answers queued for the next matching ones (a 401, a 403, a 5xx …).
 * Shared by the fake GitHub and the fake GitLab (review Phase 3 plan §3.3.7).
 */
export function createRecorder<R extends { method: string; path: string }>() {
  const requests: R[] = [];
  const canned: { method?: string; path: string | RegExp; response: CannedResponse }[] = [];
  return {
    requests,
    respondNext: (match: { method?: string; path: string | RegExp }, response: CannedResponse): void => {
      canned.push({ ...match, response });
    },
    /** Records the request, then takes the answer queued for it, if any. */
    record: (request: R): CannedResponse | null => {
      requests.push(request);
      const { method, path } = request;
      const index = canned.findIndex(
        (c) =>
          (c.method ?? method) === method &&
          (typeof c.path === 'string' ? c.path === path : c.path.test(path)),
      );
      return index < 0 ? null : canned.splice(index, 1)[0]!.response;
    },
  };
}

export async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (text === '') return undefined;
  if ((req.headers['content-type'] ?? '').includes('application/x-www-form-urlencoded'))
    return Object.fromEntries(new URLSearchParams(text));
  return JSON.parse(text) as unknown;
}

export async function startFakeGitHub(options: FakeGitHubOptions = {}): Promise<FakeGitHub> {
  const interval = options.intervalSeconds ?? 1;
  const accessSeconds = options.accessTokenSeconds ?? 8 * 3600;
  const repos: MockRepo[] = fixtureRepos();
  const tokens: Tokens = { access: new Map(), refresh: new Map(), next: 1 };
  const flows = new Map<string, { clientId: string; polls: number }>();
  const comments: Comment[] = [
    // Another tester's summary comment: its marker must not make it ours.
    {
      id: 900,
      number: 128,
      repo: 'shop',
      login: 'bob',
      body: '<!-- suite:review-summary -->\nbob tested it',
    },
  ];
  const failedCheckRuns = new Set<string>();
  const recorder = createRecorder<RecordedRequest>();
  // Ages count from the start, so an unchanged list keeps its ETag.
  const started = Date.now();
  let posted = 1000;
  let remaining = 5000;
  const reset = Math.floor(Date.now() / 1000) + 3600;
  let base = '';

  const issue = (clientId: string) => {
    const n = tokens.next++;
    const access = `ghu_fake_${n}`;
    const refresh = `ghr_fake_${n}`;
    tokens.access.set(access, { expiresAt: Date.now() + accessSeconds * 1000, clientId });
    tokens.refresh.set(refresh, clientId);
    return {
      access_token: access,
      token_type: 'bearer',
      scope: '',
      expires_in: accessSeconds,
      refresh_token: refresh,
      refresh_token_expires_in: 15_897_600,
    };
  };

  const authOf = (req: IncomingMessage): RecordedRequest['auth'] => {
    const header = req.headers.authorization;
    if (header === undefined) return 'none';
    const token = header.replace(/^(?:Bearer|token)\s+/i, '');
    if (token.startsWith('bad')) return 'refused';
    const app = tokens.access.get(token);
    if (app) return app.expiresAt > Date.now() ? 'app' : 'refused';
    return /^(?:ghp_|github_pat_)/.test(token) ? 'pat' : 'refused';
  };

  /** The App a device-flow token signs in with, or null for a personal access token. */
  const clientOf = (req: IncomingMessage): string | null =>
    tokens.access.get((req.headers.authorization ?? '').replace(/^(?:Bearer|token)\s+/i, ''))?.clientId ??
    null;

  // Review Phase 2: the check runs, statuses and reviews GitHub keeps per repository, seeded from the fixtures.
  const at = (ageMinutes: number) => started - ageMinutes * 60_000;
  const runs = new Map<string, Run[]>();
  const reviews = new Map<string, Review[]>();
  // Ids of their own, so the ids of what tests post don't move.
  let seeded = 500;
  for (const repo of repos) {
    runs.set(
      repo.name,
      (repo.records ?? []).map((record) => ({
        id: ++seeded,
        kind: record.kind,
        sha: record.sha,
        name: record.name,
        conclusion: record.conclusion,
        description: record.base === null ? 'Signed off' : `Signed off · base ${record.base}`,
        summary: `Signed off.${record.base === null ? '' : `\n${checkMarker(record.base, record.sha)}`}`,
        app: record.thisApp
          ? { id: FAKE_APP_ID, client_id: FAKE_APP_CLIENT_ID, slug: 'suite-test' }
          : OTHER_APP,
        at: at(record.ageMinutes),
      })),
    );
    reviews.set(
      repo.name,
      (repo.reviews ?? []).map((review) => ({ id: ++seeded, ...review, at: at(review.ageMinutes) })),
    );
  }
  const newestFirst = <T extends { at: number; id: number }>(items: T[]): T[] =>
    [...items].sort((a, b) => b.at - a.at || b.id - a.id);

  const repoNamed = (name: string, auth: RecordedRequest['auth']): MockRepo => {
    const repo = repos.find((r) => r.name === name);
    // GitHub hides a repository an App user token can't reach.
    if (!repo || (!repo.installed && auth === 'app')) throw new HttpError(404, 'Not Found');
    if (repo.rateLimited)
      throw new HttpError(403, 'API rate limit exceeded for user ID 1.', { 'x-ratelimit-remaining': '0' });
    return repo;
  };

  /** An open pull request, else a merged one with its merge commit. */
  const findPull = (repo: MockRepo, n: number): { pull: MockPull; mergeSha: string | null } | null => {
    const open = repo.pulls.find((p) => p.number === n);
    if (open) return { pull: open, mergeSha: null };
    const merged = repo.merged?.find((p) => p.number === n);
    return merged ? { pull: merged, mergeSha: merged.mergeSha } : null;
  };

  const pullJson = (repo: MockRepo, n: number, detail: boolean) => {
    const found = findPull(repo, n);
    if (!found) throw new HttpError(404, 'Not Found');
    const { pull, mergeSha } = found;
    const full = `${OWNER}/${repo.name}`;
    return {
      state: mergeSha === null ? 'open' : 'closed',
      merged_at: mergeSha === null ? null : new Date(at(pull.ageMinutes)).toISOString(),
      merge_commit_sha: mergeSha,
      number: pull.number,
      title: pull.title,
      html_url: `https://github.com/${full}/pull/${pull.number}`,
      user: { login: pull.author.login },
      author_association: pull.author.association,
      draft: pull.draft,
      updated_at: new Date(started - pull.ageMinutes * 60_000).toISOString(),
      head: {
        ref: pull.headRef,
        sha: pull.headSha,
        repo: { full_name: pull.fork ? `${pull.author.login}/${repo.name}` : full },
      },
      base: { ref: pull.baseRef, repo: { full_name: full } },
      ...(detail
        ? {
            body: pull.body === '' ? null : pull.body,
            commits: pull.commits,
            changed_files: pull.changedFiles,
            merged: mergeSha !== null,
          }
        : {}),
    };
  };

  const page = <T>(items: T[], query: Record<string, string>, path: string) => {
    const perPage = Math.min(Number(query['per_page'] ?? 30), options.maxPerPage ?? 100);
    const pageNo = Math.max(Number(query['page'] ?? 1), 1);
    const slice = items.slice((pageNo - 1) * perPage, pageNo * perPage);
    const headers: Record<string, string> = {};
    if (pageNo * perPage < items.length)
      headers['link'] = `<${base}${path}?per_page=${perPage}&page=${pageNo + 1}>; rel="next"`;
    return { slice, headers };
  };

  const deviceFlow = (path: string, body: Record<string, string>): unknown => {
    if (path === '/login/device/code') {
      const deviceCode = `dc_${tokens.next++}`;
      flows.set(deviceCode, { clientId: body['client_id'] ?? '', polls: 0 });
      return {
        device_code: deviceCode,
        user_code: USER_CODE,
        verification_uri: `${base}/login/device`,
        expires_in: 900,
        interval,
      };
    }
    if (body['grant_type'] === 'refresh_token') {
      const refresh = body['refresh_token'] ?? '';
      const clientId = tokens.refresh.get(refresh);
      if (clientId === undefined || !tokens.refresh.delete(refresh))
        return {
          error: 'bad_refresh_token',
          error_description: 'The refresh token passed is incorrect or expired.',
        };
      return issue(clientId);
    }
    const flow = flows.get(body['device_code'] ?? '');
    if (!flow) return { error: 'incorrect_device_code' };
    flow.polls += 1;
    switch (flow.clientId) {
      case 'Iv1.denied':
        return { error: 'access_denied' };
      case 'Iv1.expired':
        return { error: 'expired_token' };
      case 'Iv1.pending':
        return { error: 'authorization_pending' };
      case 'Iv1.slow':
        if (flow.polls === 1) return { error: 'slow_down', interval: interval + 5 };
    }
    flows.delete(body['device_code'] ?? '');
    return issue(flow.clientId);
  };

  type Route = (ctx: {
    params: string[];
    query: Record<string, string>;
    body: Record<string, unknown>;
    auth: RecordedRequest['auth'];
    /** The App a device-flow token signs in with; null for a personal access token. */
    clientId: string | null;
  }) => unknown;

  // Review Phase 3 plan §3.4: shop's history for the range walk, as the fixtures describe the deploy gate's commits:
  // c0c0c0c is live, #120 (7e7e7e0, 7e7e7e1) merges as e1e2e3f, and d0d1d2d is a direct push on top.
  const fixtureSha = (prefix: string) => prefix.padEnd(40, '0');
  const histories = new Map<string, { sha: string; parents: string[] }[]>([
    [
      'shop',
      [
        { sha: fixtureSha('d0d1d2d'), parents: [fixtureSha('e1e2e3f')] },
        { sha: fixtureSha('e1e2e3f'), parents: [fixtureSha('c0c0c0c'), fixtureSha('7e7e7e1')] },
        { sha: fixtureSha('7e7e7e1'), parents: [fixtureSha('7e7e7e0')] },
        { sha: fixtureSha('7e7e7e0'), parents: [fixtureSha('c0c0c0c')] },
        { sha: fixtureSha('c0c0c0c'), parents: [] },
      ],
    ],
  ]);

  const ROUTES: [string, RegExp, Route][] = [
    ['GET', /^\/user$/, () => ({ login: MOCK_LOGIN.login, name: MOCK_LOGIN.name, id: 1 })],
    ['GET', /^\/rate_limit$/, () => ({ resources: { core: { limit: 5000, remaining, reset } } })],
    [
      'GET',
      /^\/user\/installations$/,
      ({ auth }) => {
        if (auth !== 'app')
          throw new HttpError(403, 'You must authenticate with an access token authorized to a GitHub App.');
        return { total_count: 1, installations: [{ id: 1 }] };
      },
    ],
    [
      'GET',
      /^\/user\/installations\/1\/repositories$/,
      ({ query }) => {
        const installed = repos
          .filter((r) => r.installed)
          .map((r) => ({ name: r.name, owner: { login: OWNER } }));
        const { slice, headers } = page(installed, query, '/user/installations/1/repositories');
        return { body: { total_count: installed.length, repositories: slice }, headers };
      },
    ],
    [
      'GET',
      /^\/search\/issues$/,
      ({ query }) => {
        const q = query['q'] ?? '';
        const name = /repo:acme\/([^\s+]+)/.exec(q)?.[1];
        // Without repo:, every repository the user reaches (review Phase 2 plan §3.8: Home's list).
        const searched =
          name === undefined
            ? repos.filter((r) => r.installed && !r.rateLimited)
            : repos.filter((r) => r.name === name);
        const items = searched.flatMap((repo) =>
          repo.pulls
            .filter((p) => !q.includes('review-requested:@me') || p.reviewRequested)
            .map((p) => ({
              number: p.number,
              title: p.title,
              html_url: `https://github.com/${OWNER}/${repo.name}/pull/${p.number}`,
              repository_url: `${base}/repos/${OWNER}/${repo.name}`,
              updated_at: new Date(at(p.ageMinutes)).toISOString(),
              pull_request: {},
            })),
        );
        const perPage = Math.min(Number(query['per_page'] ?? 30), 100);
        return { total_count: items.length, incomplete_results: false, items: items.slice(0, perPage) };
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)$/,
      ({ params, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        return {
          name: repo.name,
          full_name: `${OWNER}/${repo.name}`,
          default_branch: repo.defaultBranch,
          permissions: { push: repo.canPush },
        };
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/pulls$/,
      ({ params, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        return repo.pulls.map((p) => pullJson(repo, p.number, false));
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/pulls\/(\d+)$/,
      ({ params, auth }) => pullJson(repoNamed(params[0]!, auth), Number(params[1]), true),
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/contents\/(.+)$/,
      ({ params, query, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const section = repo.sections[query['ref'] ?? repo.defaultBranch];
        if (decodeURIComponent(params[1]!) !== PROJECT_FILE || section === undefined)
          throw new HttpError(404, 'Not Found');
        const text = `${JSON.stringify({ version: 1, environments: [], review: section }, null, 2)}\n`;
        return {
          type: 'file',
          encoding: 'base64',
          content: Buffer.from(text).toString('base64'),
          sha: createHash('sha1').update(text).digest('hex'),
        };
      },
    ],
    // Review Phase 2 (plan §3.9): the reads of re-testing, preflight and the gate.
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/compare\/([0-9a-f]{40,64})\.\.\.([0-9a-f]{40,64})$/,
      ({ params, query, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const [from, to] = [params[1]!, params[2]!];
        const found =
          from === to
            ? { status: 'identical' as const, aheadBy: 0, files: [] }
            : repo.compares?.[`${from}...${to}`];
        if (!found) throw new HttpError(404, 'Not Found');
        const perPage = Math.min(Number(query['per_page'] ?? 250), 250);
        return {
          status: found.status,
          ahead_by: found.aheadBy,
          behind_by: found.status === 'diverged' || found.status === 'behind' ? 1 : 0,
          total_commits: found.aheadBy,
          commits: Array.from({ length: Math.min(found.aheadBy, perPage) }, (_, i) => ({
            sha: createHash('sha1').update(`${from}${i}`).digest('hex'),
          })),
          files: found.files.map((filename) => ({ filename, status: 'modified' })),
        };
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/rules\/branches\/(.+)$/,
      ({ params, auth }) => {
        const rulesets = repoNamed(params[0]!, auth).rules?.[params[1]!]?.rulesets;
        if (!rulesets) return [];
        const source = {
          ruleset_source_type: 'Repository',
          ruleset_source: `${OWNER}/${params[0]}`,
          ruleset_id: 7,
        };
        return [
          ...(rulesets.reviewsRequired === null
            ? []
            : [
                {
                  type: 'pull_request',
                  ...source,
                  parameters: {
                    required_approving_review_count: rulesets.reviewsRequired,
                    dismiss_stale_reviews_on_push: rulesets.dismissStale,
                    require_code_owner_review: false,
                    require_last_push_approval: false,
                    required_review_thread_resolution: false,
                  },
                },
              ]),
          ...(rulesets.checks.length === 0
            ? []
            : [
                {
                  type: 'required_status_checks',
                  ...source,
                  parameters: {
                    strict_required_status_checks_policy: false,
                    required_status_checks: rulesets.checks.map((c) => ({
                      context: c.context,
                      ...(c.app ? { integration_id: FAKE_APP_ID } : {}),
                    })),
                  },
                },
              ]),
        ];
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/branches\/(.+)$/,
      ({ params, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const name = params[1]!;
        const known =
          repo.branchHeads?.[name] ??
          repo.pulls.find((p) => p.headRef === name)?.headSha ??
          (name === repo.defaultBranch || repo.pulls.some((p) => p.baseRef === name)
            ? createHash('sha1').update(`${repo.name}:${name}`).digest('hex')
            : undefined);
        if (known === undefined) throw new HttpError(404, 'Branch not found');
        const rules = repo.rules?.[name];
        // classic: null is protection this reader isn't shown.
        const protection =
          rules?.classic === null
            ? {}
            : {
                protected: rules?.classic?.protected ?? false,
                protection: {
                  enabled: rules?.classic?.protected ?? false,
                  required_status_checks: {
                    enforcement_level: rules?.classic?.protected ? 'non_admins' : 'off',
                    contexts: (rules?.classic?.checks ?? []).map((c) => c.context),
                    checks: (rules?.classic?.checks ?? []).map((c) => ({
                      context: c.context,
                      app_id: c.app ? FAKE_APP_ID : null,
                    })),
                  },
                },
              };
        return { name, commit: { sha: known }, ...protection };
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/commits$/,
      ({ params, query }) => {
        // Review Phase 3 plan §3.4: the commits reachable from `sha`, newest first, in pages.
        const history = histories.get(params[0]!) ?? [];
        const start = history.findIndex((commit) => commit.sha === query['sha']);
        if (start < 0) throw new HttpError(404, `No commit found for SHA: ${query['sha'] ?? ''}`);
        const { slice, headers } = page(history.slice(start), query, `/repos/acme/${params[0]!}/commits`);
        return {
          headers,
          body: slice.map((commit) => ({
            sha: commit.sha,
            parents: commit.parents.map((parent) => ({ sha: parent })),
            commit: { message: '' },
          })),
        };
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/commits\/([0-9a-f]{40,64})\/pulls$/,
      ({ params, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const commit = params[1]!;
        const numbers = new Set<number>();
        for (const p of [...repo.pulls, ...(repo.merged ?? [])])
          if (p.headSha === commit) numbers.add(p.number);
        for (const p of repo.merged ?? []) if (p.mergeSha === commit) numbers.add(p.number);
        const inside = repo.commits?.[commit];
        if (inside !== undefined) numbers.add(inside);
        return [...numbers].map((n) => pullJson(repo, n, false));
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/commits\/([0-9a-f]{40,64})\/check-runs$/,
      ({ params, query, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        let found = newestFirst(
          runs
            .get(repo.name)!
            .filter(
              (run) =>
                run.kind === 'checkRun' &&
                run.sha === params[1] &&
                (query['check_name'] === undefined || run.name === query['check_name']),
            ),
        );
        // filter=latest (GitHub's default): the newest run of each name per App.
        if (query['filter'] !== 'all')
          found = found.filter(
            (run, i) => found.findIndex((o) => o.name === run.name && o.app.id === run.app.id) === i,
          );
        return {
          total_count: found.length,
          check_runs: found.map((run) => ({
            id: run.id,
            name: run.name,
            head_sha: run.sha,
            status: 'completed',
            conclusion: run.conclusion,
            completed_at: new Date(run.at).toISOString(),
            html_url: `https://github.com/${OWNER}/${repo.name}/runs/${run.id}`,
            app: run.app,
            output: { title: run.description, summary: run.summary },
          })),
        };
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/commits\/([0-9a-f]{40,64})\/statuses$/,
      ({ params, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        return newestFirst(
          runs.get(repo.name)!.filter((run) => run.kind === 'status' && run.sha === params[1]),
        ).map((run) => ({
          id: run.id,
          state: run.conclusion,
          context: run.name,
          description: run.description,
          target_url: null,
          created_at: new Date(run.at).toISOString(),
          creator: { login: MOCK_LOGIN.login },
        }));
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/pulls\/(\d+)\/reviews$/,
      ({ params, query, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const list = reviews
          .get(repo.name)!
          .filter((r) => r.number === Number(params[1]))
          .sort((a, b) => a.at - b.at || a.id - b.id)
          .map((r) => ({
            id: r.id,
            // The fixtures' reviewers are the repository's collaborators.
            user: { login: r.login, type: 'User' },
            author_association: 'COLLABORATOR',
            state: r.state,
            commit_id: r.sha,
            submitted_at: new Date(r.at).toISOString(),
            html_url: `https://github.com/${OWNER}/${repo.name}/pull/${r.number}#pullrequestreview-${r.id}`,
          }));
        const { slice, headers } = page(list, query, `/repos/acme/${repo.name}/pulls/${params[1]}/reviews`);
        return { body: slice, headers };
      },
    ],
    [
      'POST',
      /^\/repos\/acme\/([^/]+)\/pulls\/(\d+)\/reviews$/,
      ({ params, body, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        pullJson(repo, Number(params[1]), false);
        if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(String(body['event'])))
          throw new HttpError(422, 'Unprocessable Entity');
        const id = ++posted;
        const state = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' }[
          String(body['event']) as 'APPROVE'
        ];
        reviews.get(repo.name)!.push({
          id,
          number: Number(params[1]),
          sha: String(body['commit_id']),
          login: MOCK_LOGIN.login,
          state,
          at: Date.now(),
        });
        return {
          status: 200,
          body: {
            id,
            html_url: `https://github.com/${OWNER}/${repo.name}/pull/${params[1]}#pullrequestreview-${id}`,
            state: body['event'],
            commit_id: body['commit_id'],
          },
        };
      },
    ],
    [
      'POST',
      /^\/repos\/acme\/([^/]+)\/check-runs$/,
      ({ params, body, auth, clientId }) => {
        const repo = repoNamed(params[0]!, auth);
        if (auth !== 'app') throw new HttpError(403, 'You must authenticate via a GitHub App.');
        const vat = repo.pulls.find((p) => p.number === 131);
        if (vat && body['head_sha'] === vat.headSha && !failedCheckRuns.has(vat.headSha)) {
          failedCheckRuns.add(vat.headSha);
          throw new HttpError(403, 'Resource not accessible by integration');
        }
        const id = ++posted;
        const output = (body['output'] ?? {}) as { title?: unknown; summary?: unknown };
        runs.get(repo.name)!.push({
          id,
          kind: 'checkRun',
          sha: String(body['head_sha']),
          name: String(body['name']),
          conclusion: String(body['conclusion']),
          description: text(output.title),
          summary: text(output.summary),
          app: {
            id: clientId === FAKE_APP_CLIENT_ID ? FAKE_APP_ID : FAKE_APP_ID + 1,
            client_id: clientId ?? '',
            slug: 'app',
          },
          at: Date.now(),
        });
        return { status: 201, body: { id, html_url: `https://github.com/${OWNER}/${repo.name}/runs/${id}` } };
      },
    ],
    [
      'POST',
      /^\/repos\/acme\/([^/]+)\/statuses\/([0-9a-f]+)$/,
      ({ params, body, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const id = ++posted;
        runs.get(repo.name)!.push({
          id,
          kind: 'status',
          sha: params[1]!,
          name: String(body['context']),
          conclusion: String(body['state']),
          description: text(body['description']),
          summary: '',
          app: OTHER_APP,
          at: Date.now(),
        });
        return {
          status: 201,
          body: { id, url: `${base}/repos/acme/${params[0]}/statuses/${params[1]}`, ...body },
        };
      },
    ],
    [
      'GET',
      /^\/repos\/acme\/([^/]+)\/issues\/(\d+)\/comments$/,
      ({ params, query, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const list = comments
          .filter((c) => c.repo === repo.name && c.number === Number(params[1]))
          .map((c) => commentJson(repo.name, c));
        const { slice, headers } = page(list, query, `/repos/acme/${repo.name}/issues/${params[1]}/comments`);
        return { body: slice, headers };
      },
    ],
    [
      'POST',
      /^\/repos\/acme\/([^/]+)\/issues\/(\d+)\/comments$/,
      ({ params, body, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const comment = {
          id: ++posted,
          repo: repo.name,
          number: Number(params[1]),
          login: MOCK_LOGIN.login,
          body: String(body['body']),
        };
        comments.push(comment);
        return { status: 201, body: commentJson(repo.name, comment) };
      },
    ],
    [
      'PATCH',
      /^\/repos\/acme\/([^/]+)\/issues\/comments\/(\d+)$/,
      ({ params, body, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        const comment = comments.find((c) => c.repo === repo.name && c.id === Number(params[1]));
        if (!comment) throw new HttpError(404, 'Not Found');
        if (comment.login !== MOCK_LOGIN.login)
          throw new HttpError(403, 'Must have admin rights to Repository.');
        comment.body = String(body['body']);
        return commentJson(repo.name, comment);
      },
    ],
  ];

  function commentJson(repo: string, c: Comment) {
    return {
      id: c.id,
      html_url: `https://github.com/${OWNER}/${repo}/pull/${c.number}#issuecomment-${c.id}`,
      body: c.body,
      user: { login: c.login },
    };
  }

  const rateHeaders = (): Record<string, string> => ({
    'x-ratelimit-limit': '5000',
    'x-ratelimit-remaining': String(remaining),
    'x-ratelimit-reset': String(reset),
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', base);
    const method = req.method ?? 'GET';
    const path = url.pathname.replace(/^\/api\/v3(?=\/)/, '');
    const query = Object.fromEntries(url.searchParams);
    const body = await readBody(req).catch(() => undefined);
    const auth = authOf(req);
    const response = recorder.record({ method, path, query, body, auth });
    if (response !== null)
      return json(res, response.status, response.body, { ...rateHeaders(), ...response.headers });

    if (path.startsWith('/login/')) {
      if (method !== 'POST') return json(res, 404, { message: 'Not Found' });
      return json(res, 200, deviceFlow(path, (body ?? {}) as Record<string, string>));
    }
    if (auth === 'refused' || auth === 'none')
      return json(res, 401, { message: 'Bad credentials' }, rateHeaders());

    const route = ROUTES.find(([m, pattern]) => m === method && pattern.test(path));
    if (!route) return json(res, 404, { message: 'Not Found' }, rateHeaders());
    try {
      const params = route[1].exec(path)!.slice(1);
      const out = route[2]({
        params,
        query,
        body: (body ?? {}) as Record<string, unknown>,
        auth,
        clientId: clientOf(req),
      });
      const wrapped =
        out !== null && typeof out === 'object' && 'body' in out && ('status' in out || 'headers' in out)
          ? (out as { status?: number; body: unknown; headers?: Record<string, string> })
          : { body: out };
      const etag = etagOf(wrapped.body);
      if (method === 'GET' && req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag, ...rateHeaders() });
        return void res.end();
      }
      remaining = Math.max(remaining - 1, 0);
      return json(res, wrapped.status ?? 200, wrapped.body, {
        ...rateHeaders(),
        ...(method === 'GET' ? { etag } : {}),
        ...wrapped.headers,
      });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return json(res, error.status, { message: error.message }, { ...rateHeaders(), ...error.headers });
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => json(res, 500, { message: String(error) }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: base,
    requests: recorder.requests,
    respondNext: recorder.respondNext,
    expireAccessTokens: () => {
      for (const token of tokens.access.values()) token.expiresAt = 0;
    },
    revokeRefreshTokens: () => tokens.refresh.clear(),
    push(repo, number, sha) {
      const pull = repos.find((r) => r.name === repo)?.pulls.find((p) => p.number === number);
      if (pull) pull.headSha = sha;
    },
    setHistory: (repo, commits) => void histories.set(repo, commits),
    retarget(repo, number, baseRef) {
      const pull = repos.find((r) => r.name === repo)?.pulls.find((p) => p.number === number);
      if (pull) pull.baseRef = baseRef;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
