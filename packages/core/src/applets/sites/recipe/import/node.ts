import { importFile, readSource, type Imported } from './source';

// Plan §3.1.3 (WP 13.8): the Node version a version manager pins, from mise's mise.toml (`[tools] node`) or asdf's
// .tool-versions (`nodejs`). Detection already reads .nvmrc and .node-version. Only that one value is read, line by
// line: neither format needs a full parser for it.

/** A TOML value's first string: `"22"`, `'22'`, or the first of `["22", "20"]`; null for anything else. */
function firstString(value: string): string | null {
  const match = /^\[?\s*(?:"([^"\\]*)"|'([^']*)')/.exec(value.trim());
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/** mise.toml's Node version: `node` in the `[tools]` table, or `tools.node` at the top level. */
function miseNode(text: string): string | null {
  let table = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      table = /^\[\s*([^[\]]+?)\s*\](?:\s*#.*)?$/.exec(line)?.[1] ?? '';
      continue;
    }
    const key =
      table === 'tools'
        ? /^["']?node["']?\s*=(.*)$/
        : table === ''
          ? /^tools\.["']?node["']?\s*=(.*)$/
          : null;
    const value = key?.exec(line)?.[1];
    if (value !== undefined) return firstString(value);
  }
  return null;
}

/** .tool-versions' Node version: the first version on its `nodejs` (or mise's `node`) line. */
function toolVersionsNode(text: string): string | null {
  for (const raw of text.split(/\r?\n/)) {
    const [name, version] = raw.replace(/#.*/, '').trim().split(/\s+/);
    if ((name === 'nodejs' || name === 'node') && version) return version;
  }
  return null;
}

const nodeFrom = (find: (text: string) => string | null) => (text: string) => {
  const node = find(text);
  return node === null ? null : { section: { node }, skipped: [] };
};

export const importMise = (root: string): Promise<Imported | null> =>
  importFile('mise', root, 'mise.toml', readSource, nodeFrom(miseNode));

export const importToolVersions = (root: string): Promise<Imported | null> =>
  importFile('toolVersions', root, '.tool-versions', readSource, nodeFrom(toolVersionsNode));
