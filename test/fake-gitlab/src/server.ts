import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { brand } from '@suite/brand';
import { createRecorder, etagOf, json, readBody, text, type CannedResponse } from '@suite/fake-github';

// The fake GitLab (review Phase 3 plan §3.3.7): a loopback HTTP server with the endpoints of §3.3.6 and the device
// authorization grant, so the core's GitLab accounts and provider run against something real. The web side (/oauth/…)
// and the API (/api/v4/…) share one base URL, as on a GitLab host. Every request is recorded, with the kind of
// credential it carried but never the credential; it reuses the fake GitHub's recorder and JSON helpers.
//
// Credentials: device-grant access tokens (`glo-fake-<n>`, two hours) with rotating refresh tokens (`glr-fake-<n>`,
// single use), personal access tokens (`glpat-…`, ana's; `glpat-bob` and `glpat-rita` are those users'), and a project
// bot's (`glbot-…`, as the mock names them). Anything starting `bad` is refused. Client IDs steer the grant:
// `gl.denied`, `gl.expired`, `gl.slow` (one slow_down first), `gl.pending` (never approved until approvePending()); any
// other is approved on its first poll.
//
// Seeded: acme/web/storefront (id 7, a subgroup; resets approvals on push) with !12 (review asked of ana), !13 from a
// fork, !14 a draft, !15 by ana, and !16 merged into main; acme/shop (id 8; keeps approvals on push) with !21 (review
// asked of ana). Both have an external status check named QA (Ultimate). Users: ana (1, the one signed in, Developer), bob (2, Maintainer), rita
// (3, Reporter) and a project bot (4).

export const FAKE_GITLAB_CLIENT_ID = 'gl.test';

export interface FakeGitLabOptions {
  /** The device grant's polling interval; default 1 s, so tests stay quick. */
  intervalSeconds?: number;
  /** How long an access token lasts; default GitLab's two hours. */
  accessTokenSeconds?: number;
}

export interface RecordedRequest {
  method: string;
  /** The path as sent, still encoded, without `/api/v4`. */
  path: string;
  query: Record<string, string>;
  /** The body, with every token and code replaced by `<redacted>`. */
  body: unknown;
  /** What the Authorization header held: never the credential itself. */
  auth: 'oauth' | 'pat' | 'refused' | 'none';
  /** The Accept and User-Agent headers sent, and whether any of GitHub's own was. */
  accept: string | null;
  userAgent: string | null;
  githubHeaders: boolean;
}

export interface FakeGitLab {
  /** http://127.0.0.1:<port>: the web side and the API (under /api/v4) alike. */
  readonly url: string;
  readonly requests: RecordedRequest[];
  /**
   * The next request matching `method` and `path` (without /api/v4) gets `response` instead, with only its own
   * headers: none of RateLimit-*, as on many self-managed hosts.
   */
  respondNext(match: { method?: string; path: string | RegExp }, response: CannedResponse): void;
  /** Refuses every access token issued so far with a 401; refresh tokens still work. */
  expireAccessTokens(): void;
  /** Refuses every refresh token too: only a new sign-in helps. */
  revokeRefreshTokens(): void;
  /** Approves the grants of `gl.pending` waiting now. */
  approvePending(): void;
  /**
   * The next POST to an OAuth `path` (`/oauth/token`, `/oauth/revoke`) is done at once (a refresh rotates), but its
   * answer waits until the function returned is called: what a slow network looks like to a caller that gives up.
   */
  holdNext(path: string): () => void;
  /** Someone pushed: the merge request's head moves to `sha`. */
  push(project: number, iid: number, sha: string): void;
  close(): Promise<void>;
}

interface User {
  id: number;
  username: string;
  name: string;
  bot: boolean;
}

interface Note {
  id: number;
  body: string;
  author: number;
  created_at: string;
}

