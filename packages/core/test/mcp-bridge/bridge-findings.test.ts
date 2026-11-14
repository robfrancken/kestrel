import path from 'node:path';

import {
  MCP_BRIDGE_SERVER_LINE_MAX,
  MCP_FINDING_REQUESTS_MAX,
  MCP_SCREENSHOT_MAX_BYTES,
  type CapturedRequest,
  type EvidenceMime,
  type RowsDiff,
} from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';

import { writeEvidenceFile } from '#core/applets/review/evidence/files';
import review from '#core/applets/review/mcp';
import { collectMcpSources, mcpSources } from '#core/mcp-bridge/applets';
import { sha256 } from '#core/files/hash-cache';
import type { ReviewEvidenceRow, ReviewFindingRow, ReviewSessionRow } from '#core/store/types';
import { agent, project, useBridge, type BridgeFixture } from './harness';

// WP 5.18 PR 8 (14.14c, REVIEW-26's MCP part, MCP-8; plan §3.5.1): review's findings for coding agents. They are
// invisible until the user turns the source on, scoped to the review sessions of the agent's Project, and read-only.
// A finding's records, diff and screenshot come only when asked for: records cut to the caps, the diff as stored
// (secret columns already [redacted]), and a screenshot only when it is PNG or JPEG and at most 1 MiB. Whatever was
// asked for, the result fits the bridge's 2 MiB line, so it never closes the agent's socket.

const SITE = 'site-1';
let pulls = 0;

function session(f: BridgeFixture, projectId: string | null, patch: Partial<ReviewSessionRow> = {}) {
  const number = 100 + ++pulls;
  const row: ReviewSessionRow = {
    id: `session-${uuidv7()}`,
    repository: { host: 'github.com', owner: 'acme', name: 'shop' },
    number,
    title: `Pull request ${number}`,
    author: 'bob',
    mine: false,
    baseRef: 'main',
    testedSha: 'a'.repeat(40),
    headSha: 'a'.repeat(40),
    checklist: { kind: 'builtIn', id: null, name: 'Smoke test', check: 'QA', source: null },
    steps: [
      { id: 'refund', title: 'Refund an order', detail: null, paths: [], addedByTester: false, extra: false },
    ],
    target: { kind: 'none' },
    environment: { os: 'macOS 26', browser: null },
    projectId,
    environmentKey: null,
    state: 'open',
    closedAt: null,
    currentBaseRef: null,
    updatedFrom: null,
    notifiedSha: null,
    notifiedBase: null,
    notifiedMerged: false,
    mode: 'qa',
    explore: null,
    leftOut: 0,
    createdAt: '2026-10-28T09:00:00.000Z',
    updatedAt: '2026-10-28T09:00:00.000Z',
    ...patch,
  };
  f.core.services.store.reviewSessions.insert(row);
  return row;
}

function finding(f: BridgeFixture, owner: ReviewSessionRow, fields: Partial<ReviewFindingRow> = {}) {
  const requests = fields.requests ?? [];
  const diff = fields.diff ?? null;
  const row: ReviewFindingRow = {
    id: uuidv7(),
    sessionId: owner.id,
    stepId: 'refund',
    sha: owner.testedSha,
    title: 'Refunding fails',
    description: 'It shows a 500.',
    url: 'http://pr-128.shop.localhost:8180/orders',
    evidenceId: null,
    captureId: null,
    siteId: requests.length > 0 ? SITE : null,
    requests,
    requestsOmitted: 0,
    requestsInvalid: 0,
    diff,
    diffState: diff ? 'ready' : 'notTracked',
    posted: [],
    counts: {
      requests: requests.length,
      queries: 0,
      exceptions: 0,
      logs: 0,
      mail: 0,
      jobs: 0,
      tables: diff?.tables.length ?? 0,
      rows: 0,
    },
    bytes: 0,
    createdAt: '2026-10-28T10:00:00.000Z',
    ...fields,
  };
  f.core.services.store.reviewFindings.insert(row);
  return row;
}

const at = (n: number) => new Date(Date.parse('2026-10-28T10:00:00.000Z') + n * 1000).toISOString();

function request(n: number, patch: Partial<CapturedRequest> = {}): CapturedRequest {
  return {
    requestId: `r_${uuidv7().replaceAll('-', '')}`,
    siteId: SITE,
    via: 'router',
    method: 'POST',
    path: `/refunds/${n}`,
    status: 500,
    startedAt: at(n),
    ms: 12,
    asset: false,
    app: true,
    counts: { queries: 0, slow: 0, logs: 0, errors: 0, mail: 0, jobs: 0 },
    visitor: null,
    query: [],
    request: { headers: [], body: null },
    response: null,
    route: null,
    queries: [],
    logs: [],
    exceptions: [],
    mail: [],
    jobs: [],
    approximate: false,
    truncated: { body: false, queries: false, logs: false },
    ...patch,
  };
}

