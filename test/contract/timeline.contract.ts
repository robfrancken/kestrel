import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, expect } from 'vitest';

import { chosenFolder, contract } from './_harness';

// timeline.* (suite principles §6). Owner: F4 (WP 11.4). The core needs a real folder for a Project; the mock takes any
// folder under the OS temp folder as an empty one, and keeps exported files in memory.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-timeline-'));
  dirs.push(dir);
  return dir;
}

contract('timeline', ({ test }) => {
  test('a new Project has an empty timeline', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    expect(await core.timeline.list({ projectId: project.id })).toEqual({ events: [], nextCursor: null });
  });

  test('answers NOT_FOUND for an unknown Project', async ({ core }) => {
    await expect(core.timeline.list({ projectId: 'no-such-project' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('answers INVALID_INPUT for a malformed cursor', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    await expect(core.timeline.list({ projectId: project.id, cursor: '%%%' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('exports an empty timeline as an empty JSON array', async ({ core, target, chooseFiles }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    const filePath = path.join(folder(), 'timeline.json');
    // The core writes only the path picked in the save dialog (ROB-99).
    if (target === 'core')
      await expect(
        core.timeline.export({ projectId: project.id, format: 'json', filePath }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notChosen' },
      });
    await chooseFiles([filePath], 'write');
    expect(await core.timeline.export({ projectId: project.id, format: 'json', filePath })).toEqual({
      count: 0,
    });
    if (target === 'core') expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual([]);
  });
});
