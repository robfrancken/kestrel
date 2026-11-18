import { DIAGRAM_EXPORT_MAX_BYTES } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { svgToPng } from '#app/shared/svg';
import type { DiagramSession } from '../composables/session';
import { copyImage, copyMermaid, saveDiagram } from '../export/save';
import { layoutDiagram } from '../layout/layout';
import { buildModel } from '../model/model';
import { nodeSize } from '../model/sizes';
import type { ErDiagramPayload } from '../types';
import { POSTGRES_SCOPE, postgresShop } from './fixtures';

// Exporting the diagram (WP 5.8 plan §2.8, ERD-3): the save dialog (or the browser prompt) picks the path, and
// diagram.export writes SVG, PNG or Mermaid text there; a PNG too big for one message is drawn again at half the size,
// then refused with a toast. Copy puts a PNG or the Mermaid text on the clipboard.

vi.mock('#app/shared/svg', async (original) => ({
  ...(await original<typeof import('#app/shared/svg')>()),
  svgToPng: vi.fn(() => Promise.resolve('iVBORw0KGgo=')),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.mocked(svgToPng).mockResolvedValue('iVBORw0KGgo=');
});

const model = buildModel(postgresShop, POSTGRES_SCOPE, true);
const sizes = model.tables.map((t) => nodeSize(t, false));
const laid = layoutDiagram({ nodes: sizes.map((s, id) => ({ id, ...s })), edges: [] });
const boxes = new Map(
  model.tables.map((t, i) => [
    t.key,
    { ...(laid.positions[i] ?? { x: 0, y: 0 }), ...(sizes[i] ?? { width: 0, height: 0 }) },
  ]),
);
const payload: ErDiagramPayload = {
  database: 'shop',
  schema: 'public',
  mode: 'schema',
  start: null,
  depth: 1,
  compact: false,
};
const area = vi.fn(() => ({ x: 0, y: 0, width: 400, height: 300 }));
const session = {
  model: shallowRef(model),
  layout: shallowRef({
    boxes,
    bounds: { x: 0, y: 0, width: laid.width, height: laid.height },
    runner: 'inline' as const,
  }),
  payload: shallowRef(payload),
  view: { fit: vi.fn(), zoomBy: vi.fn(), actualSize: vi.fn(), reveal: vi.fn(), area },
} as unknown as DiagramSession;

function context(options: { path?: string | null; electron?: boolean } = {}) {
  const exported: { path: string; format: string; data: string }[] = [];
  const toasts: { kind: string; title: string }[] = [];
  const images: Blob[] = [];
  const texts: string[] = [];
  const saveFile = vi.fn(() =>
    Promise.resolve(options.path === undefined ? '/home/me/public-diagram.svg' : options.path),
  );
  const ctx = {
    core: {
      diagram: { export: (params: (typeof exported)[number]) => void exported.push(params) },
    } as unknown as CoreClient,
    platform: {
      isElectron: options.electron ?? true,
      platform: 'darwin',
      saveFile,
      clipboard: {
        writeImage: (blob: Blob) => (images.push(blob), Promise.resolve()),
        writeText: (text: string) => (texts.push(text), Promise.resolve()),
      },
    },
    dialogs: { prompt: () => Promise.resolve(null) },
    toasts: {
      show: (t: { kind: string; title: string }) => void toasts.push({ kind: t.kind, title: t.title }),
    },
    i18n: { t: (key: string) => key },
  } as unknown as Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;
  return { ctx, exported, toasts, images, texts, saveFile };
}

describe('saveDiagram', () => {
  it('writes the whole diagram as SVG through diagram.export, to the path the dialog gave', async () => {
    const { ctx, exported, toasts, saveFile } = context();
    expect(await saveDiagram(ctx, session, 'svg', true)).toBe(true);
    expect(saveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'public-diagram.svg',
        grant: true,
        filters: [{ name: 'SVG', extensions: ['svg'] }],
      }),
    );
    expect(exported).toEqual([
      {
        path: '/home/me/public-diagram.svg',
        format: 'svg',
        data: expect.stringContaining('<svg') as unknown,
      },
    ]);
    expect(area).not.toHaveBeenCalled();
    expect(toasts).toEqual([{ kind: 'success', title: 'erDiagram.export.done' }]);
  });

  it('writes the view’s area for the current view', async () => {
    const { ctx, exported } = context();
    await saveDiagram(ctx, session, 'svg', false);
    expect(area).toHaveBeenCalled();
    expect(exported[0]?.data).toContain('width="432"');
  });

  it('writes a PNG as base64, and Mermaid as text', async () => {
    const png = context({ path: '/home/me/public-diagram.png' });
    await saveDiagram(png.ctx, session, 'png', true);
    expect(png.exported).toEqual([
      { path: '/home/me/public-diagram.png', format: 'png', data: 'iVBORw0KGgo=' },
    ]);
    const mmd = context({ path: '/home/me/public-diagram.mmd' });
    await saveDiagram(mmd.ctx, session, 'mmd', true);
    expect(mmd.exported[0]).toMatchObject({
      format: 'mmd',
      data: expect.stringMatching(/^erDiagram\n/) as unknown,
    });
  });

  it('draws a PNG too big for one message again at half the size, then refuses it with a toast', async () => {
    const huge = 'A'.repeat(DIAGRAM_EXPORT_MAX_BYTES + 4);
    vi.mocked(svgToPng).mockResolvedValueOnce(huge).mockResolvedValueOnce('iVBORw0KGgo=');
    const retried = context({ path: '/home/me/public-diagram.png' });
    expect(await saveDiagram(retried.ctx, session, 'png', true)).toBe(true);
    expect(vi.mocked(svgToPng).mock.calls.map((call) => call[1])).toEqual([2, 1]);
    expect(retried.exported[0]?.data).toBe('iVBORw0KGgo=');

    vi.mocked(svgToPng).mockResolvedValue(huge);
    const refused = context({ path: '/home/me/public-diagram.png' });
    expect(await saveDiagram(refused.ctx, session, 'png', true)).toBe(false);
    expect(refused.exported).toEqual([]);
    expect(refused.toasts).toEqual([{ kind: 'error', title: 'erDiagram.export.tooLarge' }]);
  });

  it('writes nothing when the dialog is cancelled', async () => {
    const { ctx, exported, toasts } = context({ path: null });
    expect(await saveDiagram(ctx, session, 'svg', true)).toBe(false);
    expect(exported).toEqual([]);
    expect(toasts).toEqual([]);
  });

  it('names the file after the scope, keeping only safe characters', async () => {
    const odd = {
      ...session,
      payload: shallowRef({ ...payload, schema: '../x y/z' }),
    } as unknown as DiagramSession;
    const { ctx, saveFile } = context();
    await saveDiagram(ctx, odd, 'svg', true);
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: '.._x_y_z-diagram.svg' }));
  });
});

describe('copying', () => {
  it('puts the view as one image/png on the clipboard', async () => {
    const { ctx, images, toasts } = context();
    expect(await copyImage(ctx, session, false)).toBe(true);
    expect(images).toHaveLength(1);
    expect(images[0]?.type).toBe('image/png');
    expect(new Uint8Array(await (images[0] as Blob).arrayBuffer()).slice(0, 4)).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );
    expect(toasts).toEqual([{ kind: 'success', title: 'erDiagram.copy.imageDone' }]);
  });

  it('puts the Mermaid text on the clipboard', async () => {
    const { ctx, texts } = context();
    expect(await copyMermaid(ctx, session)).toBe(true);
    expect(texts[0]).toMatch(/^erDiagram\n/);
  });
});
