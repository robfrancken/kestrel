import type {
  Server,
  ServerChangeRequest,
  ServerChangeWarning,
  ServerOperation,
  RiskClass,
} from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';
import type { MockState } from '#mock-core/runtime/state';
import { lineDiff } from './line-diff';
import {
  driftOf,
  fullText,
  linkedEnvironments,
  type FakeFile,
  type FakeMachine,
  type LinkedEnvironment,
} from './machine';
import { refusal } from './refusals';
import { commentOf, headerLine, type Rendered } from './templates';

// What every area's change set is made of in the mock (deploy Phase 2 plan §3.1, §3.2): argv commands, file operations
// with the live text, the rendered text and the diff, the warnings files share, and Keep live, which re-stamps a
// hand-edited file's header without changing its body.

export interface Planned {
  operations: ServerOperation[];
  riskClass: RiskClass;
  warnings: ServerChangeWarning[];
  serverReaches: string[];
  effect: () => void;
  needsApproval?: { projectId: string; environmentKey: string };
  /**
   * A digest of what the change set writes but never shows (a heartbeat's URL), as it is now: the hash binds it at
   * plan time, and apply refuses PREVIEW_REQUIRED `mismatch` once it changed.
   */
  bound?: () => Promise<string>;
}

export const command = (
  machine: FakeMachine,
  why: (ServerOperation & { kind: 'command' })['why'],
  ...argv: string[]
): ServerOperation => ({
  kind: 'command',
  argv,
  sudo: machine.privilege !== 'root',
  why,
});

export type Owner = NonNullable<FakeFile['owner']>;

export const ownerOf = (env: LinkedEnvironment): Owner => ({
  projectId: env.projectId,
  environmentKey: env.environmentKey,
  projectName: env.projectName,
});

/** A file operation: the live text (header included) before, the rendered text after, and the diff. */
export async function fileOp(
  machine: FakeMachine,
  file: Rendered | { path: string; remove: true },
  owner: Owner | null,
): Promise<ServerOperation> {
  const live = machine.files.get(file.path);
  const before = live ? await fullText(file.path, live, sha256Hex) : null;
  const body = 'body' in file ? file.body : null;
  const after =
    body === null
      ? null
      : `${headerLine(commentOf(file.path), await sha256Hex(body), owner?.projectName ?? '-', owner?.environmentKey ?? '-')}\n${body}`;
  return {
    kind: 'file',
    path: file.path,
    owner: 'root',
    group: 'root',
    mode: 'mode' in file ? file.mode : '0644',
    before,
    beforeHash: before === null ? null : await sha256Hex(before),
    after,
    diff: lineDiff(file.path, before, after),
    drift: live ? driftOf(live, 'body' in file ? file : undefined) : 'missing',
  };
}

/** Writes or removes the files of a change set on the fake Server, each recording its own body. */
export function writeFiles(
  machine: FakeMachine,
  files: readonly (Rendered | { path: string; remove: true })[],
  owner: Owner | null,
): void {
  for (const file of files)
    if ('body' in file)
      machine.files.set(file.path, { body: file.body, recorded: file.body, area: file.area, owner });
    else machine.files.delete(file.path);
}

/** Warnings every file change set shares: what it overwrites, and an app user with passwordless sudo. */
export function fileWarnings(
  operations: ServerOperation[],
  machine: FakeMachine,
  server: Server,
): ServerChangeWarning[] {
  const drifts = operations.flatMap((op) => (op.kind === 'file' ? [op.drift] : []));
  return [
    ...(drifts.includes('handEdited') ? (['handEditedOverwritten'] as const) : []),
    ...(drifts.includes('foreign') ? (['foreignFile'] as const) : []),
    ...(machine.appUser === server.user && machine.privilege === 'sudo' ? (['appUserSudo'] as const) : []),
  ];
}

export function linkedEnvironment(
  mock: MockState,
  server: Server,
  request: { projectId: string; environmentKey: string },
): LinkedEnvironment & { settings: NonNullable<LinkedEnvironment['settings']> } {
  const env = linkedEnvironments(mock, server.id).find(
    (e) => e.projectId === request.projectId && e.environmentKey === request.environmentKey,
  );
  if (!env) throw refusal('NOT_FOUND', 'notLinked', `${server.name} isn’t linked to that environment`);
  if (env.settings === null)
    throw refusal('DEPLOY_TARGET_INVALID', 'noSettings', `The recipe has no entry for ${env.environmentKey}`);
  return env as LinkedEnvironment & { settings: NonNullable<LinkedEnvironment['settings']> };
}

export async function planKeepLive(
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'keepLive' },
): Promise<Planned> {
  const file = machine.files.get(request.path);
  if (!file || file.recorded === null || file.recorded === file.body)
    throw refusal('INVALID_INPUT', 'notManaged', `${request.path} has no hand edit to keep`);
  const before = await fullText(request.path, file, sha256Hex);
  const after = await fullText(request.path, { ...file, recorded: file.body }, sha256Hex);
  return {
    operations: [
      {
        kind: 'file',
        path: request.path,
        owner: 'root',
        group: 'root',
        mode: file.area === 'tls' ? '0755' : '0644',
        before,
        beforeHash: await sha256Hex(before),
        after,
        diff: lineDiff(request.path, before, after),
        drift: 'handEdited',
      },
    ],
    riskClass: 'write',
    warnings: [],
    serverReaches: [],
    effect: () => {
      file.recorded = file.body;
    },
  };
}
