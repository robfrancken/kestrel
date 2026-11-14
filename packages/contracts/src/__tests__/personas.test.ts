import { describe, expect, it } from 'vitest';

import {
  BrowserChangeSchema,
  CORE_METHODS,
  MAIN_METHODS,
  PERSONA_LOGIN_FAILURES,
  PERSONAS_MAX,
  PersonaSchema,
  ReviewBrowserSchema,
  ReviewCaptureSchema,
  ReviewCaptureSummarySchema,
  SitesProjectSectionSchema,
} from '#contracts/index';

// Review Phase 3 plan §3.6 (WP 14.16, RV18, 2.69.0): test personas and base vs branch side by side. The project
// file's `sites` section lists the personas and the command that prints a one-time login URL for one; a renderer
// sees persona ids and labels only, and the URL goes core → main in main.reviewWindow.open's `url`.

const login = ['{php}', 'artisan', 'dev:login', '{persona}'];
const list = [
  { id: 'admin', label: 'Admin', detail: 'Every permission' },
  { id: 'customer', label: 'Customer' },
];
const personas = (patch: Record<string, unknown>) =>
  SitesProjectSectionSchema.safeParse({ personas: { list, login, ...patch } });

describe("the project file's personas", () => {
  it('lists personas and the login command, and keeps keys this version doesn’t know', () => {
    const parsed = SitesProjectSectionSchema.parse({ personas: { list, login, later: 1 } });
    expect(parsed.personas).toEqual({ list, login, later: 1 });
  });

  it('spells an id in lowercase letters, digits and dashes, at most 32, each once', () => {
    for (const id of ['Admin', '-admin', 'a b', 'a'.repeat(33), '{persona}'])
      expect(personas({ list: [{ id, label: 'X' }] }).success, id).toBe(false);
    expect(personas({ list: [{ id: 'a'.repeat(32), label: 'X' }] }).success).toBe(true);
    expect(personas({ list: [list[0], { ...list[0], label: 'Again' }] }).success).toBe(false);
  });

  it(`lists 1 to ${PERSONAS_MAX}, each labelled on one line`, () => {
    expect(personas({ list: [] }).success).toBe(false);
    const many = Array.from({ length: PERSONAS_MAX + 1 }, (_, n) => ({ id: `p${n}`, label: `P${n}` }));
    expect(personas({ list: many.slice(0, PERSONAS_MAX) }).success).toBe(true);
    expect(personas({ list: many }).success).toBe(false);
    for (const label of ['', 'Two\nlines', 'x'.repeat(65)])
      expect(personas({ list: [{ id: 'a', label }] }).success).toBe(false);
  });

  it('runs a recipe command that takes {persona}', () => {
    expect(personas({ login: ['{php}', 'artisan', 'dev:login', '--as={persona}'] }).success).toBe(true);
    expect(personas({ login: ['{php}', 'artisan', 'dev:login'] }).success).toBe(false);
    expect(personas({ login: ['/bin/sh', '-c', 'echo {persona}'] }).success).toBe(false);
    expect(personas({ login: ['{persona}'] }).success).toBe(false);
  });

  it('keeps passwords out of the file, a persona included', () => {
    expect(personas({ list: [{ id: 'admin', label: 'Admin', password: 'secret' }] }).success).toBe(false);
  });

  it('names why a login gave no URL, never with its output', () => {
    expect(PERSONA_LOGIN_FAILURES).toEqual(['exit', 'timeout', 'tooLong', 'notUrl', 'otherOrigin']);
  });
});