interface Mr {
  iid: number;
  title: string;
  description: string;
  author: number;
  source_branch: string;
  target_branch: string;
  sha: string;
  draft: boolean;
  state: 'opened' | 'merged' | 'closed';
  merge_commit_sha: string | null;
  squash_commit_sha: string | null;
  source_project_id: number;
  reviewers: number[];
  approvedBy: number[];
  notes: Note[];
  checkResponses: Map<number, { sha: string; status: string }>;
  updated_at: string;
}

interface Project {
  id: number;
  path: string;
  default_branch: string;
  reset_approvals_on_push: boolean;
  external_checks: { id: number; name: string; external_url: string }[];
  members: Record<number, number>;
  mrs: Mr[];
  files: Record<string, string>;
  branches: Record<string, { sha: string; protected: boolean }>;
  commits: { id: string; parent_ids: string[] }[];
  compares: Record<string, string[]>;
  statuses: Map<string, Record<string, unknown>[]>;
}

const sha = (c: string) => c.repeat(40);
const USERS: User[] = [
  { id: 1, username: 'ana', name: 'Ana', bot: false },
  { id: 2, username: 'bob', name: 'Bob', bot: false },
  { id: 3, username: 'rita', name: 'Rita', bot: false },
  { id: 4, username: 'project_7_bot_deploy', name: 'Deploy bot', bot: true },
];
const USER_CODE = 'GLAB-CODE';
const PROJECT_FILE = `.${brand.executableName}/project.json`;
const PROJECT_TEXT = JSON.stringify({
  version: 1,
  environments: [],
  review: {
    checklists: [{ id: 'smoke', name: 'Smoke test', default: true, steps: ['Refund two orders at once'] }],
  },
});
const STATUS_STATES = new Set(['pending', 'running', 'success', 'failed', 'canceled']);

function mr(iid: number, patch: Partial<Mr> = {}): Mr {
  return {
    iid,
    title: `Merge request ${iid}`,
    description: 'Adds things.',
    author: 2,
    source_branch: `feature/${iid}`,
    target_branch: 'main',
    sha: sha('a'),
    draft: false,
    state: 'opened',
    merge_commit_sha: null,
    squash_commit_sha: null,
    source_project_id: 0,
    reviewers: [],
    approvedBy: [],
    notes: [],
    checkResponses: new Map(),
    updated_at: '2026-10-27T09:00:00.000Z',
    ...patch,
  };
}

