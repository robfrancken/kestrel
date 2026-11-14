import { stat } from 'node:fs/promises';
import path from 'node:path';

import {
  suiteError,
  type EnvironmentTag,
  type Project,
  type ProjectEnvironment,
  type ProjectDetection,
  type ProjectLinkRef,
  type ProjectPatch,
  type ResolvedEnvironment,
  type ResolvedLink,
  type SafetyFloor,
} from '@suite/contracts';

import type { SavedPathGrants } from '../files/saved-grants';
import type { EventBus, Logger } from '../services';
import type { AppStore, ProjectRecord } from '../store/types';
import { detectProject } from './detect';
import { readProjectFile, writeProjectFile, type ReadResult } from './file';
import { createProjectWatcher, type ProjectChange } from './watch';

// projects.* (suite integration design §3–§4.1): Projects anchored on a local folder, their environments (from the
// committed project file, else stored locally) and their links. The core watches the folders of Projects that are
// active in some window. A Project's folder and project file are only ever written by writeFile and environment
// edits; removing a Project never touches them.

export interface ProjectsService {
  list(): Promise<Project[]>;
  get(projectId: string): Promise<Project>;
  detect(rootPath: string): Promise<ProjectDetection>;
  create(input: { rootPath: string; name?: string }): Promise<Project>;
  update(projectId: string, patch: ProjectPatch): Promise<Project>;
  remove(projectId: string): void;
  writeFile(projectId: string): Promise<Project>;
  link(ref: ProjectLinkRef): Promise<void>;
  unlink(ref: ProjectLinkRef): void;
  resolve(projectId: string, environmentKey: string): Promise<ResolvedEnvironment>;
  /**
   * The team floor (suite principles §4.3) of one environment, from the last valid project file the core has seen,
   * also while the file is invalid or gone. Null without a floor, or for a key the file doesn't define. Sync, so the
   * SQL safety gate can use it.
   */
  floorFor(projectId: string, environmentKey: string): { rungs: SafetyFloor; projectName: string } | null;
  /** The owner of a link target deleted it: drops every link to it (§3.4). */
  targetRemoved(applet: string, kind: string, targetId: string): void;
  /** Watches exactly the Projects that some stored window has active. */
  syncWatches(): void;
  /** Ids of the Projects being watched. */
  watching(): string[];
  /** Start-up: drops links to targets that no longer exist and starts watching. */
  start(): void;
  close(): void;
}

export interface ProjectsDeps {
  store: AppStore;
  events: EventBus;
  logger: Logger;
  /** ROB-121: a folder a method is given is used only when the user chose it for a Project (the `project` grants). */
  grants: Pick<SavedPathGrants, 'require'>;
  /** Test seam; 250 ms by default. */
  watchDebounceMs?: number;
}

const DEFAULT_ENVIRONMENTS: ProjectEnvironment[] = [{ key: 'local', name: 'Local', tag: 'local' }];

/** A link target's summary; null when a kind the core knows has lost its target. */
type TargetLookup = (
  store: AppStore,
  targetId: string,
) => { name: string; environment: EnvironmentTag | null } | null;

/** The link kinds the core can check (§3.4). Kinds of later applets are accepted as they are. */
const KNOWN_TARGETS: Record<string, TargetLookup> = {
  'database/connection': (store, id) => store.connections.get(id),
  'shared/server': (store, id) => store.servers.get(id),
  'code/scratchpad': (store, id) => {
    const pad = store.codeScratchpads.get(id);
    return pad && { name: pad.name, environment: null };
  },
  'sites/site': (store, id) => {
    const site = store.sites.get(id);
    return site && { name: site.name, environment: null };
  },
};

const lookupOf = (ref: Pick<ProjectLinkRef, 'applet' | 'kind'>): TargetLookup | undefined =>
  KNOWN_TARGETS[`${ref.applet}/${ref.kind}`];

export const sameLink = (a: ProjectLinkRef, b: ProjectLinkRef): boolean =>
  a.environmentKey === b.environmentKey &&
  a.applet === b.applet &&
  a.kind === b.kind &&
  a.targetId === b.targetId;