describe("the review window's personas and side by side", () => {
  const browser = {
    id: 'b1',
    sessionId: 's1',
    url: 'http://pr-128.shop.localhost:8180/orders?page=…',
    loopback: ['pr-128.shop.localhost:8180', 'pr-128-base.shop.localhost:8180'],
    hosts: [],
    blocked: [],
    overlay: false,
  };

  it('opens as a persona, beside the base site, or both', () => {
    const open = CORE_METHODS['review.browser.open'].params;
    expect(open.parse({ sessionId: 's1' })).toEqual({ sessionId: 's1' });
    const both = { sessionId: 's1', persona: 'admin', baseSiteId: 'site-9' };
    expect(open.parse(both)).toEqual(both);
    expect(open.safeParse({ sessionId: 's1', persona: 'Admin' }).success).toBe(false);
    expect(open.safeParse({ sessionId: 's1', loginUrl: 'http://x.localhost/' }).success).toBe(false);
  });

  it('answers with the persona and the base view, or neither as before', () => {
    expect(ReviewBrowserSchema.parse(browser)).toEqual(browser);
    const signedIn = {
      ...browser,
      persona: { id: 'admin', label: 'Admin' },
      base: { siteId: 'site-9', url: 'http://pr-128-base.shop.localhost:8180/orders?page=…' },
    };
    expect(ReviewBrowserSchema.parse(signedIn)).toEqual(signedIn);
    expect(ReviewBrowserSchema.parse({ ...signedIn, persona: { ...signedIn.persona, detail: 'x' } })).toEqual(
      signedIn,
    );
  });

  it('lists the personas as ids and labels, never the login command', () => {
    const result = CORE_METHODS['review.browser.personas'].result;
    expect(result.parse([{ id: 'admin', label: 'Admin', detail: 'Every permission' }])).toEqual([
      { id: 'admin', label: 'Admin', detail: 'Every permission' },
    ]);
    expect(PersonaSchema.parse({ id: 'admin', label: 'Admin', login })).toEqual({
      id: 'admin',
      label: 'Admin',
    });
    expect(result.safeParse(Array.from({ length: PERSONAS_MAX + 1 }, () => list[1])).success).toBe(false);
  });

  it('syncs one view to the other, from either side', () => {
    const sync = CORE_METHODS['review.browser.sync'].params;
    expect(sync.parse({ browserId: 'b1', from: 'base' })).toEqual({ browserId: 'b1', from: 'base' });
    expect(sync.safeParse({ browserId: 'b1', from: 'left' }).success).toBe(false);
    expect(MAIN_METHODS['main.reviewWindow.sync'].params.parse({ browserId: 'b1', from: 'branch' })).toEqual({
      browserId: 'b1',
      from: 'branch',
    });
  });

  it('captures both views, each labelled with its side', () => {
    const evidence = {
      id: 'e1',
      sessionId: 's1',
      stepId: 'st1',
      mime: 'image/png',
      bytes: 10,
      width: 1,
      height: 1,
      sha: 'a'.repeat(40),
      createdAt: '2026-11-14T10:00:00.000Z',
    };
    const capture = {
      id: 'c1',
      sessionId: 's1',
      stepId: 'st1',
      evidenceId: 'e1',
      sha: 'a'.repeat(40),
      url: browser.url,
      counts: { console: 0, errors: 0, requests: 0, failed: 0 },
      createdAt: evidence.createdAt,
    };
    const result = CORE_METHODS['review.browser.capture'].result;
    expect(result.parse({ evidence, capture })).toEqual({ evidence, capture });
    const both = {
      evidence,
      capture: { ...capture, side: 'branch' },
      base: {
        evidence: { ...evidence, id: 'e2' },
        capture: { ...capture, id: 'c2', evidenceId: 'e2', side: 'base' },
      },
    };
    expect(result.parse(both)).toEqual(both);
    expect(ReviewCaptureSummarySchema.safeParse({ ...capture, side: 'left' }).success).toBe(false);
    expect(
      ReviewCaptureSchema.parse({
        ...capture,
        console: [],
        network: [],
        dropped: { console: 0, network: 0 },
        side: 'base',
      }).side,
    ).toBe('base');
  });

  it("opens main's window with the base view, captures a side, and reports which view changed", () => {
    const open = MAIN_METHODS['main.reviewWindow.open'].params;
    const window = {
      browserId: 'b1',
      ownerWindowId: null,
      title: 'acme/shop #128 · Admin',
      url: 'http://pr-128.shop.localhost:8180/dev/login/admin?expires=1&signature=abc',
      base: { url: 'http://pr-128-base.shop.localhost:8180/' },
      proxy: { port: 51_234, username: 'b1', password: 'x'.repeat(43) },
      loopback: browser.loopback,
      hosts: [],
    };
    expect(open.parse(window)).toEqual(window);
    expect(open.safeParse({ ...window, base: { url: 'file:///etc/passwd' } }).success).toBe(false);
    const capture = MAIN_METHODS['main.reviewWindow.capture'].params;
    expect(capture.parse({ browserId: 'b1' })).toEqual({ browserId: 'b1' });
    expect(capture.parse({ browserId: 'b1', side: 'base' })).toEqual({ browserId: 'b1', side: 'base' });
    expect(BrowserChangeSchema.parse({ browserId: 'b1', reason: 'navigated', side: 'base' }).side).toBe(
      'base',
    );
  });
});
