import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  projectFilePath,
  readProjectFile,
  writeProjectFile,
  writeProjectFileSection,
} from '#core/projects/file';

// Suite integration design §3.2: the committed project file.

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-project-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const put = (text: string) => {
  mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
  writeFileSync(projectFilePath(root), text);
};

const environments = [
  { key: 'local', name: 'Local', tag: 'local' as const },
  { key: 'production', name: 'Production', tag: 'production' as const },
];

describe('projectFilePath', () => {
  it('is project.json in the brand-named dot folder', () => {
    expect(projectFilePath(root)).toBe(path.join(root, `.${brand.executableName}`, 'project.json'));
  });
});

describe('readProjectFile', () => {
  it('reports a missing file as absent', async () => {
    await expect(readProjectFile(root)).resolves.toEqual({ state: 'absent' });
  });

  it('reads a valid file, keeping keys it does not know', async () => {
    put(JSON.stringify({ version: 1, name: 'shop', environments, code: { a: 1 } }, null, 2));
    await expect(readProjectFile(root)).resolves.toEqual({
      state: 'ok',
      file: { version: 1, name: 'shop', environments, code: { a: 1 } },
    });
  });

  it('reports a JSON syntax error with its line', async () => {
    put('{\n  "version": 1,\n  "environments": []\n  "name": "x"\n}\n');
    const result = await readProjectFile(root);
    expect(result).toMatchObject({ state: 'invalid', line: 4 });
  });

  it('names the path of a forbidden key, at any depth', async () => {
    put(JSON.stringify({ version: 1, environments, sites: { db: { password: 'x' } } }, null, 2));
    const result = await readProjectFile(root);
    expect(result.state).toBe('invalid');
    expect(result.state === 'invalid' && result.message).toContain('sites.db.password');
    expect(result.state === 'invalid' && result.message).not.toContain('"x"');
  });

  it('reports a schema error with its path', async () => {
    put(JSON.stringify({ version: 2, environments }, null, 2));
    const result = await readProjectFile(root);
    expect(result).toMatchObject({ state: 'invalid', line: null });
    expect(result.state === 'invalid' && result.message).toContain('version');
  });
});

