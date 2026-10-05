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
  it('keeps CodeMirror out of the entry chunk (spec 03 §12: it loads with the first editor)', async () => {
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
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);
});
