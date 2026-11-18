import { CHART_EXPORT_MAX_BYTES, type ChartData, type ChartSpec } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import { svgToPng } from '#app/shared/svg';
import shellEn from '#app/shell/locales/en.json';
import type { FeatureContext } from '#app/shell/types';
import type { ChartSession, ChartStatus } from '../composables/session';
import { copyChartData, copyChartImage, saveChart } from '../export/save';
import en from '../locales/en.json';

// Exporting the chart (WP 5.15 plan §2.8, CHART-4): the save dialog (or the browser prompt) picks the path, and
// chart.export writes SVG or PNG there; a PNG too big for one message is drawn again at its own size, then refused with
// a toast. Copy puts a PNG, or the chart's data as tab-separated text, on the clipboard.

vi.mock('#app/shared/svg', async (original) => ({
  ...(await original<typeof import('#app/shared/svg')>()),
  svgToPng: vi.fn(() => Promise.resolve('iVBORw0KGgo=')),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.mocked(svgToPng).mockResolvedValue('iVBORw0KGgo=');
});

/** The locale's text, with its `{params}` filled in. */
function t(key: string, params: Record<string, unknown> = {}): string {
  const text = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], {
      ...en,
      ...shellEn,
    });
  const fill = (name: string): string => {
    const value = params[name];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  };
  return typeof text === 'string' ? text.replace(/\{(\w+)\}/g, (_, name: string) => fill(name)) : key;
}

const BARS: ChartSpec = { type: 'bar', x: 'status', series: [{ column: 'total', aggregate: 'sum' }] };
const BAR_DATA: ChartData = {
  axis: 'category',
  categories: ['open', 'a\tb\nc\\d\re', null],
  series: [{ xs: [], ys: [1234.5, null, 0.25] }],
  other: { rows: 7, ys: [42] },
  rows: 10,
  skipped: 0,
  sampling: null,
};

function sessionOf(
  options: { spec?: ChartSpec; data?: ChartData; status?: ChartStatus; drawn?: boolean } = {},
): ChartSession {
  return {
    status: shallowRef(options.status ?? 'ready'),
    spec: shallowRef(options.spec ?? BARS),
    data: shallowRef(options.data ?? BAR_DATA),
    drawn: shallowRef(options.drawn === false ? null : { size: { width: 640, height: 320 }, locale: 'en' }),
  } as unknown as ChartSession;
}

function context(options: { path?: string | null; fail?: boolean } = {}) {
  const exported: { path: string; format: string; data: string }[] = [];
  const toasts: { kind: string; title: string; reason?: string }[] = [];
  const images: Blob[] = [];
  const texts: string[] = [];
  const saveFile = vi.fn(() =>
    Promise.resolve(options.path === undefined ? '/home/me/chart.svg' : options.path),
  );
  const ctx = {
    core: {
      chart: {
        export: (params: (typeof exported)[number]) =>
          options.fail
            ? Promise.reject(Object.assign(new Error('disk full'), { code: 'INTERNAL', retryable: false }))
            : (exported.push(params), Promise.resolve({ path: params.path, bytes: params.data.length })),
      },
    } as unknown as CoreClient,
    platform: {
      isElectron: true,
      platform: 'darwin',
      saveFile,
      clipboard: {
        writeImage: (blob: Blob) => (images.push(blob), Promise.resolve()),
        writeText: (text: string) => (texts.push(text), Promise.resolve()),
      },
    },
    dialogs: { prompt: () => Promise.resolve(null) },
    toasts: {
      show: (toast: { kind: string; title: string; reason?: string }) => void toasts.push(toast),
    },
    i18n: { t },
  } as unknown as Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;
  return { ctx, exported, toasts, images, texts, saveFile };
}

