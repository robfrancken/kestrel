import { brand } from '@suite/brand';
import { CONTRACT_VERSION, suiteError } from '@suite/contracts';

import { DRIVERS } from '../fixtures/drivers';
import { defineMockHandlers } from '../runtime/define';
import { projectRecord } from '../runtime/projects';
import type { MockState } from '../runtime/state';

const outside = () => suiteError('INVALID_INPUT', 'The path leaves the Project folder');

/** `rest` (slash-separated) under `root`; INVALID_INPUT when its `..` segments would leave it. */
function inside(root: string, rest: string): string {
  const parts: string[] = [];
  for (const part of rest.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.pop() === undefined) throw outside();
    } else parts.push(part);
  }
  return [root.replace(/[\\/]+$/, ''), ...parts].join('/');
}

/** The core's path mapping (editor/open.ts) without its file check: the mock's folders are pretend. */
function editorPath(
  mock: MockState,
  input: { path: string; projectId?: string | undefined; remoteRoot?: string | undefined },
): string {
  const absolute = input.path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(input.path);
  if (input.projectId === undefined) {
    if (input.remoteRoot !== undefined) throw suiteError('INVALID_INPUT', 'remoteRoot needs a Project');
    if (!absolute) throw suiteError('INVALID_INPUT', 'A relative path needs a Project');
    return input.path;
  }
  const { rootPath } = projectRecord(mock, input.projectId);
  const remote = input.remoteRoot?.replace(/\/+$/, '') ?? null;
  if (remote !== null && (input.path === remote || input.path.startsWith(`${remote}/`)))
    return inside(rootPath, input.path.slice(remote.length));
  return absolute ? input.path : inside(rootPath, input.path);
}

export default defineMockHandlers({
  'app.info': () => ({
    appVersion: '0.0.0-mock',
    contractVersion: CONTRACT_VERSION,
    platform: 'linux',
    arch: 'x64',
    dataDir: `/mock/${brand.dataFolder}`,
    homeDir: '/Users/dev',
    secretStorage: { available: true, backend: 'mock', weak: false },
  }),
  'app.diagnostics': (_params, { mock }) => ({
    text: [
      `${brand.name} 0.0.0-mock (mock core)`,
      `Contract ${CONTRACT_VERSION}`,
      `Scenario: ${mock.scenario.name}`,
      `Drivers: ${DRIVERS.map((d) => d.engine).join(', ')}`,
      `Connections: ${mock.connections.size}, open: ${mock.open.size}`,
      'Secret storage: mock',
    ].join('\n'),
  }),
  // Suite principles §5.3: the mock records the call instead of starting an editor.
  'app.openInEditor': ({ path, line, column, projectId, remoteRoot }, { mock }) => {
    if (mock.settings['shell.editorCommand'].trim() === '')
      throw suiteError('UNSUPPORTED', 'No editor command is set', {
        hint: 'Settings → General → Editor command',
      });
    const file = editorPath(mock, { path, projectId, remoteRoot });
    mock.editorCalls.push({ path: file, line: line ?? 1, column: column ?? 1 });
  },
});
