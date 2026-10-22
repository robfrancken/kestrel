import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { brand } from '@suite/brand';
import { fixtureRepos, MOCK_LOGIN, type MockRepo } from '@suite/mock-core/review-fixtures';

// The fake GitHub (review design §5.1): a loopback HTTP server with exactly the endpoints the core uses, the device
// flow included, serving the mock's repositories and pull requests (`@suite/mock-core/review-fixtures`, data only, so
// Playwright never loads the mock's runtime), so the contract cases run unchanged on the mock and on the core. Web and
// API share one base URL. Every request is recorded, with the kind of credential it carried but never the credential.
//
// Credentials: device-flow access tokens (`ghu_fake_<n>`, App user tokens: they may create check runs) and personal
// access tokens (`ghp_…` or `github_pat_…`, which may not); anything starting `bad` is refused. Client IDs steer the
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
  close(): Promise<void>;
}

const OWNER = 'acme';
const PROJECT_FILE = `.${brand.executableName}/project.json`;
const USER_CODE = 'WDJB-MJHT';

interface Tokens {
  access: Map<string, { expiresAt: number }>;
  refresh: Set<string>;
  next: number;
}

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

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
};

async function readBody(req: IncomingMessage): Promise<unknown> {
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
  const tokens: Tokens = { access: new Map(), refresh: new Set(), next: 1 };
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
  const requests: RecordedRequest[] = [];
  const canned: { method?: string; path: string | RegExp; response: CannedResponse }[] = [];
  // Ages count from the start, so an unchanged list keeps its ETag.
  const started = Date.now();
  let posted = 1000;
  let remaining = 5000;
  const reset = Math.floor(Date.now() / 1000) + 3600;
  let base = '';

  const issue = () => {
    const n = tokens.next++;
    const access = `ghu_fake_${n}`;
    const refresh = `ghr_fake_${n}`;
    tokens.access.set(access, { expiresAt: Date.now() + accessSeconds * 1000 });
    tokens.refresh.add(refresh);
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

  const repoNamed = (name: string, auth: RecordedRequest['auth']): MockRepo => {
    const repo = repos.find((r) => r.name === name);
    // GitHub hides a repository an App user token can't reach.
    if (!repo || (!repo.installed && auth === 'app')) throw new HttpError(404, 'Not Found');
    if (repo.rateLimited)
      throw new HttpError(403, 'API rate limit exceeded for user ID 1.', { 'x-ratelimit-remaining': '0' });
    return repo;
  };

  const pullJson = (repo: MockRepo, n: number, detail: boolean) => {
    const pull = repo.pulls.find((p) => p.number === n);
    if (!pull) throw new HttpError(404, 'Not Found');
    const full = `${OWNER}/${repo.name}`;
    return {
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
      if (!tokens.refresh.delete(refresh))
        return {
          error: 'bad_refresh_token',
          error_description: 'The refresh token passed is incorrect or expired.',
        };
      return issue();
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
    return issue();
  };

  type Route = (ctx: {
    params: string[];
    query: Record<string, string>;
    body: Record<string, unknown>;
    auth: RecordedRequest['auth'];
  }) => unknown;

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
        const name = /repo:acme\/([^\s+]+)/.exec(q)?.[1] ?? '';
        const repo = repos.find((r) => r.name === name);
        const items = (repo?.pulls ?? [])
          .filter((p) => !q.includes('review-requested:@me') || p.reviewRequested)
          .map((p) => ({ number: p.number, pull_request: {} }));
        return { total_count: items.length, incomplete_results: false, items };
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
    [
      'POST',
      /^\/repos\/acme\/([^/]+)\/pulls\/(\d+)\/reviews$/,
      ({ params, body, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        pullJson(repo, Number(params[1]), false);
        if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(String(body['event'])))
          throw new HttpError(422, 'Unprocessable Entity');
        const id = ++posted;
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
      ({ params, body, auth }) => {
        const repo = repoNamed(params[0]!, auth);
        if (auth !== 'app') throw new HttpError(403, 'You must authenticate via a GitHub App.');
        const vat = repo.pulls.find((p) => p.number === 131);
        if (vat && body['head_sha'] === vat.headSha && !failedCheckRuns.has(vat.headSha)) {
          failedCheckRuns.add(vat.headSha);
          throw new HttpError(403, 'Resource not accessible by integration');
        }
        const id = ++posted;
        return { status: 201, body: { id, html_url: `https://github.com/${OWNER}/${repo.name}/runs/${id}` } };
      },
    ],
    [
      'POST',
      /^\/repos\/acme\/([^/]+)\/statuses\/([0-9a-f]+)$/,
      ({ params, body, auth }) => {
        repoNamed(params[0]!, auth);
        const id = ++posted;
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
    requests.push({ method, path, query, body, auth });

    const index = canned.findIndex(
      (c) =>
        (c.method ?? method) === method && (typeof c.path === 'string' ? c.path === path : c.path.test(path)),
    );
    if (index >= 0) {
      const [{ response }] = canned.splice(index, 1) as [(typeof canned)[number]];
      return json(res, response.status, response.body, { ...rateHeaders(), ...response.headers });
    }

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
      const out = route[2]({ params, query, body: (body ?? {}) as Record<string, unknown>, auth });
      const wrapped =
        out !== null && typeof out === 'object' && 'body' in out && ('status' in out || 'headers' in out)
          ? (out as { status?: number; body: unknown; headers?: Record<string, string> })
          : { body: out };
      const text = JSON.stringify(wrapped.body);
      const etag = `W/"${createHash('sha1').update(text).digest('hex')}"`;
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
    requests,
    respondNext: (match, response) => canned.push({ ...match, response }),
    expireAccessTokens: () => {
      for (const token of tokens.access.values()) token.expiresAt = 0;
    },
    revokeRefreshTokens: () => tokens.refresh.clear(),
    push(repo, number, sha) {
      const pull = repos.find((r) => r.name === repo)?.pulls.find((p) => p.number === number);
      if (pull) pull.headSha = sha;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
