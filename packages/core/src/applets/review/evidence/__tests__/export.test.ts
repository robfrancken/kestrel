import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore } from '#core/index';
import { captureRow, harness, sha, shop, type Harness } from '#core/applets/review/__tests__/fakes';
import { sniff } from '../sniff';
import { strip } from '../strip';
import { base64, fixture } from './images';

// Review Phase 2 plan §3.4, "Export": the core makes <owner>-<name>-<number>-<sha7>/ inside a folder the user just
// chose (a `folder` grant), never writes into a folder that exists, names the images <nn>-<stepId>.<ext> and writes a
// report.md escaped as posted text is. No file name comes from the user or from GitHub.

let root: string;
let out: string;
let h: Harness;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-review-export-')));
  out = path.join(root, 'chosen');
  mkdirSync(out);
  h = harness(undefined, path.join(root, 'data', 'review', 'evidence'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function testedSession() {
  const pull = h.github.pullRequests[0]!;
  pull.title = 'Refunds | <img src=x onerror=alert(1)> for @acme/qa';
  const session = await h.service.sessions.start(
    { repository: shop, number: 128, checklist: { kind: 'file', id: 'smoke' } },
    h.signal,
  );
  h.service.sessions.update(session.id, {
    target: { kind: 'url', url: 'https://staging.example.com/orders?token=secret' },
    environment: { browser: 'Chrome 130' },
  });
  h.service.sessions.setStep({
    sessionId: session.id,
    stepId: 'refunds',
    result: 'fail',
    note: 'Second refund | <b>fails</b>\nwith a 500',
  });
  const add = (name: string, stepId: string) => {
    h.clock.now = new Date(h.clock.now.getTime() + 1000);
    return h.service.evidence.add({ sessionId: session.id, stepId, data: base64(fixture(name)) });
  };
  const shots = [
    await add('photo-gps.jpg', 'refunds'),
    await add('phone.png', 'sign-in-as-the-seeded-admin'),
    await add('meta.webp', 'refunds'),
  ];
  return { session, shots };
}

describe('review.evidence.export', () => {
  it("writes the stripped images in the checklist's order and a report, into a new folder", async () => {
    const { session } = await testedSession();
    const result = await h.service.evidence.export(session.id, { chosen: out, real: out });
    const folder = path.join(out, `acme-shop-128-${sha('a').slice(0, 7)}`);
    expect(result).toEqual({ folder, files: 4 });
    expect(readdirSync(folder).sort()).toEqual([
      '01-sign-in-as-the-seeded-admin.png',
      '02-refunds.jpg',
      '03-refunds.webp',
      'report.md',
    ]);
    const jpeg = fixture('photo-gps.jpg');
    expect(new Uint8Array(readFileSync(path.join(folder, '02-refunds.jpg')))).toEqual(
      strip(jpeg, sniff(jpeg)),
    );
  });

  it("puts the commit, base, target, tester, OS, browser, the checklist's table and the images in the report", async () => {
    const { session } = await testedSession();
    const { folder } = await h.service.evidence.export(session.id, { chosen: out, real: out });
    const report = readFileSync(path.join(folder, 'report.md'), 'utf8');
    expect(report).toContain(`acme/shop#128`);
    expect(report).toContain(sha('a'));
    expect(report).toContain('Base: main');
    // Without the query, which may hold a token.
    expect(report).toContain('https://staging.example.com/orders');
    expect(report).not.toContain('secret');
    expect(report).toContain('@ana');
    expect(report).toContain('macOS 26');
    expect(report).toContain('Chrome 130');
    expect(report).toContain('Checklist: Smoke test');
    expect(report).toContain(
      '| Refund two orders at once | Failed | Second refund \\| &lt;b>fails&lt;/b> with a 500 | 02-refunds.jpg, 03-refunds.webp |',
    );
    expect(report).toContain(
      '| Sign in as the seeded admin | Not tested |  | 01-sign-in-as-the-seeded-admin.png |',
    );
  });

  it("escapes the pull request's title as posted text, and never mentions anyone from it", async () => {
    const { session } = await testedSession();
    const { folder } = await h.service.evidence.export(session.id, { chosen: out, real: out });
    const report = readFileSync(path.join(folder, 'report.md'), 'utf8');
    expect(report).not.toContain('<img');
    expect(report).toContain('Refunds \\| &lt;img src=x onerror=alert(1)> for @‌' + 'acme/qa');
  });

  it('labels a screenshot taken on an earlier commit, after Start over moved it', async () => {
    const { session } = await testedSession();
    h.github.pullRequests[0]!.headSha = sha('b');
    const next = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'file', id: 'smoke' }, restart: true },
      h.signal,
    );
    const { folder } = await h.service.evidence.export(next.id, { chosen: out, real: out });
    expect(path.basename(folder)).toBe(`acme-shop-128-${sha('b').slice(0, 7)}`);
    const report = readFileSync(path.join(folder, 'report.md'), 'utf8');
    expect(report).toContain(`02-refunds.jpg (from ${session.testedSha.slice(0, 7)})`);
  });

  it('adds -2 … -20 rather than write into a folder that exists, and then stops', async () => {
    const { session } = await testedSession();
    const first = await h.service.evidence.export(session.id, { chosen: out, real: out });
    const second = await h.service.evidence.export(session.id, { chosen: out, real: out });
    expect(second.folder).toBe(`${first.folder}-2`);
    for (let n = 3; n <= 20; n++) mkdirSync(`${first.folder}-${n}`);
    await expect(h.service.evidence.export(session.id, { chosen: out, real: out })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    // A link where the folder would go counts as taken, and is never followed.
    rmSync(`${first.folder}-20`, { recursive: true });
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, `${first.folder}-20`);
    await expect(h.service.evidence.export(session.id, { chosen: out, real: out })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('answers with the folder as the user chose it, and writes into the real one', async () => {
    const { session } = await testedSession();
    const link = path.join(root, 'link');
    symlinkSync(out, link);
    const { folder } = await h.service.evidence.export(session.id, { chosen: link, real: out });
    expect(folder.startsWith(link)).toBe(true);
    expect(readdirSync(out)).toEqual([path.basename(folder)]);
  });

  it("writes each capture's console and network numbered as its screenshot, one entry per line (Phase 3 §3.1.6)", async () => {
    const { session, shots } = await testedSession();
    h.store.reviewCaptures.insert(
      captureRow(session, 'refunds', {
        evidenceId: shots[2]!.id,
        url: 'https://staging.example.com/orders?token=…',
        console: [
          {
            level: 'error',
            text: 'Refund failed\n2026-10-21T10:00:00Z log forged\tline',
            source: { url: 'https://staging.example.com/app.js', line: 3 },
            at: '2026-10-21T10:00:00Z',
          },
        ],
        dropped: { console: 4, network: 0 },
        network: [
          {
            method: 'POST',
            url: 'https://staging.example.com/api/refunds?id=…',
            type: 'Fetch',
            status: 500,
            mime: 'application/json',
            bytes: 12,
            ms: 3.5,
            failed: null,
            blocked: false,
            requestId: null,
          },
        ],
      }),
    );
    h.store.reviewCaptures.insert(captureRow(session, 'refunds'));

    const { folder, files } = await h.service.evidence.export(session.id, { chosen: out, real: out });
    expect(files).toBe(8);
    expect(readdirSync(folder)).toEqual(
      expect.arrayContaining([
        '03-refunds-console.txt',
        '03-refunds-network.tsv',
        '04-refunds-console.txt',
        '04-refunds-network.tsv',
      ]),
    );
    expect(readFileSync(path.join(folder, '03-refunds-console.txt'), 'utf8').split('\n')).toEqual([
      `# https://staging.example.com/orders?token=… at 2026-10-28T10:00:00.000Z, commit ${session.testedSha}`,
      '# 4 older entries left out',
      '2026-10-21T10:00:00Z error Refund failed 2026-10-21T10:00:00Z log forged line (https://staging.example.com/app.js:3)',
      '',
    ]);
    expect(readFileSync(path.join(folder, '03-refunds-network.tsv'), 'utf8').split('\n')).toEqual([
      'method\turl\tstatus\ttype\tmime\tbytes\tms\tfailed\tblocked\trequestId',
      'POST\thttps://staging.example.com/api/refunds?id=…\t500\tFetch\tapplication/json\t12\t3.5\t\tfalse\t',
      '',
    ]);
    const report = readFileSync(path.join(folder, 'report.md'), 'utf8');
    expect(report).toContain(
      '| 02-refunds.jpg, 03-refunds.webp, 03-refunds-console.txt, 03-refunds-network.tsv, 04-refunds-console.txt, 04-refunds-network.tsv |',
    );
  });

  it('replaces every control character, and keeps a TSV cell from being read as a formula (security review of #365)', async () => {
    const { session } = await testedSession();
    h.store.reviewCaptures.insert(
      captureRow(session, 'refunds', {
        console: [
          {
            level: 'log',
            text: 'a\u000bb\u000cc\u0085d\u001b[31me\u0000f\u2028g',
            source: null,
            at: '2026-10-21T10:00:00Z',
          },
        ],
        network: [
          {
            method: 'GET',
            url: 'https://staging.example.com/a',
            type: 'Fetch',
            status: null,
            mime: '@SUM(1)',
            bytes: null,
            ms: null,
            failed: '=HYPERLINK("https://evil.example")',
            blocked: true,
            requestId: null,
          },
        ],
      }),
    );
    const { folder } = await h.service.evidence.export(session.id, { chosen: out, real: out });
    const name = readdirSync(folder).find((file) => file.endsWith('-console.txt'))!;
    expect(readFileSync(path.join(folder, name), 'utf8').split('\n')[1]).toBe(
      '2026-10-21T10:00:00Z log a b c d [31me f g',
    );
    const row = readFileSync(path.join(folder, name.replace('-console.txt', '-network.tsv')), 'utf8').split(
      '\n',
    )[1];
    expect(row).toBe(
      'GET\thttps://staging.example.com/a\t\tFetch\t\'@SUM(1)\t\t\t\'=HYPERLINK("https://evil.example")\ttrue\t',
    );
  });

  it('skips an image whose file is gone, and writes only the report for a session without any', async () => {
    const { session, shots } = await testedSession();
    rmSync(path.join(h.evidenceDir, `${shots[0]!.id}.jpg`));
    const { folder, files } = await h.service.evidence.export(session.id, { chosen: out, real: out });
    expect(files).toBe(3);
    expect(readdirSync(folder)).not.toContain('02-refunds.jpg');

    const other = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    expect((await h.service.evidence.export(other.id, { chosen: out, real: out })).files).toBe(1);
  });
});

describe('the review.evidence.export handler', () => {
  it('needs a folder the user chose in the folder dialog', async () => {
    const core = startCore({
      parentPort: null,
      paths: {
        dataDir: path.join(root, 'data'),
        tempDir: path.join(root, 'tmp'),
        logsDir: path.join(root, 'logs'),
      },
      logger: silentLogger,
      validateResults: true,
    });
    try {
      const [a, b] = createMemoryPair();
      core.connect(b);
      const client = createCoreClient(a, { windowId: 'w1', validateResults: true });
      const exported = () => client.review.evidence.export({ sessionId: 'nope', path: out });
      await expect(exported()).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notChosen' },
      });
      await pathGrantsOf(core.services).grant('write', [out]);
      await expect(exported()).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notChosen' },
      });
      await pathGrantsOf(core.services).grant('folder', [out]);
      // Past the grant: the session is the next thing it checks.
      await expect(exported()).rejects.toMatchObject({ code: 'NOT_FOUND' });
      // The app's own folders never count, even when chosen.
      const data = path.join(root, 'data');
      await pathGrantsOf(core.services).grant('folder', [data]);
      await expect(client.review.evidence.export({ sessionId: 'nope', path: data })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'appData' },
      });
    } finally {
      core.close();
    }
  });
});