/** A diff of `tables` tables with `rows` rows each, every row carrying `width` characters. */
function diff(tables: number, rows = 1, width = 10): RowsDiff {
  return {
    id: uuidv7(),
    tables: Array.from({ length: tables }, (_, t) => ({
      name: `table_${t}`,
      inserted: Array.from({ length: rows }, (_, r) => ({
        id: r,
        note: 'n'.repeat(width),
        password: '[redacted]',
      })),
      updated: [],
      deleted: [],
      omitted: 0,
      keyless: false,
    })),
    omittedTables: 0,
  };
}

/** A screenshot's row and, unless `file` is false, its file in the evidence folder. */
async function screenshot(
  f: BridgeFixture,
  owner: ReviewSessionRow,
  {
    bytes = 64,
    mime = 'image/png',
    file = true,
  }: { bytes?: number; mime?: EvidenceMime; file?: boolean } = {},
) {
  const data = new Uint8Array(bytes).map((_, i) => i % 251);
  const row: ReviewEvidenceRow = {
    id: crypto.randomUUID(),
    sessionId: owner.id,
    stepId: 'refund',
    mime,
    bytes,
    width: 1,
    height: 1,
    sha: owner.testedSha,
    sha256: sha256(data),
    createdAt: '2026-10-28T10:00:00.000Z',
  };
  if (file) await writeEvidenceFile(path.join(f.dataDir, 'review', 'evidence'), row, data);
  f.core.services.store.reviewEvidence.insert(row);
  return { row, base64: Buffer.from(data).toString('base64') };
}

async function setUp(f: BridgeFixture, { findings = true } = {}) {
  await f.app.mcp.setEnabled({ enabled: true });
  if (findings) await f.app.mcp.sources.set({ source: 'findings', enabled: true });
  const shop = await project(f, 'shop');
  const other = await project(f, 'other');
  return { shop, other, inShop: () => agent(f, { root: shop.root }) };
}