describe('writeProjectFile', () => {
  it('creates the folder and a new file with version, name and environments', async () => {
    const file = await writeProjectFile(root, { name: 'shop', environments });
    expect(file).toEqual({ version: 1, name: 'shop', environments });
    expect(readFileSync(projectFilePath(root), 'utf8')).toBe(`${JSON.stringify(file, null, 2)}\n`);
  });

  it('replaces only name and environments, keeping key order and other keys byte for byte', async () => {
    const before = `{
  "code": {
    "runner": "php",
    "nested": [1, 2, {"x": true}]
  },
  "version": 1,
  "environments": [
    {
      "key": "local",
      "name": "Local",
      "tag": "local"
    }
  ],
  "name": "shop",
  "review": {}
}
`;
    put(before);
    await writeProjectFile(root, { environments: [{ key: 'local', name: 'My machine', tag: 'local' }] });
    const after = readFileSync(projectFilePath(root), 'utf8');
    expect(Object.keys(JSON.parse(after) as object)).toEqual([
      'code',
      'version',
      'environments',
      'name',
      'review',
    ]);
    expect(after).toContain('"name": "My machine"');
    expect(after).toContain('"name": "shop"');
    expect(after.endsWith('}\n')).toBe(true);
    expect(JSON.parse(after)).toMatchObject({
      code: { runner: 'php', nested: [1, 2, { x: true }] },
      review: {},
    });
  });

  it('keeps unknown keys exactly as they were when the file was already formatted', async () => {
    const original = {
      version: 1,
      name: 'shop',
      environments,
      sites: { php: '8.3', domains: ['shop.test'] },
    };
    put(`${JSON.stringify(original, null, 2)}\n`);
    await writeProjectFile(root, { name: 'shop', environments: [environments[0]!] });
    const after = readFileSync(projectFilePath(root), 'utf8');
    const sites = JSON.stringify({ sites: original.sites }, null, 2).slice(2, -2);
    expect(after).toContain(sites);
  });

  it('refuses to overwrite an invalid file', async () => {
    put('{ not json');
    await expect(writeProjectFile(root, { environments })).rejects.toMatchObject({
      code: 'PROJECT_FILE_INVALID',
    });
    expect(readFileSync(projectFilePath(root), 'utf8')).toBe('{ not json');
  });

  it('leaves no temporary file behind', async () => {
    await writeProjectFile(root, { environments });
    await writeProjectFile(root, { environments: [environments[0]!] });
    expect(readdirSync(path.dirname(projectFilePath(root)))).toEqual(['project.json']);
  });

  it("replaces a project.json that links into another project, and leaves the other project's file alone", async ({
    skip,
  }) => {
    // A cloned repo is untrusted: its project.json may be a link to another project's.
    const other = mkdtempSync(path.join(tmpdir(), 'suite-project-other-'));
    try {
      const theirs = `${JSON.stringify({ version: 1, name: 'other', environments }, null, 2)}\n`;
      writeFileSync(path.join(other, 'project.json'), theirs);
      mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
      try {
        symlinkSync(path.join(other, 'project.json'), projectFilePath(root));
      } catch {
        skip('symlinks need a privilege here');
      }
      // Read as invalid, never as the other project's; the write starts fresh and replaces the link (ROB-90).
      expect(await readProjectFile(root)).toEqual({
        state: 'invalid',
        message: 'The project file points outside the Project folder',
        line: null,
      });
      await writeProjectFile(root, { name: 'mine', environments });
      expect(readFileSync(path.join(other, 'project.json'), 'utf8')).toBe(theirs);
      expect(lstatSync(projectFilePath(root)).isSymbolicLink()).toBe(false);
      expect(JSON.parse(readFileSync(projectFilePath(root), 'utf8'))).toMatchObject({ name: 'mine' });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe('a project folder that links into another project (ROB-90)', () => {
  it("is neither read nor written: the other project's file stays as it was", async ({ skip }) => {
    // A cloned repo is untrusted: it may ship .<dir> -> ../other/.<dir>.
    const other = mkdtempSync(path.join(tmpdir(), 'suite-project-other-'));
    try {
      const folder = path.join(other, `.${brand.executableName}`);
      mkdirSync(folder);
      const theirs = `${JSON.stringify({ version: 1, name: 'other', environments }, null, 2)}\n`;
      writeFileSync(path.join(folder, 'project.json'), theirs);
      try {
        symlinkSync(folder, path.dirname(projectFilePath(root)));
      } catch {
        skip('symlinks need a privilege here');
      }
      expect(await readProjectFile(root)).toEqual({
        state: 'invalid',
        message: 'The project file points outside the Project folder',
        line: null,
      });
      await expect(writeProjectFile(root, { name: 'mine', environments })).rejects.toMatchObject({
        code: 'PROJECT_FILE_INVALID',
        message: 'The project file points outside the Project folder',
      });
      expect(readFileSync(path.join(folder, 'project.json'), 'utf8')).toBe(theirs);
      expect(readdirSync(folder)).toEqual(['project.json']);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe('writeProjectFileSection', () => {
  const text = `{
  "version": 1,
  "deploy": { "z": 1, "a": [1, 2] },
  "environments": ${JSON.stringify(environments)},
  "code": { "environments": {}, "later": true },
  "name": "shop"
}
`;

  it("replaces one applet's key in place and keeps every other key and its order", async () => {
    put(text);
    await writeProjectFileSection(root, 'code', {
      environments: { local: { target: 'local' } },
      later: true,
    });
    const written = readFileSync(projectFilePath(root), 'utf8');
    expect(Object.keys(JSON.parse(written) as object)).toEqual([
      'version',
      'deploy',
      'environments',
      'code',
      'name',
    ]);
    expect(JSON.parse(written)).toEqual({
      ...JSON.parse(text),
      code: { environments: { local: { target: 'local' } }, later: true },
    });
  });

  it('adds a new key at the end and removes one when the value is undefined', async () => {
    put(text);
    await writeProjectFileSection(root, 'sites', { a: 1 });
    expect(Object.keys(JSON.parse(readFileSync(projectFilePath(root), 'utf8')) as object).at(-1)).toBe(
      'sites',
    );
    await writeProjectFileSection(root, 'code', undefined);
    expect(JSON.parse(readFileSync(projectFilePath(root), 'utf8'))).not.toHaveProperty('code');
  });

  it('needs a valid file and never writes a core key', async () => {
    await expect(writeProjectFileSection(root, 'code', {})).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    put('{ nope');
    await expect(writeProjectFileSection(root, 'code', {})).rejects.toMatchObject({
      code: 'PROJECT_FILE_INVALID',
    });
    put(text);
    await expect(writeProjectFileSection(root, 'environments', [])).rejects.toMatchObject({
      code: 'INTERNAL',
    });
    await expect(writeProjectFileSection(root, 'code', { password: 'x' })).rejects.toMatchObject({
      code: 'PROJECT_FILE_INVALID',
    });
  });
});
