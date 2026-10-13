import { existsSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';

import { debounce } from '../util/debounce';

// Suite integration design §4.1: the core watches the folders of Projects that are active in some window, with
// non-recursive fs.watch on the root, `.<executableName>/` and `.git/`. Events are classified by file name and
// debounced per Project and kind. A watcher that fails (EPERM, the folder deleted) is closed and reported as missing.

export type ProjectChange = 'file' | 'detected' | 'missing';

export interface ProjectWatcher {
  /** Starts watching, or re-attaches a Project whose watchers closed (its folder went missing). */
  watch(projectId: string, rootPath: string): void;
  unwatch(projectId: string): void;
  /** Ids of the Projects being watched. */
  watching(): string[];
  closeAll(): void;
}

const PROJECT_DIR = `.${brand.executableName}`;
const ROOT_FILES = new Set(['composer.json', 'package.json', '.env']);
const GIT_FILES = new Set(['HEAD', 'config']);

interface Watched {
  rootPath: string;
  watchers: Map<string, FSWatcher>; // keyed by the watched folder
  report: Record<ProjectChange, ReturnType<typeof debounce>>;
  /** The root went away: its watchers are closed until watch() is called again. */
  lost: boolean;
}

export function createProjectWatcher(
  onChange: (projectId: string, what: ProjectChange) => void,
  opts: { debounceMs?: number } = {},
): ProjectWatcher {
  const ms = opts.debounceMs ?? 250;
  const projects = new Map<string, Watched>();

  const closeWatchers = (entry: Watched) => {
    for (const w of entry.watchers.values()) w.close();
    entry.watchers.clear();
  };

  const lose = (entry: Watched) => {
    if (entry.lost) return;
    entry.lost = true;
    closeWatchers(entry);
    entry.report.file.cancel();
    entry.report.detected.cancel();
    entry.report.missing.trigger();
  };

  /** Watches `dir` if it exists; `classify` turns a file name into a change, or null to ignore it. */
  const attach = (entry: Watched, dir: string, classify: (name: string | null) => ProjectChange | null) => {
    if (entry.watchers.has(dir) || !existsSync(dir)) return;
    let w: FSWatcher;
    try {
      w = watch(dir, { persistent: false });
    } catch {
      if (dir === entry.rootPath) lose(entry);
      return;
    }
    entry.watchers.set(dir, w);
    w.on('error', () => {
      w.close();
      entry.watchers.delete(dir);
      if (dir === entry.rootPath || !existsSync(entry.rootPath)) lose(entry);
    });
    w.on('change', (_event, filename) => {
      if (!existsSync(entry.rootPath)) return lose(entry);
      const name = filename === null ? null : String(filename);
      const what = classify(name);
      if (what !== null) entry.report[what].trigger();
    });
  };

  const attachChildren = (entry: Watched) => {
    attach(entry, path.join(entry.rootPath, PROJECT_DIR), (name) =>
      name === null || name === 'project.json' ? 'file' : null,
    );
    attach(entry, path.join(entry.rootPath, '.git'), (name) =>
      name !== null && GIT_FILES.has(name) ? 'detected' : null,
    );
  };

  const start = (entry: Watched) => {
    entry.lost = false;
    if (!existsSync(entry.rootPath)) return lose(entry);
    attach(entry, entry.rootPath, (name) => {
      if (name === PROJECT_DIR || name === '.git') {
        // Created or removed: (re)attach the folder's own watcher.
        const dir = path.join(entry.rootPath, name);
        if (!existsSync(dir)) {
          entry.watchers.get(dir)?.close();
          entry.watchers.delete(dir);
        }
        attachChildren(entry);
        return name === PROJECT_DIR ? 'file' : 'detected';
      }
      return name !== null && ROOT_FILES.has(name) ? 'detected' : null;
    });
    if (!entry.lost) attachChildren(entry);
  };

  const stop = (projectId: string) => {
    const entry = projects.get(projectId);
    if (entry === undefined) return;
    closeWatchers(entry);
    for (const d of Object.values(entry.report)) d.cancel();
    projects.delete(projectId);
  };

  return {
    watch(projectId, rootPath) {
      const current = projects.get(projectId);
      if (current !== undefined && current.rootPath === rootPath) {
        if (current.lost && existsSync(rootPath)) start(current);
        return;
      }
      stop(projectId);
      const entry: Watched = {
        rootPath,
        watchers: new Map(),
        lost: false,
        report: {
          file: debounce(ms, () => onChange(projectId, 'file')),
          detected: debounce(ms, () => onChange(projectId, 'detected')),
          missing: debounce(ms, () => onChange(projectId, 'missing')),
        },
      };
      projects.set(projectId, entry);
      start(entry);
    },
    unwatch: stop,
    watching: () => [...projects.keys()],
    closeAll() {
      for (const projectId of [...projects.keys()]) stop(projectId);
    },
  };
}
