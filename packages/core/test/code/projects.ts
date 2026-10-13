import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { ServerDraft } from '@suite/contracts';

import { projectFilePath } from '../../src/projects/file';

// Project files and Servers for the code applet's tests.

export const LOCAL = { key: 'local', name: 'Local', tag: 'local' as const };
export const PRODUCTION = { key: 'production', name: 'Production', tag: 'production' as const };

/** Writes the project file: both environments, plus `extra` keys (e.g. a code section). */
export function putProjectFile(root: string, extra: Record<string, unknown> = {}, text?: string): void {
  mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
  writeFileSync(
    projectFilePath(root),
    text ??
      JSON.stringify({ version: 1, name: 'shop', environments: [LOCAL, PRODUCTION], ...extra }, null, 2),
  );
}

export const serverDraft = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
  ...extra,
});
