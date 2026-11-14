import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { brand } from '@suite/brand';
import { suiteError, type DeployCiWorkflowState } from '@suite/contracts';

import { refusal } from '../refusals';
import { workflowHeader } from './render';

// Push-to-deploy's workflow file in the Project folder (deploy Phase 4 plan §3.6): written only for the text the user
// saw, never over a file {brand} didn't write, never through a link, each folder down to it made when missing.

/** The workflow file in the Project folder, as {brand} tells it apart. */
export async function workflowState(
  file: string,
  environmentKey: string,
  rendered: string,
): Promise<DeployCiWorkflowState> {
  const found = await lstat(file).catch(() => null);
  if (found === null) return 'absent';
  if (!found.isFile()) return 'foreign';
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text.split('\n')[0] !== workflowHeader(environmentKey)) return 'foreign';
  return text === rendered ? 'ours' : 'stale';
}

/** Each folder from the Project folder down to the workflow's, made when missing; never a link, never outside. */
async function workflowFolder(root: string, relative: string): Promise<string> {
  const rootReal = await realpath(root);
  let folder = rootReal;
  for (const part of path.dirname(relative).split('/')) {
    folder = path.join(folder, part);
    const found = await lstat(folder).catch(() => null);
    if (found === null) await mkdir(folder);
    else if (!found.isDirectory())
      throw suiteError(
        'TOOL_FAILED',
        `${path.relative(rootReal, folder)} in the Project folder isn’t a folder.`,
        {
          hint: 'Make it a plain folder, then write the workflow again.',
        },
      );
  }
  if (path.relative(rootReal, await realpath(folder)).startsWith('..'))
    throw suiteError('TOOL_FAILED', 'The workflow’s folder leads out of the Project folder.');
  return folder;
}

/** Writes `rendered` at `relative`, atomically: a new file beside it, renamed over it. */
export async function writeWorkflowFile(
  root: string,
  relative: string,
  environmentKey: string,
  rendered: string,
): Promise<void> {
  const folder = await workflowFolder(root, relative);
  const file = path.join(folder, path.basename(relative));
  if ((await workflowState(file, environmentKey, rendered)) === 'foreign')
    throw refusal(
      'INVALID_INPUT',
      'workflowForeign',
      `${relative} in the Project folder is a file ${brand.name} didn’t write, so it stays as it is`,
      'Move or remove it, then write the workflow again.',
    );
  const temporary = path.join(folder, `.${path.basename(relative)}.${randomUUID()}.tmp`);
  await writeFile(temporary, rendered, { flag: 'wx', mode: 0o644 });
  try {
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