describe('saveChart', () => {
  it('writes the chart as SVG through chart.export, to the path the dialog gave, at the size it is drawn', async () => {
    const { ctx, exported, toasts, saveFile } = context();
    expect(await saveChart(ctx, sessionOf(), 'svg')).toBe(true);
    expect(saveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'chart.svg',
        grant: true,
        filters: [{ name: 'SVG', extensions: ['svg'] }],
      }),
    );
    expect(exported).toEqual([
      { path: '/home/me/chart.svg', format: 'svg', data: expect.stringContaining('<svg') as unknown },
    ]);
    expect(exported[0]?.data).toContain('width="640"');
    expect(exported[0]?.data).toContain('<title>Bar chart of sum of total by status</title>');
    expect(toasts).toEqual([{ kind: 'success', title: 'Exported the chart to /home/me/chart.svg' }]);
  });

  it('writes a PNG as base64, drawn at twice the size', async () => {
    const { ctx, exported, saveFile } = context({ path: '/home/me/chart.png' });
    expect(await saveChart(ctx, sessionOf(), 'png')).toBe(true);
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'chart.png' }));
    expect(vi.mocked(svgToPng).mock.calls.map((call) => call[1])).toEqual([2]);
    expect(exported).toEqual([{ path: '/home/me/chart.png', format: 'png', data: 'iVBORw0KGgo=' }]);
  });

  it('draws a PNG too big for one message again at its own size, then refuses it with a toast', async () => {
    const huge = 'A'.repeat(CHART_EXPORT_MAX_BYTES + 4);
    vi.mocked(svgToPng).mockResolvedValueOnce(huge).mockResolvedValueOnce('iVBORw0KGgo=');
    const retried = context({ path: '/home/me/chart.png' });
    expect(await saveChart(retried.ctx, sessionOf(), 'png')).toBe(true);
    expect(vi.mocked(svgToPng).mock.calls.map((call) => call[1])).toEqual([2, 1]);
    expect(retried.exported[0]?.data).toBe('iVBORw0KGgo=');

    vi.mocked(svgToPng).mockResolvedValue(huge);
    const refused = context({ path: '/home/me/chart.png' });
    expect(await saveChart(refused.ctx, sessionOf(), 'png')).toBe(false);
    expect(refused.exported).toEqual([]);
    expect(refused.toasts).toEqual([{ kind: 'error', title: 'The image is too large. Export SVG instead.' }]);
  });

  it('writes nothing when the dialog is cancelled, or before the chart is drawn', async () => {
    const cancelled = context({ path: null });
    expect(await saveChart(cancelled.ctx, sessionOf(), 'svg')).toBe(false);
    expect(cancelled.exported).toEqual([]);
    expect(cancelled.toasts).toEqual([]);

    const loading = context();
    expect(await saveChart(loading.ctx, sessionOf({ status: 'loading' }), 'svg')).toBe(false);
    expect(loading.saveFile).not.toHaveBeenCalled();
  });

  it('draws at a default size when the plot was never on screen (the data table showed)', async () => {
    const { ctx, exported } = context();
    expect(await saveChart(ctx, sessionOf({ drawn: false }), 'svg')).toBe(true);
    expect(exported[0]?.data).toMatch(/<svg [^>]*width="\d+"/);
  });

  it('says why in a toast when the core can’t write the file', async () => {
    const { ctx, toasts } = context({ fail: true });
    expect(await saveChart(ctx, sessionOf(), 'svg')).toBe(false);
    expect(toasts).toEqual([
      {
        kind: 'error',
        title: 'The chart couldn’t be exported',
        reason: `disk full ${shellEn.shell.error.next.INTERNAL}`,
      },
    ]);
  });
});

describe('copyChartImage', () => {
  it('puts the chart as one image/png on the clipboard', async () => {
    const { ctx, images, toasts } = context();
    expect(await copyChartImage(ctx, sessionOf())).toBe(true);
    expect(images).toHaveLength(1);
    expect(images[0]?.type).toBe('image/png');
    expect(new Uint8Array(await (images[0] as Blob).arrayBuffer()).slice(0, 4)).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );
    expect(toasts).toEqual([{ kind: 'success', title: 'Copied the chart as an image' }]);
  });

  it('refuses an image too big for the clipboard with the same toast as the export', async () => {
    vi.mocked(svgToPng).mockResolvedValue('A'.repeat(CHART_EXPORT_MAX_BYTES + 4));
    const { ctx, images, toasts } = context();
    expect(await copyChartImage(ctx, sessionOf())).toBe(false);
    expect(images).toEqual([]);
    expect(toasts).toEqual([{ kind: 'error', title: 'The image is too large. Export SVG instead.' }]);
  });
});

describe('copyChartData', () => {
  it('copies the data table as tab-separated text, escaped as results.copy escapes it, Other last', async () => {
    const { ctx, texts, toasts } = context();
    expect(await copyChartData(ctx, sessionOf())).toBe(true);
    expect(texts).toEqual([
      ['status\tsum of total', 'open\t1234.5', 'a\\tb\\nc\\\\d\\re\t', 'NULL\t0.25', 'Other\t42'].join('\n'),
    ]);
    expect(toasts).toEqual([{ kind: 'success', title: 'Copied the chart’s data' }]);
  });

  it('writes x on a number or row axis as the number, a time as the grid writes it', async () => {
    const line: ChartSpec = { type: 'line', x: null, series: [{ column: 'v', aggregate: 'none' }] };
    const rows = context();
    await copyChartData(
      rows.ctx,
      sessionOf({
        spec: line,
        data: {
          ...BAR_DATA,
          axis: 'row',
          categories: [],
          other: null,
          series: [{ xs: [1, 2], ys: [12345.678, -1] }],
        },
      }),
    );
    expect(rows.texts[0]).toBe('Row number\tv\n1\t12345.678\n2\t-1');

    const times = context();
    const day = Date.UTC(2026, 2, 5);
    await copyChartData(
      times.ctx,
      sessionOf({
        spec: { ...line, x: 'day' },
        data: { ...BAR_DATA, axis: 'time', categories: [], other: null, series: [{ xs: [day], ys: [3] }] },
      }),
    );
    expect(times.texts[0]).toBe('day\tv\n2026-03-05\t3');
  });

  it('shows control characters in names and categories as escapes', async () => {
    const { ctx, texts } = context();
    const spec: ChartSpec = {
      type: 'bar',
      x: 'st\u202Eatus',
      series: [{ column: 'total', aggregate: 'sum' }],
    };
    await copyChartData(
      ctx,
      sessionOf({
        spec,
        data: { ...BAR_DATA, categories: ['o\u0000k'], series: [{ xs: [], ys: [1] }], other: null },
      }),
    );
    expect(texts[0]).toBe('st\\\\u{202E}atus\tsum of total\no\\\\u{0000}k\t1');
  });

  it('copies nothing before the chart is ready', async () => {
    const { ctx, texts } = context();
    expect(await copyChartData(ctx, sessionOf({ status: 'loading' }))).toBe(false);
    expect(texts).toEqual([]);
  });
});
