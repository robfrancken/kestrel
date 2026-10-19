import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CODE_MARKDOWN_MAX_BYTES } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { exportMarkdown } from '#core/applets/code/export';

// Query-lens design §6.3 and §6.5: Save as Markdown… writes only absolute .md paths of at most 5 MB, atomically.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-md-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const files = (): string[] => readdirSync(dir).sort();

describe('exportMarkdown', () => {
  it('writes the file, replacing one that exists', async () => {
    const file = path.join(dir, 'run.md');
    writeFileSync(file, 'old');
    await exportMarkdown(file, '# Run\n\n```php\necho 1;\n```\n');
    expect(readFileSync(file, 'utf8')).toBe('# Run\n\n```php\necho 1;\n```\n');
    expect(files()).toEqual(['run.md']);
    await exportMarkdown(path.join(dir, 'UPPER.MD'), 'é');
    expect(readFileSync(path.join(dir, 'UPPER.MD'), 'utf8')).toBe('é');
  });

  it.each([
    ['a relative path', () => 'run.md'],
    ['a path from another platform', () => 'C:\\Users\\me\\run.md'],
    ['a .txt path', () => path.join(dir, 'run.txt')],
    [
      'a folder',
      () => {
        mkdirSync(path.join(dir, 'folder.md'));
        return path.join(dir, 'folder.md');
      },
    ],
  ])('refuses %s with INVALID_INPUT', async (_what, target) => {
    const before = files();
    const file = target();
    await expect(exportMarkdown(file, 'x')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(files()).toEqual(file.endsWith('folder.md') ? ['folder.md'] : before);
  });

  it.each(['//host/share/run.md', '/\\host\\share\\run.md', '\\\\host\\share\\run.md', '\\\\?\\C:\\run.md'])(
    'refuses the network or device path %s with INVALID_INPUT before opening it',
    async (file) => {
      // On Windows these open an SMB connection to any host, past the egress ledger.
      await expect(exportMarkdown(file, 'x')).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: expect.stringContaining('network') as unknown,
      });
    },
  );

  it('refuses more than 5 MiB of UTF-8', async () => {
    const file = path.join(dir, 'big.md');
    await expect(exportMarkdown(file, 'x'.repeat(CODE_MARKDOWN_MAX_BYTES + 1))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(exportMarkdown(file, 'é'.repeat(CODE_MARKDOWN_MAX_BYTES / 2 + 1))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(files()).toEqual([]);
    await exportMarkdown(file, 'x'.repeat(CODE_MARKDOWN_MAX_BYTES));
    expect(files()).toEqual(['big.md']);
  });

  it("refuses a folder that doesn't exist with IO_ERROR and creates nothing", async () => {
    await expect(exportMarkdown(path.join(dir, 'missing', 'run.md'), 'x')).rejects.toMatchObject({
      code: 'IO_ERROR',
      message: expect.stringContaining('Choose a folder that exists') as string,
    });
    expect(files()).toEqual([]);
  });
});