const errorCode = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'unknown';

/** An absolute folder path without a trailing separator; INVALID_INPUT for a relative one. */
function normalRoot(rootPath: string): string {
  if (!path.isAbsolute(rootPath))
    throw suiteError('INVALID_INPUT', 'A Project folder must be an absolute path');
  return path.resolve(rootPath);
}

export async function isFolder(rootPath: string): Promise<boolean> {
  try {
    return (await stat(rootPath)).isDirectory();
  } catch {
    return false;
  }
}

/** The folder as an absolute path; PROJECT_FOLDER_MISSING when there is none. */
export async function existingFolder(rootPath: string): Promise<string> {
  const root = normalRoot(rootPath);
  if (!(await isFolder(root))) throw suiteError('PROJECT_FOLDER_MISSING', `There is no folder at ${root}`);
  return root;
}

const invalidFile = (file: Extract<ReadResult, { state: 'invalid' }>) =>
  suiteError('PROJECT_FILE_INVALID', file.message, {
    hint: 'Fix the project file first, so your edits don’t replace it.',
    data: { line: file.line },
  });

/**
 * A link target was deleted by its owner (a connection, a Server…): drops every link to it and tells each Project
 * once (§3.4). Stateless, so a handler can call it with the core's store and event bus.
 */
export function removeTargetLinks(
  deps: { store: AppStore; events: EventBus },
  applet: string,
  kind: string,
  targetId: string,
): void {
  for (const projectId of deps.store.projectLinks.removeTarget(applet, kind, targetId))
    deps.events.broadcast('projects.changed', { projectId, reason: 'links' });
}

