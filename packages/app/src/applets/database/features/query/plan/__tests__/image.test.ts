import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { savePlan } from '../export';
import { flameSvg, type FlameColors } from '../image';
import { analyzedPlan, node, plan } from './fixtures';

// WP 5.9 plan Task F2b: the flame graph as a standalone SVG and as a PNG. Every label is the database's text, so the
// SVG escapes it, and it holds no script, foreignObject or external reference (review of #182, "For F2").

vi.mock('#app/shared/svg', async (original) => ({
  ...(await original<typeof import('#app/shared/svg')>()),
  svgToPng: vi.fn(() => Promise.resolve('iVBORw0KGgo=')),
}));

const COLORS: FlameColors = {
  background: '#ffffff',
  text: '#111113',
  fill: '#0a0a0c0f',
  highlight: '#fbf3dc',
  line: '#0a0a0c14',
};

const parse = (svg: string): Document => new DOMParser().parseFromString(svg, 'image/svg+xml');

afterEach(() => {
  vi.clearAllMocks();
});

describe('flameSvg', () => {
  it('is a standalone SVG with no external references, that parses', () => {
    const svg = flameSvg(analyzedPlan([{ nodeId: 'n3', kind: 'seqScanLarge', ratio: null }]), 'time', COLORS);
    const doc = parse(svg);
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.documentElement.tagName).toBe('svg');
    expect(doc.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    expect(svg).not.toMatch(/<script|foreignObject|href=|url\(|@import/i);
    // A rect per step, its full label in a title, and the highlighted step in the highlight colour.
    expect(doc.getElementsByTagName('title')).toHaveLength(4);
    expect(svg).toContain('Seq Scan');
    expect(svg).toContain(`fill="${COLORS.highlight}"`);
  });

  it('escapes a relation named </text><script>', () => {
    const hostile = '</text><script>alert(1)</script>&"\'';
    const relation = {
      connectionId: 'c',
      database: null,
      schema: null,
      name: hostile,
      kind: 'table',
    } as const;
    const svg = flameSvg(
      plan(node('a', { type: '<b>Seq Scan</b>', relation, totalCost: 1 }), { analyzed: false }),
      'time',
      COLORS,
    );
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<b>');
    expect(svg).toContain('&lt;/text&gt;&lt;script&gt;');
    const doc = parse(svg);
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.getElementsByTagName('script')).toHaveLength(0);
    expect(doc.getElementsByTagName('title')[0]?.textContent).toContain(hostile);
  });

  it('drops characters XML can’t hold, and escapes the colours too', () => {
    const svg = flameSvg(plan(node('a', { type: 'Scan\u0000\u001b' })), 'cost', {
      ...COLORS,
      fill: '"/><script>',
    });
    expect(svg.includes('\u0000') || svg.includes('\u001b')).toBe(false);
    expect(svg).not.toContain('<script');
    expect(parse(svg).getElementsByTagName('parsererror')).toHaveLength(0);
  });
});

describe('savePlan', () => {
  function context(path: string): { ctx: Parameters<typeof savePlan>[0]; exported: unknown[] } {
    const exported: unknown[] = [];
    const ctx = {
      core: { explain: { export: (params: unknown) => void exported.push(params) } } as unknown as CoreClient,
      platform: { saveFile: () => Promise.resolve(path), isElectron: true, platform: 'darwin' },
      dialogs: { prompt: () => Promise.resolve(null) },
      toasts: { show: () => undefined },
      i18n: { t: (key: string) => key },
    } as unknown as Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;
    return { ctx, exported };
  }

  it('exports the flame graph as SVG through explain.export', async () => {
    const { ctx, exported } = context('/home/me/plan.svg');
    expect(await savePlan(ctx, analyzedPlan(), 'svg', 'time')).toBe(true);
    expect(exported).toEqual([
      { path: '/home/me/plan.svg', format: 'svg', data: expect.stringContaining('<svg') as unknown },
    ]);
  });

  it('exports the flame graph as PNG through explain.export, base64', async () => {
    const { ctx, exported } = context('/home/me/plan.png');
    expect(await savePlan(ctx, analyzedPlan(), 'png', 'cost')).toBe(true);
    expect(exported).toEqual([{ path: '/home/me/plan.png', format: 'png', data: 'iVBORw0KGgo=' }]);
  });
});
