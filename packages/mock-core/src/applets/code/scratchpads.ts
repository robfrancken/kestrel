import { brand } from '@suite/brand';
import {
  suiteError,
  type CodeScratchpad,
  type CodeSharedScratchpad,
  type ProjectLinkRef,
} from '@suite/contracts';

import { projectRecord, projectView, sameLink, type ProjectRecord } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';

// Scratchpads in the mock core (run-code design §4): a Project scratchpad is also a code/scratchpad link, and shared
// scratchpads are files in <rootPath>/.<executableName>/code/, kept in memory per root path.

/** The persisted slice holding scratchpads and shared files. */
export const CODE_SLICE = 'codeScratchpads';

export interface SharedFile {
  code: string;
  updatedAt: string;
}

export function scratchpad(mock: MockState, id: string): CodeScratchpad {
  const found = mock.codeScratchpads.get(id);
  if (!found) throw suiteError('NOT_FOUND', `Scratchpad ${id} not found`);
  return found;
}

/** The environment a Project scratchpad belongs to: its own, or the Project's first. NOT_FOUND for an unknown one. */
export function scratchpadEnvironment(
  mock: MockState,
  projectId: string,
  environmentKey: string | null,
): string | null {
  const { environments, name } = projectView(mock, projectRecord(mock, projectId));
  if (environmentKey === null) return environments[0]?.key ?? null;
  if (!environments.some((e) => e.key === environmentKey))
    throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${name}`);
  return environmentKey;
}

function linkOf(mock: MockState, pad: CodeScratchpad): ProjectLinkRef | null {
  if (pad.projectId === null || !mock.projectRecords.has(pad.projectId)) return null;
  const environmentKey = scratchpadEnvironment(mock, pad.projectId, pad.environmentKey);
  return environmentKey === null
    ? null
    : { projectId: pad.projectId, environmentKey, applet: 'code', kind: 'scratchpad', targetId: pad.id };
}

/** Adds a scratchpad's link without telling anyone (seeding). */
export function linkScratchpad(mock: MockState, pad: CodeScratchpad): void {
  const link = linkOf(mock, pad);
  if (link && !mock.projectLinks.some((l) => sameLink(l, link))) mock.projectLinks.push(link);
}

/**
 * Makes the scratchpad's link match `pad` (null: it was removed). When it changed, persists and sends one
 * `projects.changed { reason: 'links' }` per Project involved.
 */
export function syncScratchpadLink(mock: MockState, id: string, pad: CodeScratchpad | null): void {
  const isMine = (l: ProjectLinkRef): boolean =>
    l.applet === 'code' && l.kind === 'scratchpad' && l.targetId === id;
  const before = mock.projectLinks.filter(isMine);
  const after = pad ? linkOf(mock, pad) : null;
  if (before.length === (after ? 1 : 0) && (!after || before.some((l) => sameLink(l, after)))) return;
  mock.projectLinks = [...mock.projectLinks.filter((l) => !isMine(l)), ...(after ? [after] : [])];
  mock.persist('projects');
  const projects = new Set([...before, ...(after ? [after] : [])].map((l) => l.projectId));
  for (const projectId of projects) mock.events.broadcast('projects.changed', { projectId, reason: 'links' });
}

/** <rootPath>/.<executableName>/code/<fileName>, as Save to repository reports it. */
export function sharedPath(rootPath: string, fileName: string): string {
  return `${rootPath}/.${brand.executableName}/code/${fileName}`;
}

function sharedView(projectId: string, fileName: string, file: SharedFile): CodeSharedScratchpad {
  return {
    projectId,
    fileName,
    name: fileName.replace(/\.php$/, ''),
    code: file.code,
    updatedAt: file.updatedAt,
  };
}

/** The Project's shared scratchpads, by file name. */
export function sharedScratchpads(mock: MockState, record: ProjectRecord): CodeSharedScratchpad[] {
  const files = mock.codeSharedFiles.get(record.rootPath) ?? new Map<string, SharedFile>();
  return [...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([fileName, file]) => sharedView(record.id, fileName, file));
}

export function sharedFileExists(mock: MockState, rootPath: string, fileName: string): boolean {
  return mock.codeSharedFiles.get(rootPath)?.has(fileName) ?? false;
}

/** A scratchpad's code as a file of its own, opening with `<?php` unless it has its own (core `asPhpFile`). */
export const asPhpFile = (code: string): string =>
  /^\s*<\?php(?=\s|$)/i.test(code) ? code : `<?php\n\n${code}`;

/** Writes a shared file and persists it. */
export function writeSharedFile(
  mock: MockState,
  record: ProjectRecord,
  fileName: string,
  code: string,
): CodeSharedScratchpad {
  const files = mock.codeSharedFiles.get(record.rootPath) ?? new Map<string, SharedFile>();
  const file = { code, updatedAt: mock.iso() };
  files.set(fileName, file);
  mock.codeSharedFiles.set(record.rootPath, files);
  mock.persist(CODE_SLICE);
  return sharedView(record.id, fileName, file);
}
