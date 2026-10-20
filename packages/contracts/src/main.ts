import { z } from 'zod';

import { method, NoParams, type ParamsOf, type ResultOf } from './catalog';
import { PRE_CONNECT_LIMITS } from './connections';
import { LedgerEntrySchema } from './egress';

// Spec 02 §5.21: methods the core calls on the main process over its parent port. The renderer cannot reach them.

export const SecretStorageStatusSchema = z.object({
  available: z.boolean(),
  backend: z.string(),
  weak: z.boolean(),
});

/** A native confirmation's answer: `true` only when the user chose Run. */
const ConfirmedSchema = z.object({ confirmed: z.boolean() });

export const MAIN_METHODS = {
  'main.secrets.encrypt': method(
    z.object({ plaintext: z.string() }),
    z.object({ ciphertext: z.string() }),
    '1.8',
  ),
  'main.secrets.decrypt': method(
    z.object({ ciphertext: z.string() }),
    z.object({ plaintext: z.string() }),
    '1.8',
  ),
  'main.secrets.status': method(NoParams, SecretStorageStatusSchema, '1.8'),
  // beyond spec §9 (suite principles §3.4): the main process's own ledger rows (the update check), which the core
  // merges into egress.ledger.
  'main.egress.ledger': method(NoParams, z.array(LedgerEntrySchema), '11.2'),
  // Database 1.x amendment 2: a native dialog approves the first run of a new or changed pre-connect command, so a
  // compromised renderer can't. Renderers have no route to main.*; the core asks, and stores the approval itself.
  'main.confirmCommand': method(
    z.object({
      windowId: z.string().nullable(), // parents the dialog; a wrong id only misplaces it
      connectionName: z.string().max(200),
      destination: z.string().max(1_000), // 'user@host:port/database', for context only
      program: z.string(), // the resolved absolute path
      args: z.array(z.string()).max(PRE_CONNECT_LIMITS.args), // after placeholders
      env: z.record(z.string(), z.string()), // the user's variables
      cwd: z.string(),
    }),
    ConfirmedSchema,
    '10.5',
  ),
  // ROB-121: the same approval for a configured program (a transfer tool, the PHP binary, the editor command) before
  // its first run. Programs the core finds itself (PATH, the usual install folders) never ask.
  'main.confirmProgram': method(
    z.object({
      windowId: z.string().nullable(), // parents the dialog; a wrong id only misplaces it
      // Main words the dialog from it. ssmPlugin (WP 4.1 for 5.19): the AWS Session Manager plugin a tunnel runs.
      use: z.enum(['dumpTool', 'restoreTool', 'php', 'editor', 'ssmPlugin']),
      name: z.string().max(100), // the tool's name ('pg_dump'); '' for php and editor
      program: z.string(), // the resolved absolute path
      args: z.array(z.string()).max(40), // the editor: [its command template]; [] otherwise
    }),
    ConfirmedSchema,
    '10.5',
  ),
} as const;

/** The main process exposes no events to the core. */
export const MAIN_EVENTS = {} as const;

export type MainMethodName = keyof typeof MAIN_METHODS;
export type MainMethods = {
  [M in MainMethodName]: {
    params: ParamsOf<typeof MAIN_METHODS, M>;
    result: ResultOf<typeof MAIN_METHODS, M>;
  };
};
