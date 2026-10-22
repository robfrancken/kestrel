import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, expect } from 'vitest';

import { contract } from './_harness';

// diagram.* (WP 5.8, ER diagrams). The renderer builds the SVG, PNG or Mermaid text; the core writes it, only to a path
// the user chose in main's save dialog. The mock keeps the file in memory.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-diagram-'));
  dirs.push(dir);
  return dir;
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';

contract('diagram', ({ test }) => {
  test(
    'diagram.export writes only a path chosen in the save dialog, with its format’s extension',
    async ({ core, target, chooseFiles }) => {
      const dir = folder();
      const file = path.join(dir, 'app-diagram.svg');
      for (const wrong of ['app-diagram.svg', path.join(dir, 'app-diagram.mmd')])
        await expect(core.diagram.export({ path: wrong, format: 'svg', data: SVG })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        });
      if (target === 'core')
        await expect(core.diagram.export({ path: file, format: 'svg', data: SVG })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([file], 'write');
      expect(await core.diagram.export({ path: file, format: 'svg', data: SVG })).toBeNull();
      if (target === 'core') expect(readFileSync(file, 'utf8')).toBe(SVG);
    },
    { mockOnly: '5.8' },
  );

  test(
    'diagram.export writes a PNG from its base64 and Mermaid as text',
    async ({ core, target, chooseFiles }) => {
      const dir = folder();
      const png = path.join(dir, 'app-diagram.png');
      const mermaid = path.join(dir, 'app-diagram.mmd');
      await chooseFiles([png, mermaid], 'write');
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(
        await core.diagram.export({ path: png, format: 'png', data: bytes.toString('base64') }),
      ).toBeNull();
      const text = 'erDiagram\n  orders {\n    integer id PK\n  }\n';
      expect(await core.diagram.export({ path: mermaid, format: 'mmd', data: text })).toBeNull();
      if (target === 'core') {
        expect(readFileSync(png)).toEqual(bytes);
        expect(readFileSync(mermaid, 'utf8')).toBe(text);
      }
    },
    { mockOnly: '5.8' },
  );
});