describe('bridge.findings', () => {
  const f = useBridge();

  it('invisible while the source is off', async () => {
    const { shop, inShop } = await setUp(f, { findings: false });
    const filed = finding(f, session(f, shop.id));
    const a = await inShop();
    expect(a.tools).not.toContain('list_findings');
    expect(a.tools).not.toContain('get_finding');
    const off = { code: 'INVALID_INPUT', data: { reason: 'sourceOff' } };
    await expect(a.bridge.bridge.findings.list({})).rejects.toMatchObject(off);
    await expect(a.bridge.bridge.findings.get({ findingId: filed.id })).rejects.toMatchObject(off);

    await f.app.mcp.sources.set({ source: 'findings', enabled: true });
    await expect(a.bridge.bridge.findings.list({})).resolves.toHaveLength(1);
    expect((await inShop()).tools).toEqual(expect.arrayContaining(['list_findings', 'get_finding']));

    // Turned off while the agent is connected: the next call is refused.
    await f.app.mcp.sources.set({ source: 'findings', enabled: false });
    await expect(a.bridge.bridge.findings.get({ findingId: filed.id })).rejects.toMatchObject(off);
  });

  it("only the Project's sessions", async () => {
    const { shop, other, inShop } = await setUp(f);
    const first = session(f, shop.id, { title: 'Add bulk refunds' });
    const second = session(f, shop.id);
    const older = finding(f, first, { createdAt: at(1) });
    const posted = finding(f, first, {
      createdAt: at(3),
      posted: [{ as: 'comment', url: 'https://github.com/acme/shop/pull/1#c', at: at(4) }],
    });
    const newest = finding(f, second, { createdAt: at(5), stepId: 'gone' });
    const elsewhere = finding(f, session(f, other.id));
    const unlinked = finding(f, session(f, null));

    const a = await inShop();
    const listed = await a.bridge.bridge.findings.list({});
    expect(listed.map((item) => item.id)).toEqual([newest.id, posted.id, older.id]);
    expect(listed[1]).toEqual({
      id: posted.id,
      title: 'Refunding fails',
      pull: { number: first.number, title: 'Add bulk refunds' },
      step: { title: 'Refund an order' },
      sha: first.testedSha,
      url: 'http://pr-128.shop.localhost:8180/orders',
      createdAt: at(3),
      counts: { requests: 0, diffTables: 0 },
      posted: true,
    });
    // A step no longer in the session has no title to show.
    expect(listed[0]).toMatchObject({ step: null, posted: false });
    expect((await a.bridge.bridge.findings.list({ pull: first.number })).map((item) => item.id)).toEqual([
      posted.id,
      older.id,
    ]);
    expect(await a.bridge.bridge.findings.list({ limit: 1 })).toHaveLength(1);

    // Another Project's finding, one in no Project and an unknown id get one answer, which names none of them.
    const errors: unknown[] = [];
    for (const findingId of [elsewhere.id, unlinked.id, uuidv7()])
      errors.push(await a.bridge.bridge.findings.get({ findingId }).catch((error: unknown) => error));
    expect(errors[0]).toMatchObject({ code: 'NOT_FOUND' });
    for (const error of errors) {
      expect(error).toMatchObject({
        code: (errors[0] as { code: string }).code,
        message: (errors[0] as { message: string }).message,
      });
      expect(JSON.stringify(error)).not.toContain(elsewhere.id);
    }

    // An agent in no Project has no findings at all.
    const outside = await agent(f, { root: null });
    expect(outside.tools).not.toContain('list_findings');
    await expect(outside.bridge.bridge.findings.list({})).resolves.toEqual([]);
    await expect(outside.bridge.bridge.findings.get({ findingId: unlinked.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    const activity = (await f.app.mcp.activity.list({})).filter((entry) => entry.tool === 'get_finding');
    expect(activity[0]).toMatchObject({ target: elsewhere.id, status: 'error', reason: 'NOT_FOUND' });
  });

  // Review of #435, item 2: the page as review kept it, with secret-looking query keys dropped, as capture drops their
  // values, and secret shapes redacted.
  it("redacts the finding's page", async () => {
    const { shop, inShop } = await setUp(f);
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const filed = finding(f, session(f, shop.id), {
      url: `http://pr-128.shop.localhost:8180/orders/${jwt}?token=abc&page=2&api%5Fkey=x&_token=y&sort=…#top`,
    });
    const a = await inShop();
    const expected = 'http://pr-128.shop.localhost:8180/orders/[redacted]?page=2&sort=…#top';
    expect((await a.bridge.bridge.findings.list({}))[0]?.url).toBe(expected);
    expect((await a.bridge.bridge.findings.get({ findingId: filed.id })).finding.url).toBe(expected);
  });

  it('requests and diff only when included, cut to the caps', async () => {
    const { shop, inShop } = await setUp(f);
    const body = { type: 'application/json', bytes: 20_000, text: 'é'.repeat(10_000), truncated: false };
    const heavy = request(0, {
      request: { headers: [], body },
      response: { headers: [], body: { ...body, text: 'x'.repeat(20_000) } },
      queries: Array.from({ length: 150 }, (_, i) => ({
        sql: `select ${i}`,
        bindings: [],
        timeMs: 1,
        connection: 'pgsql',
      })),
      logs: Array.from({ length: 120 }, (_, i) => ({
        level: 'info' as const,
        message: `line ${i}`,
        context: null,
        channel: null,
        at: at(0),
      })),
      counts: { queries: 150, slow: 0, logs: 120, errors: 0, mail: 0, jobs: 0 },
    });
    const visitor = request(1, { via: 'share', visitor: '192.168.1.20' });
    const rest = Array.from({ length: 24 }, (_, i) => request(i + 2));
    const kept = diff(2, 3);
    const filed = finding(f, session(f, shop.id), {
      requests: [heavy, visitor, ...rest],
      requestsOmitted: 7,
      diff: kept,
    });
    const a = await inShop();

    expect(await a.bridge.bridge.findings.get({ findingId: filed.id })).toEqual({
      finding: {
        id: filed.id,
        title: 'Refunding fails',
        description: 'It shows a 500.',
        pull: { number: expect.any(Number) as number, title: expect.any(String) as string },
        step: { title: 'Refund an order' },
        sha: filed.sha,
        url: filed.url,
        createdAt: filed.createdAt,
      },
      requests: null,
      requestsOmitted: 0,
      diff: null,
      screenshot: null,
    });
    // The list counts what get would send: a share's visitors' records are other people's (plan Q7).
    expect((await a.bridge.bridge.findings.list({}))[0]?.counts).toEqual({ requests: 25, diffTables: 2 });

    const got = await a.bridge.bridge.findings.get({ findingId: filed.id, include: ['requests', 'diff'] });
    expect(got.diff).toEqual(kept);
    expect(got.requests).toHaveLength(MCP_FINDING_REQUESTS_MAX);
    expect(got.requests?.map((r) => r.requestId)).toEqual(
      [heavy, ...rest].slice(0, MCP_FINDING_REQUESTS_MAX).map((r) => r.requestId),
    );
    expect(got.requests?.some((r) => r.via === 'share')).toBe(false);
    // 7 left out when it was filed, the visitor's, and the 5 past the first 20.
    expect(got.requestsOmitted).toBe(7 + 1 + 5);

    const cut = got.requests![0]!;
    expect(Buffer.byteLength(cut.request.body!.text!)).toBeLessThanOrEqual(8 * 1024);
    expect(cut.request.body).toMatchObject({ bytes: 20_000, truncated: true });
    expect(cut.response?.body?.text).toBe('x'.repeat(8 * 1024));
    expect(cut.queries).toHaveLength(100);
    expect(cut.logs).toHaveLength(100);
    expect(cut.truncated).toEqual({ body: true, queries: true, logs: true });
    // The counts say how many there were.
    expect(cut.counts).toMatchObject({ queries: 150, logs: 120 });
    expect(got.requests![1]).toEqual(rest[0]);
  });

  it('a screenshot over 1 MiB becomes a note', async () => {
    const { shop, inShop } = await setUp(f);
    const owner = session(f, shop.id);
    const small = await screenshot(f, owner, { bytes: 2048 });
    const jpeg = await screenshot(f, owner, { mime: 'image/jpeg' });
    const large = await screenshot(f, owner, { bytes: MCP_SCREENSHOT_MAX_BYTES + 1, file: false });
    const webp = await screenshot(f, owner, { mime: 'image/webp' });
    const missing = await screenshot(f, owner, { file: false });
    const a = await inShop();
    const shot = async (evidence: { row: ReviewEvidenceRow }) => {
      const filed = finding(f, owner, { evidenceId: evidence.row.id });
      return (await a.bridge.bridge.findings.get({ findingId: filed.id, include: ['screenshot'] }))
        .screenshot;
    };

    expect(await shot(small)).toEqual({ mime: 'image/png', base64: small.base64 });
    expect(await shot(jpeg)).toEqual({ mime: 'image/jpeg', base64: jpeg.base64 });
    expect(await shot(large)).toBeNull();
    // MCP clients take PNG and JPEG; a file that is gone is no screenshot, and its row stays (a read changes nothing).
    expect(await shot(webp)).toBeNull();
    expect(await shot(missing)).toBeNull();
    expect(f.core.services.store.reviewEvidence.get(missing.row.id)).not.toBeNull();
    // Not asked for, not read.
    const filed = finding(f, owner, { evidenceId: small.row.id });
    expect((await a.bridge.bridge.findings.get({ findingId: filed.id })).screenshot).toBeNull();
  });

  it("fits the bridge's line: the diff first, then records, then the screenshot", async () => {
    const { shop, inShop } = await setUp(f);
    const owner = session(f, shop.id);
    // About 920 KB of diff, 1.4 MB of screenshot as base64, and 20 records of about 110 KB each: 4.5 MB in all.
    const big = diff(10, 100, 900);
    const image = await screenshot(f, owner, { bytes: MCP_SCREENSHOT_MAX_BYTES });
    const queries = Array.from({ length: 100 }, (_, i) => ({
      sql: `select ${i} -- ${'q'.repeat(1000)}`,
      bindings: [],
      timeMs: 1,
      connection: 'pgsql',
    }));
    const records = Array.from({ length: 20 }, (_, i) => request(i, { queries }));
    const filed = finding(f, owner, { evidenceId: image.row.id, requests: records, diff: big });
    const a = await inShop();

    const all = await a.bridge.bridge.findings.get({
      findingId: filed.id,
      include: ['requests', 'diff', 'screenshot'],
    });
    expect(Buffer.byteLength(JSON.stringify(all))).toBeLessThanOrEqual(MCP_BRIDGE_SERVER_LINE_MAX);
    expect(all.diff).toEqual(big);
    expect(all.screenshot).toBeNull();
    expect(all.requests?.length).toBeGreaterThan(0);
    expect(all.requestsOmitted).toBeGreaterThan(0);
    expect((all.requests?.length ?? 0) + all.requestsOmitted).toBe(20);
    // The oldest are kept.
    expect(all.requests?.map((r) => r.requestId)).toEqual(
      records.slice(0, all.requests?.length).map((r) => r.requestId),
    );

    // Asked for alone, it comes.
    const alone = await a.bridge.bridge.findings.get({ findingId: filed.id, include: ['screenshot'] });
    expect(alone.screenshot).toEqual({ mime: 'image/png', base64: image.base64 });
  });
});

// Code outside src/applets never imports an applet: the bridge finds review's findings by the file's name.
describe('the sources applets lend the bridge', () => {
  it("finds review's mcp.ts at build time", () => {
    expect(mcpSources().findings).toBe(review.findings);
  });

  it('a source lent twice, or a file lending nothing, is a build mistake', () => {
    expect(() =>
      collectMcpSources({ 'a/mcp.ts': { default: review }, 'b/mcp.ts': { default: review } }),
    ).toThrow(/lent twice/);
    expect(() => collectMcpSources({ 'a/mcp.ts': {} })).toThrow(/lends the agent bridge nothing/);
  });
});
