// @vitest-environment node
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import vue from '@vitejs/plugin-vue';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));

describe('bundle', () => {
  it('keeps CodeMirror out of the entry chunk, and Vim and the diff view out of the editor chunk (spec 03 §12)', async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), 'sql-editor-bundle-'));
    try {
      await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [vue()],
        build: {
          outDir,
          emptyOutDir: true,
          minify: false,
          lib: { entry: path.join(root, 'src/index.ts'), formats: ['es'], fileName: 'entry' },
          // Every bare import stays external, so each chunk's imports show what it pulls in.
          rollupOptions: {
            external: (id) => !id.startsWith('.') && !path.isAbsolute(id) && !id.startsWith('\0'),
          },
        },
      });
      const files = await readdir(outDir);
      const entry = await readFile(path.join(outDir, 'entry.js'), 'utf8');
      const chunks = await Promise.all(
        files
          .filter((file) => file !== 'entry.js' && file.endsWith('.js'))
          .map((f) => readFile(path.join(outDir, f), 'utf8')),
      );
      expect(entry).not.toContain('@codemirror');
      expect(entry).toMatch(/import\(/);
      expect(chunks.some((chunk) => chunk.includes('@codemirror/view'))).toBe(true);
      // WP 10.3: Vim loads only when an editor turns it on, as its own chunk (spec 1x-ergonomics §5.3).
      expect(entry).not.toContain('@replit/codemirror-vim');
      const editor = chunks.filter((chunk) => chunk.includes('sql-editor-vim-reserved'));
      expect(editor).toHaveLength(1);
      expect(editor[0]).not.toMatch(/from ["']@replit\/codemirror-vim["']/);
      expect(editor[0]).toMatch(/import\(["']@replit\/codemirror-vim["']\)/);
      // WP 5.12: the diff view's @codemirror/merge loads with the first <SqlDiffView>, never with the editor.
      expect(entry).not.toContain('@codemirror/merge');
      expect(editor[0]).not.toContain('@codemirror/merge');
      expect(chunks.filter((chunk) => /from ["']@codemirror\/merge["']/.test(chunk))).toHaveLength(1);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);
});
