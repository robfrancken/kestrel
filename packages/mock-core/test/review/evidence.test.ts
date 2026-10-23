import { afterEach, describe, expect, it } from 'vitest';

import { reviewScenario, sessionOf } from './helpers';

// Review Phase 2 plan §3.4 in the mock: types from the bytes, the size from the header, and the refusals the UI shows.

let close: (() => void) | null = null;
afterEach(() => close?.());

function start() {
  const ctx = reviewScenario();
  close = ctx.close;
  return ctx.core;
}

const b64 = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));
/** A PNG header of the given size (enough for the mock, which reads only IHDR). */
const png = (width: number, height: number): string =>
  b64([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    (width >>> 24) & 255,
    (width >>> 16) & 255,
    (width >>> 8) & 255,
    width & 255,
    (height >>> 24) & 255,
    (height >>> 16) & 255,
    (height >>> 8) & 255,
    height & 255,
    8,
    6,
    0,
    0,
    0,
  ]);

describe('evidence in the mock', () => {
  it('keeps a PNG with its size and the commit it was taken on, and counts it on its step', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    const added = await core.review.evidence.add({
      sessionId: vat.id,
      stepId: 'refunds',
      data: png(1440, 900),
    });
    expect(added).toMatchObject({ mime: 'image/png', width: 1440, height: 900, sha: vat.testedSha });
    expect(
      (await core.review.sessions.get({ sessionId: vat.id })).steps.find((s) => s.id === 'refunds')!.evidence,
    ).toBe(3);
    expect((await core.review.evidence.get({ evidenceId: added.id })).data).toBe(png(1440, 900));
    await core.review.evidence.remove({ evidenceId: added.id });
    expect(await core.review.evidence.list({ sessionId: vat.id })).toHaveLength(2);
  });

  it('refuses an SVG, a GIF and an image too large to show', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    const add = (data: string) => core.review.evidence.add({ sessionId: vat.id, stepId: 'refunds', data });
    await expect(add(btoa('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).rejects.toMatchObject({
      data: { reason: 'unsupportedImage' },
    });
    await expect(add(btoa('GIF89a\u0001\u0000\u0001\u0000'))).rejects.toMatchObject({
      data: { reason: 'unsupportedImage' },
    });
    await expect(add(png(30_000, 30_000))).rejects.toMatchObject({ data: { reason: 'tooManyPixels' } });
    await expect(
      core.review.evidence.add({ sessionId: vat.id, stepId: 'nope', data: png(1, 1) }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('exports into a new folder each time, never over an earlier one', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    const first = await core.review.evidence.export({ sessionId: vat.id, path: '/Users/ana/Desktop' });
    expect(first).toEqual({ folder: '/Users/ana/Desktop/acme-shop-131-5c4d3e2', files: 3 });
    const second = await core.review.evidence.export({ sessionId: vat.id, path: '/Users/ana/Desktop/' });
    expect(second.folder).toBe('/Users/ana/Desktop/acme-shop-131-5c4d3e2-2');
  });

  it('removes the screenshots with their session', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    const [shot] = await core.review.evidence.list({ sessionId: vat.id });
    await core.review.sessions.remove({ sessionId: vat.id });
    await expect(core.review.evidence.get({ evidenceId: shot!.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