export function createProjectsService(deps: ProjectsDeps): ProjectsService {
  const { store, events, logger, grants } = deps;

  /**
   * ROB-121: the absolute `rootPath` as given, once the user has chosen that folder for a Project; INVALID_INPUT
   * `notChosen` before any file-system call otherwise. The record keeps this path, not the real one: a stored root is
   * trusted afterwards.
   */
  const chosenRoot = async (rootPath: string): Promise<string> => {
    const root = normalRoot(rootPath);
    await grants.require('project', root);
    return root;
  };

  const changed = (projectId: string, reason: 'record' | 'links' | 'file' | 'detected' | 'removed') =>
    events.broadcast('projects.changed', { projectId, reason });

  const record = (projectId: string): ProjectRecord => {
    const found = store.projects.get(projectId);
    if (!found) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
    return found;
  };

  /** Keeps the record's copy of a valid project file current, so an invalid or deleted file falls back to it. */
  const remember = (current: ProjectRecord, file: ReadResult): ProjectRecord => {
    if (file.state !== 'ok' || JSON.stringify(file.file) === JSON.stringify(current.data.lastGoodFile))
      return current;
    return store.projects.update(current.id, {
      lastGoodFile: file.file,
      environments: file.file.environments,
    });
  };

  /** The Project as the API returns it, from its record and its folder as it is now. */
  const view = async (current: ProjectRecord): Promise<Project> => {
    const missing = !(await isFolder(current.rootPath));
    const file: ReadResult = missing ? { state: 'absent' } : await readProjectFile(current.rootPath);
    const latest = remember(current, file);
    const environments =
      file.state === 'ok'
        ? file.file.environments
        : file.state === 'invalid'
          ? (latest.data.lastGoodFile?.environments ?? latest.data.environments)
          : latest.data.environments;
    return {
      id: latest.id,
      name: latest.data.name,
      rootPath: latest.rootPath,
      color: latest.data.color,
      environments: structuredClone(environments),
      detected: latest.data.detected,
      missing,
      fileState: file.state,
      fileError: file.state === 'invalid' ? { message: file.message, line: file.line } : null,
      // Links name a Project by its file's name (suite principles §5.2); the last valid file's, as for floors.
      fileName: latest.data.lastGoodFile?.name ?? null,
    };
  };

  /** Ids of the Projects active in some stored window. Windows saved before Projects have no activeProject. */
  const activeIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const windowId of store.workspace.listWindows()) {
      const active = store.workspace.load(windowId)?.activeProject;
      if (active?.projectId) ids.add(active.projectId);
    }
    return ids;
  };

  const onWatched = async (projectId: string, what: ProjectChange): Promise<void> => {
    const current = store.projects.get(projectId);
    if (!current) return;
    if (what === 'detected') {
      store.projects.update(projectId, { detected: await detectProject(current.rootPath) });
      changed(projectId, 'detected');
    } else if (what === 'file') {
      remember(current, await readProjectFile(current.rootPath));
      changed(projectId, 'file');
    } else {
      changed(projectId, 'record');
    }
  };

  const watcher = createProjectWatcher(
    (projectId, what) => {
      onWatched(projectId, what).catch((error: unknown) =>
        logger.warn('Handling a Project folder change failed', {
          projectId,
          change: what,
          code: errorCode(error),
        }),
      );
    },
    deps.watchDebounceMs === undefined ? {} : { debounceMs: deps.watchDebounceMs },
  );

  const syncWatches = (): void => {
    const active = activeIds();
    for (const projectId of watcher.watching()) if (!active.has(projectId)) watcher.unwatch(projectId);
    for (const projectId of active) {
      const current = store.projects.get(projectId);
      if (current) watcher.watch(projectId, current.rootPath);
    }
  };

  const environmentOf = async (projectId: string, environmentKey: string) => {
    const project = await view(record(projectId));
    const environment = project.environments.find((e) => e.key === environmentKey);
    if (!environment)
      throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
    return { project, environment };
  };

  /** Removes links and tells each affected Project once. */
  const dropLinks = (projectId: string, refs: ProjectLinkRef[]): void => {
    for (const ref of refs) store.projectLinks.remove(ref);
    if (refs.length > 0) changed(projectId, 'links');
  };

  const targetRemoved = (applet: string, kind: string, targetId: string): void =>
    removeTargetLinks({ store, events }, applet, kind, targetId);

  return {
    async list() {
      return Promise.all(store.projects.list().map(view));
    },

    async get(projectId) {
      const current = record(projectId);
      if (watcher.watching().includes(projectId)) watcher.watch(projectId, current.rootPath);
      if (!(await isFolder(current.rootPath))) return view(current);
      const detected = await detectProject(current.rootPath);
      const fresh =
        JSON.stringify(detected) === JSON.stringify(current.data.detected)
          ? current
          : store.projects.update(projectId, { detected });
      return view(fresh);
    },

    async detect(rootPath) {
      const root = await existingFolder(await chosenRoot(rootPath));
      const [file, facts] = await Promise.all([readProjectFile(root), detectProject(root)]);
      return { ...facts, fileState: file.state };
    },

    async create({ rootPath, name }) {
      const root = await existingFolder(await chosenRoot(rootPath));
      if (store.projects.byRoot(root))
        throw suiteError('PROJECT_FOLDER_TAKEN', `Another Project already uses ${root}`);
      const [file, detected] = await Promise.all([readProjectFile(root), detectProject(root)]);
      const good = file.state === 'ok' ? file.file : null;
      const created = store.projects.insert({
        rootPath: root,
        data: {
          name: name ?? good?.name ?? path.basename(root),
          color: null,
          environments: structuredClone(good?.environments ?? DEFAULT_ENVIRONMENTS),
          detected,
          lastGoodFile: good,
        },
      });
      changed(created.id, 'record');
      return view(created);
    },

    async update(projectId, patch) {
      const current = record(projectId);
      const rootPath =
        patch.rootPath === undefined
          ? current.rootPath
          : await existingFolder(await chosenRoot(patch.rootPath));
      const owner = store.projects.byRoot(rootPath);
      if (owner && owner.id !== projectId)
        throw suiteError('PROJECT_FOLDER_TAKEN', `Another Project already uses ${rootPath}`);
      const moved = rootPath !== current.rootPath;
      const before = await view(current);
      const { environments } = patch;
      let lastGoodFile = moved ? null : current.data.lastGoodFile;
      if (environments !== undefined) {
        const file = await readProjectFile(rootPath);
        if (file.state === 'invalid') throw invalidFile(file);
        if (file.state === 'ok') lastGoodFile = await writeProjectFile(rootPath, { environments });
      }
      const updated = store.projects.update(projectId, {
        rootPath,
        // A new folder has its own project file, if any: view() remembers it.
        ...(moved ? { detected: await detectProject(rootPath), lastGoodFile: null } : {}),
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.color === undefined ? {} : { color: patch.color }),
        ...(environments === undefined ? {} : { environments: structuredClone(environments), lastGoodFile }),
      });
      changed(projectId, 'record');
      if (environments !== undefined) {
        const kept = new Set(environments.map((e) => e.key));
        const dropped = before.environments.map((e) => e.key).filter((key) => !kept.has(key));
        const doomed = store.projectLinks
          .forProject(projectId)
          .filter((l) => dropped.includes(l.environmentKey));
        for (const key of dropped) store.projectLinks.removeEnvironment(projectId, key);
        if (doomed.length > 0) changed(projectId, 'links');
      }
      if (moved && watcher.watching().includes(projectId)) watcher.watch(projectId, rootPath);
      return view(updated);
    },

    remove(projectId) {
      record(projectId);
      watcher.unwatch(projectId);
      store.projects.remove(projectId);
      changed(projectId, 'removed');
    },

    async writeFile(projectId) {
      const current = record(projectId);
      await existingFolder(current.rootPath);
      const { environments } = await view(current);
      const file = await writeProjectFile(current.rootPath, { name: current.data.name, environments });
      const updated = store.projects.update(projectId, {
        lastGoodFile: file,
        environments: file.environments,
      });
      changed(projectId, 'file');
      return view(updated);
    },

    async link(ref) {
      await environmentOf(ref.projectId, ref.environmentKey);
      const lookup = lookupOf(ref);
      if (lookup && lookup(store, ref.targetId) === null)
        throw suiteError('NOT_FOUND', `${ref.applet}/${ref.kind} ${ref.targetId} not found`);
      if (store.projectLinks.forProject(ref.projectId).some((link) => sameLink(link, ref))) return;
      store.projectLinks.add(ref);
      changed(ref.projectId, 'links');
    },

    unlink(ref) {
      record(ref.projectId);
      dropLinks(
        ref.projectId,
        store.projectLinks.forProject(ref.projectId).filter((link) => sameLink(link, ref)),
      );
    },

    async resolve(projectId, environmentKey) {
      const { project, environment } = await environmentOf(projectId, environmentKey);
      const dangling: ProjectLinkRef[] = [];
      const links: ResolvedLink[] = [];
      for (const ref of store.projectLinks.forProject(projectId, environmentKey)) {
        const { applet, kind, targetId } = ref;
        const lookup = lookupOf(ref);
        const target = lookup ? lookup(store, targetId) : undefined;
        if (target === null) dangling.push(ref);
        else
          links.push({
            applet,
            kind,
            targetId,
            name: target?.name ?? targetId,
            environment: target?.environment ?? null,
          });
      }
      dropLinks(projectId, dangling);
      return { project, environment, links };
    },

    floorFor(projectId, environmentKey) {
      const current = store.projects.get(projectId);
      const file = current?.data.lastGoodFile;
      if (!current || !file?.environments.some((e) => e.key === environmentKey)) return null;
      const rungs = file.safety?.[environmentKey];
      if (!rungs || Object.keys(rungs).length === 0) return null;
      return { rungs: structuredClone(rungs), projectName: current.data.name };
    },

    targetRemoved,
    syncWatches,
    watching: () => watcher.watching(),

    start() {
      for (const [key, lookup] of Object.entries(KNOWN_TARGETS)) {
        const [applet = '', kind = ''] = key.split('/');
        for (const targetId of store.projectLinks.targets(applet, kind))
          if (lookup(store, targetId) === null) targetRemoved(applet, kind, targetId);
      }
      syncWatches();
    },

    close() {
      watcher.closeAll();
    },
  };
}
