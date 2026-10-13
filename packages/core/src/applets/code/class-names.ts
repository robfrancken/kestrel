import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

// code.classNames (run-code design §5): the class names the editor completes, from Composer's classmap and the
// PSR-4 folders of composer.json. Files are read as text, never executed.

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 8;
const MAX_FILES = 20_000;
const MAX_NAMES = 50_000;
const SKIP = new Set(['vendor', 'node_modules']);
const SEGMENT = /^[A-Za-z_\x80-￿][A-Za-z0-9_\x80-￿]*$/;

async function readSmall(file: string): Promise<string | null> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** The keys of autoload_classmap.php's array: `'App\\Models\\User' => …`. */
export function classmapKeys(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/'((?:[^'\\]|\\.)+)'\s*=>/g))
    names.push((match[1] ?? '').replace(/\\(.)/g, '$1'));
  return names;
}

/** PSR-4 prefix → folders, from composer.json's autoload and autoload-dev. */
export function psr4Folders(composer: unknown): Array<{ prefix: string; dir: string }> {
  const found: Array<{ prefix: string; dir: string }> = [];
  for (const section of ['autoload', 'autoload-dev']) {
    const map = (composer as Record<string, Record<string, unknown> | undefined> | null)?.[section]?.[
      'psr-4'
    ];
    if (typeof map !== 'object' || map === null) continue;
    for (const [prefix, dirs] of Object.entries(map as Record<string, unknown>))
      for (const dir of Array.isArray(dirs) ? dirs : [dirs])
        if (typeof dir === 'string') found.push({ prefix, dir });
  }
  return found;
}

/** Class names under a PSR-4 folder: one per *.php file whose path segments are valid PHP names. */
async function scan(root: string, prefix: string, budget: { files: number }): Promise<string[]> {
  const names: string[] = [];
  const walk = async (dir: string, parts: string[]): Promise<void> => {
    if (parts.length > MAX_DEPTH || budget.files >= MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (budget.files >= MAX_FILES) return;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && SEGMENT.test(entry.name))
          await walk(path.join(dir, entry.name), [...parts, entry.name]);
      } else if (entry.isFile() && entry.name.endsWith('.php')) {
        budget.files++;
        const base = entry.name.slice(0, -4);
        if (SEGMENT.test(base)) names.push(prefix + [...parts, base].join('\\'));
      }
    }
  };
  await walk(root, []);
  return names;
}

export async function classNames(rootPath: string): Promise<string[]> {
  const names = new Set<string>();
  const classmap = await readSmall(path.join(rootPath, 'vendor', 'composer', 'autoload_classmap.php'));
  if (classmap !== null) for (const name of classmapKeys(classmap)) names.add(name);
  let composer: unknown = null;
  try {
    composer = JSON.parse((await readSmall(path.join(rootPath, 'composer.json'))) ?? 'null');
  } catch {
    composer = null;
  }
  const budget = { files: 0 };
  const root = path.resolve(rootPath);
  for (const { prefix, dir } of psr4Folders(composer)) {
    const folder = path.resolve(root, dir);
    // A PSR-4 folder outside the Project (e.g. '../shared') isn't the Project's.
    if (folder !== root && !folder.startsWith(root + path.sep)) continue;
    for (const name of await scan(folder, prefix, budget)) names.add(name);
  }
  return [...names].sort().slice(0, MAX_NAMES);
}