function seed(): Project[] {
  const project = (id: number, path: string, patch: Partial<Project>): Project => ({
    id,
    path,
    default_branch: 'main',
    reset_approvals_on_push: true,
    external_checks: [],
    members: { 1: 30, 2: 40, 3: 20, 4: 40 },
    mrs: [],
    files: { [`main:${PROJECT_FILE}`]: PROJECT_TEXT, 'main:README.md': `# ${path.split('/').at(-1)}\n` },
    branches: { main: { sha: sha('c'), protected: true } },
    commits: [],
    compares: {},
    statuses: new Map(),
    ...patch,
  });
  return [
    project(7, 'acme/web/storefront', {
      // As the mock's fixture has it (@suite/mock-core/review-fixtures), so the contract cases run on both.
      external_checks: [{ id: 52, name: 'QA', external_url: 'https://qa.acme.test/storefront' }],
      mrs: [
        mr(12, { reviewers: [1], source_project_id: 7 }),
        mr(13, { source_project_id: 99, title: 'From a fork' }),
        mr(14, { draft: true, source_project_id: 7 }),
        mr(15, { author: 1, source_project_id: 7 }),
        mr(16, { state: 'merged', sha: sha('e'), merge_commit_sha: sha('c'), source_project_id: 7 }),
      ],
      commits: [
        { id: sha('c'), parent_ids: [sha('b')] },
        { id: sha('b'), parent_ids: [] },
      ],
      compares: { [`${sha('b')}...${sha('c')}`]: ['app/Refunds.php'] },
    }),
    project(8, 'acme/shop', {
      reset_approvals_on_push: false,
      external_checks: [{ id: 51, name: 'QA', external_url: 'https://qa.acme.test/hook' }],
      mrs: [mr(21, { reviewers: [1], source_project_id: 8, sha: sha('d') })],
    }),
  ];
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const REDACTED = new Set(['token', 'refresh_token', 'device_code', 'access_token']);
const redact = (body: unknown): unknown =>
  body !== null && typeof body === 'object'
    ? Object.fromEntries(Object.entries(body).map(([k, v]) => [k, REDACTED.has(k) ? '<redacted>' : v]))
    : body;

interface Context {
  params: string[];
  query: Record<string, string>;
  search: URLSearchParams;
  body: Record<string, unknown>;
  user: User;
  /** The token the request carried, for what the fake says of it (never recorded). */
  token: string;
}

/** A route's answer: its JSON, or `{ status, body }` for another status than 200. */
type Answer = unknown;

export async function startFakeGitLab(options: FakeGitLabOptions = {}): Promise<FakeGitLab> {
  const interval = options.intervalSeconds ?? 1;
  const accessSeconds = options.accessTokenSeconds ?? 7200;
  const projects = seed();
  const recorder = createRecorder<RecordedRequest>();
  const access = new Map<string, { expiresAt: number; user: number }>();
  const refresh = new Set<string>();
  const grants = new Map<string, { clientId: string; polls: number; approved: boolean }>();
  let next = 1;
  let ids = 1000;
  let remaining = 2000;
  const reset = Math.floor(Date.now() / 1000) + 60;
  let base = '';
  const holds: { path: string; released: Promise<void> }[] = [];

  const issue = () => {
    const n = next++;
    const accessToken = `glo-fake-${n}`;
    const refreshToken = `glr-fake-${n}`;
    access.set(accessToken, { expiresAt: Date.now() + accessSeconds * 1000, user: 1 });
    refresh.add(refreshToken);
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: accessSeconds,
      refresh_token: refreshToken,
      scope: 'api',
      created_at: Math.floor(Date.now() / 1000),
    };
  };

  const bearer = (req: IncomingMessage) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const authOf = (req: IncomingMessage): RecordedRequest['auth'] => {
    if (req.headers.authorization === undefined) return 'none';
    const token = bearer(req);
    if (token.startsWith('bad')) return 'refused';
    const oauth = access.get(token);
    if (oauth) return oauth.expiresAt > Date.now() ? 'oauth' : 'refused';
    return token.startsWith('glpat-') || token.startsWith('glbot-') ? 'pat' : 'refused';
  };
  /** A bot's token, a seeded user's own (`glpat-bob`, `glpat-rita`), or else ana's. */
  const userOf = (req: IncomingMessage): User => {
    const token = bearer(req);
    const named = USERS.find((u) => token === `glpat-${u.username}`);
    const id = token.startsWith('glbot-') ? 4 : (named?.id ?? access.get(token)?.user ?? 1);
    return USERS.find((u) => u.id === id)!;
  };

  /** POST /oauth/…: the device grant, refresh and revoke (RFC 8628 and RFC 6749 errors are 400s). */
  function oauth(path: string, form: Record<string, string>): { status: number; body: unknown } {
    if (path === '/oauth/authorize_device') {
      const deviceCode = `device-${next++}`;
      grants.set(deviceCode, { clientId: form['client_id'] ?? '', polls: 0, approved: false });
      return {
        status: 200,
        body: {
          device_code: deviceCode,
          user_code: USER_CODE,
          verification_uri: `${base}/oauth/device`,
          verification_uri_complete: `${base}/oauth/device?user_code=${USER_CODE}`,
          expires_in: 300,
          interval,
        },
      };
    }
    if (path === '/oauth/revoke') {
      access.delete(form['token'] ?? '');
      refresh.delete(form['token'] ?? '');
      return { status: 200, body: {} };
    }
    if (path !== '/oauth/token') return { status: 404, body: { message: '404 Not Found' } };
    const error = (code: string) => ({ status: 400, body: { error: code } });
    if (form['grant_type'] === 'refresh_token') {
      // GitLab rotates the refresh token: the one used is never accepted again.
      if (!refresh.delete(form['refresh_token'] ?? '')) return error('invalid_grant');
      return { status: 200, body: issue() };
    }
    const grant = grants.get(form['device_code'] ?? '');
    if (!grant) return error('invalid_grant');
    grant.polls++;
    if (grant.clientId === 'gl.denied') return error('access_denied');
    if (grant.clientId === 'gl.expired') return error('expired_token');
    if (grant.clientId === 'gl.slow' && grant.polls === 1) return error('slow_down');
    if (grant.clientId === 'gl.pending' && !grant.approved) return error('authorization_pending');
    grants.delete(form['device_code'] ?? '');
    return { status: 200, body: issue() };
  }

  const projectOf = (id: string): Project => {
    const found = projects.find((p) => String(p.id) === id || p.path === id);
    if (!found) throw new HttpError(404, '404 Project Not Found');
    return found;
  };
  const mrOf = (project: Project, iid: string): Mr => {
    const found = project.mrs.find((m) => String(m.iid) === iid);
    if (!found) throw new HttpError(404, '404 Not found');
    return found;
  };
  /** A user as GitLab shows one in a list (approvals, members, an author): without `bot`, which only their own record has. */
  const userJson = (id: number) => {
    const u = USERS.find((candidate) => candidate.id === id) ?? USERS[0]!;
    return { id: u.id, username: u.username, name: u.name };
  };
  const userRecord = (id: number) => ({ ...userJson(id), bot: USERS.find((u) => u.id === id)?.bot ?? false });
  const mrJson = (project: Project, m: Mr) => ({
    id: project.id * 1000 + m.iid,
    iid: m.iid,
    project_id: project.id,
    title: m.title,
    description: m.description,
    state: m.state,
    web_url: `https://gitlab.com/${project.path}/-/merge_requests/${m.iid}`,
    author: userJson(m.author),
    source_branch: m.source_branch,
    target_branch: m.target_branch,
    sha: m.sha,
    draft: m.draft,
    source_project_id: m.source_project_id,
    target_project_id: project.id,
    merge_commit_sha: m.merge_commit_sha,
    squash_commit_sha: m.squash_commit_sha,
    reviewers: m.reviewers.map(userJson),
    references: { full: `${project.path}!${m.iid}` },
    updated_at: m.updated_at,
  });
  const projectJson = (p: Project, user: User) => ({
    id: p.id,
    path_with_namespace: p.path,
    default_branch: p.default_branch,
    web_url: `https://gitlab.com/${p.path}`,
    permissions: { project_access: { access_level: p.members[user.id] ?? 0 }, group_access: null },
  });
  const created = (body: unknown) => ({ status: 201, body });
  const noteJson = (n: Note) => ({
    id: n.id,
    body: n.body,
    author: userJson(n.author),
    system: false,
    created_at: n.created_at,
  });
  const asked = (m: Mr, query: Record<string, string>) =>
    query['reviewer_username'] === undefined ||
    m.reviewers.some((id) => userJson(id).username === query['reviewer_username']);

  const ROUTES: [string, RegExp, (c: Context) => Answer][] = [
    ['GET', /^\/user$/, ({ user }) => userRecord(user.id)],
    [
      'GET',
      /^\/users\/(\d+)$/,
      ({ params }) => {
        if (!USERS.some((u) => String(u.id) === params[0])) throw new HttpError(404, '404 User Not Found');
        return userRecord(Number(params[0]));
      },
    ],
    [
      'GET',
      /^\/personal_access_tokens\/self$/,
      // A `glpat-read…` token has only read_api, which can't approve, note or set a status.
      ({ user, token }) => ({
        id: 77,
        name: 'suite',
        scopes: token.startsWith('glpat-read') ? ['read_api'] : ['api'],
        expires_at: '2027-01-31',
        user_id: user.id,
      }),
    ],
    [
      'GET',
      /^\/projects$/,
      ({ user }) => projects.filter((p) => (p.members[user.id] ?? 0) >= 20).map((p) => projectJson(p, user)),
    ],
    ['GET', /^\/projects\/([^/]+)$/, ({ params, user }) => projectJson(projectOf(params[0]!), user)],
    [
      'GET',
      /^\/merge_requests$/,
      ({ query }) =>
        projects.flatMap((p) =>
          p.mrs.filter((m) => m.state === 'opened' && asked(m, query)).map((m) => mrJson(p, m)),
        ),
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/merge_requests$/,
      ({ params, query }) => {
        const p = projectOf(params[0]!);
        return p.mrs
          .filter((m) => (query['state'] ?? 'opened') === m.state && asked(m, query))
          .map((m) => mrJson(p, m));
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)$/,
      ({ params }) => {
        const p = projectOf(params[0]!);
        return mrJson(p, mrOf(p, params[1]!));
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/repository\/files\/([^/]+)$/,
      ({ params, query }) => {
        const p = projectOf(params[0]!);
        const found = p.files[`${query['ref'] ?? p.default_branch}:${params[1]!}`];
        if (found === undefined) throw new HttpError(404, '404 File Not Found');
        return {
          file_name: params[1]!.split('/').at(-1),
          file_path: params[1],
          encoding: 'base64',
          content: Buffer.from(found).toString('base64'),
          blob_id: etagOf(found).slice(3, -1),
          ref: query['ref'],
        };
      },
    ],
    [
      'POST',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/approve$/,
      ({ params, body, user }) => {
        const m = mrOf(projectOf(params[0]!), params[1]!);
        if (typeof body['sha'] === 'string' && body['sha'] !== m.sha)
          throw new HttpError(409, 'SHA does not match HEAD of source branch');
        // As GitLab does: a user whose approval stands gets a 401.
        if (m.approvedBy.includes(user.id)) throw new HttpError(401, '401 Unauthorized');
        m.approvedBy.push(user.id);
        return created({ approved: true, approved_by: m.approvedBy.map((id) => ({ user: userJson(id) })) });
      },
    ],
    [
      'POST',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/unapprove$/,
      ({ params, user }) => {
        const m = mrOf(projectOf(params[0]!), params[1]!);
        if (!m.approvedBy.includes(user.id)) throw new HttpError(404, '404 Not Found');
        m.approvedBy = m.approvedBy.filter((id) => id !== user.id);
        return created({});
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/approvals$/,
      ({ params, user }) => {
        const p = projectOf(params[0]!);
        const m = mrOf(p, params[1]!);
        const approved = m.approvedBy.includes(user.id);
        return {
          approved: m.approvedBy.length > 0,
          approved_by: m.approvedBy.map((id) => ({ user: userJson(id) })),
          user_has_approved: approved,
          // A Developer or more may approve once, and not their own merge request.
          user_can_approve: !approved && (p.members[user.id] ?? 0) >= 30 && m.author !== user.id,
        };
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/approvals$/,
      ({ params }) => ({ reset_approvals_on_push: projectOf(params[0]!).reset_approvals_on_push }),
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/notes$/,
      ({ params }) => mrOf(projectOf(params[0]!), params[1]!).notes.map(noteJson),
    ],
    [
      'POST',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/notes$/,
      ({ params, body, user }) => {
        const m = mrOf(projectOf(params[0]!), params[1]!);
        const note = {
          id: ++ids,
          body: text(body['body']),
          author: user.id,
          created_at: new Date().toISOString(),
        };
        m.notes.push(note);
        return created(noteJson(note));
      },
    ],
    [
      'PUT',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/notes\/(\d+)$/,
      ({ params, body, user }) => {
        const note = mrOf(projectOf(params[0]!), params[1]!).notes.find((n) => String(n.id) === params[2]);
        if (!note) throw new HttpError(404, '404 Note Not Found');
        if (note.author !== user.id) throw new HttpError(403, '403 Forbidden');
        note.body = text(body['body']);
        return noteJson(note);
      },
    ],
    [
      'POST',
      /^\/projects\/([^/]+)\/statuses\/([0-9a-f]{40,64})$/,
      ({ params, body, user }) => {
        const p = projectOf(params[0]!);
        const state = text(body['state']);
        if (!STATUS_STATES.has(state)) throw new HttpError(400, 'state is invalid');
        const status = {
          id: ++ids,
          sha: params[1],
          status: state,
          name: text(body['name']) || 'default',
          description: text(body['description']),
          target_url: typeof body['target_url'] === 'string' ? body['target_url'] : null,
          author: userJson(user.id),
          created_at: new Date().toISOString(),
        };
        p.statuses.set(params[1]!, [...(p.statuses.get(params[1]!) ?? []), status]);
        return created(status);
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/repository\/commits\/([0-9a-f]{40,64})\/statuses$/,
      ({ params }) => projectOf(params[0]!).statuses.get(params[1]!) ?? [],
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/external_status_checks$/,
      ({ params }) => projectOf(params[0]!).external_checks,
    ],
    [
      'POST',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/status_check_responses$/,
      ({ params, body }) => {
        const p = projectOf(params[0]!);
        const m = mrOf(p, params[1]!);
        const check = p.external_checks.find((c) => c.id === body['external_status_check_id']);
        if (!check) throw new HttpError(404, '404 External Status Check Not Found');
        const status = text(body['status']);
        if (status !== 'passed' && status !== 'failed') throw new HttpError(400, 'status is invalid');
        m.checkResponses.set(check.id, { sha: text(body['sha']), status });
        return created({ id: ++ids, merge_request: { iid: m.iid }, external_status_check: check });
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/merge_requests\/(\d+)\/status_checks$/,
      ({ params }) => {
        const p = projectOf(params[0]!);
        const m = mrOf(p, params[1]!);
        return p.external_checks.map((c) => ({
          ...c,
          status: m.checkResponses.get(c.id)?.status ?? 'pending',
        }));
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/members\/all\/(\d+)$/,
      ({ params }) => {
        const level = projectOf(params[0]!).members[Number(params[1])];
        if (level === undefined) throw new HttpError(404, '404 Member Not Found');
        return { ...userJson(Number(params[1])), access_level: level };
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/repository\/compare$/,
      ({ params, query }) => {
        const files = projectOf(params[0]!).compares[`${query['from']}...${query['to']}`];
        if (files === undefined) throw new HttpError(404, '404 Commit Not Found');
        return {
          commits: [],
          diffs: files.map((f) => ({ old_path: f, new_path: f })),
          compare_same_ref: false,
        };
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/repository\/merge_base$/,
      ({ params, search }) => {
        // On the seeded first-parent line, the older of the two is their merge base.
        const p = projectOf(params[0]!);
        const at = search.getAll('refs[]').map((ref) => p.commits.findIndex((c) => c.id === ref));
        if (at.length !== 2 || at.includes(-1)) throw new HttpError(404, '404 Commit Not Found');
        return { id: p.commits[Math.max(...at)]!.id };
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/repository\/branches\/([^/]+)$/,
      ({ params }) => {
        const branch = projectOf(params[0]!).branches[params[1]!];
        if (!branch) throw new HttpError(404, '404 Branch Not Found');
        return { name: params[1], commit: { id: branch.sha }, protected: branch.protected };
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/protected_branches\/([^/]+)$/,
      ({ params }) => {
        const branch = projectOf(params[0]!).branches[params[1]!];
        if (!branch?.protected) throw new HttpError(404, '404 Not found');
        return {
          name: params[1],
          push_access_levels: [{ access_level: 40 }],
          merge_access_levels: [{ access_level: 30 }],
        };
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/repository\/commits\/([0-9a-f]{40,64})\/merge_requests$/,
      ({ params }) => {
        const p = projectOf(params[0]!);
        return p.mrs
          .filter((m) => [m.sha, m.merge_commit_sha, m.squash_commit_sha].includes(params[1]!))
          .map((m) => mrJson(p, m));
      },
    ],
    [
      'GET',
      /^\/projects\/([^/]+)\/repository\/commits$/,
      ({ params, query }) => {
        const p = projectOf(params[0]!);
        const start = p.commits.findIndex((c) => c.id === query['ref_name']);
        if (start < 0) throw new HttpError(404, '404 Commit Not Found');
        return p.commits.slice(start, start + Number(query['per_page'] ?? 20));
      },
    ],
  ];

  const rateHeaders = (): Record<string, string> => ({
    'ratelimit-limit': '2000',
    'ratelimit-remaining': String(remaining),
    'ratelimit-reset': String(reset),
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // The raw path, so an encoded project path stays encoded, as GitLab receives it.
    const raw = (req.url ?? '/').split('?')[0]!;
    const url = new URL(req.url ?? '/', base);
    const method = req.method ?? 'GET';
    const path = raw.replace(/^\/api\/v4(?=\/)/, '');
    const query = Object.fromEntries(url.searchParams);
    const body = await readBody(req).catch(() => undefined);
    const auth = authOf(req);
    const canned = recorder.record({
      method,
      path,
      query,
      body: redact(body),
      auth,
      accept: req.headers.accept ?? null,
      userAgent: req.headers['user-agent'] ?? null,
      githubHeaders: Object.keys(req.headers).some((name) => name.startsWith('x-github')),
    });
    if (canned !== null) return json(res, canned.status, canned.body, canned.headers);

    if (raw.startsWith('/oauth/')) {
      if (method !== 'POST') return json(res, 404, { message: '404 Not Found' });
      const answer = oauth(raw, (body ?? {}) as Record<string, string>);
      const held = holds.findIndex((hold) => hold.path === raw);
      if (held >= 0) await holds.splice(held, 1)[0]!.released;
      return json(res, answer.status, answer.body);
    }
    if (!raw.startsWith('/api/v4/')) return json(res, 404, { message: '404 Not Found' });
    if (auth === 'refused' || auth === 'none')
      return json(res, 401, { message: '401 Unauthorized' }, rateHeaders());

    const route = ROUTES.find(([m, pattern]) => m === method && pattern.test(path));
    if (!route) return json(res, 404, { message: '404 Not Found' }, rateHeaders());
    try {
      const params = route[1].exec(path)!.slice(1).map(decodeURIComponent);
      // GitLab decodes a project path; a dot segment in it names no project.
      if (params.some((p) => p.split('/').some((segment) => segment === '.' || segment === '..')))
        throw new HttpError(404, '404 Not Found');
      const out = route[2]({
        params,
        query,
        search: url.searchParams,
        body: (body ?? {}) as Record<string, unknown>,
        user: userOf(req),
        token: bearer(req),
      });
      const wrapped =
        out !== null && typeof out === 'object' && 'status' in out && 'body' in out
          ? (out as { status: number; body: unknown })
          : { status: 200, body: out };
      const etag = etagOf(wrapped.body);
      if (method === 'GET' && req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag, ...rateHeaders() });
        return void res.end();
      }
      remaining = Math.max(remaining - 1, 0);
      return json(res, wrapped.status, wrapped.body, {
        ...rateHeaders(),
        ...(method === 'GET' ? { etag } : {}),
      });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return json(res, error.status, { message: error.message }, rateHeaders());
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
    holdNext(path) {
      let release = () => {};
      holds.push({ path, released: new Promise<void>((resolve) => (release = resolve)) });
      return () => release();
    },
    expireAccessTokens: () => {
      for (const token of access.values()) token.expiresAt = 0;
    },
    revokeRefreshTokens: () => refresh.clear(),
    approvePending: () => {
      for (const grant of grants.values()) grant.approved = true;
    },
    push(project, iid, head) {
      const found = projects.find((p) => p.id === project)?.mrs.find((m) => m.iid === iid);
      if (found) found.sha = head;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
