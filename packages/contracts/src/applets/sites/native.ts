import { z } from 'zod';

import {
  NativeServiceIdSchema,
  NativeServiceKindSchema,
  NativeServiceStateSchema,
  ServiceEnvLineSchema,
  type NativeServiceKind,
  type NativeServiceState,
} from './services';
import { MAX_SITES, SiteProblemSchema, type SiteProblem } from './sites';

// Local sites design §8 and the Phase 3 plan §3.3 (WP 13.17, 2.32.0): native services, one instance per kind and
// line for the whole user (every site shares it), from managed runtimes. Every listener is loopback, no instance has a
// password, and their data lives under <dataDir>. Where no upstream build exists for this OS, an instance is
// `available: false` and a site uses Compose services instead.

export interface NativeService {
  id: string;
  kind: NativeServiceKind;
  line: string;
  version: string | null; // the installed runtime's version
  available: boolean;
  state: NativeServiceState;
  port: number | null;
  uiPort: number | null; // Mailpit's web UI
  dataBytes: number | null;
  problem: SiteProblem | null;
  usedBy: string[]; // the sites whose .env points at it
  env: { key: string; value: string }[]; // the .env lines to use, shown with Copy, never written; never a secret
  unread: number | null; // Mailpit's unread messages
}

const port = z.number().int().min(1).max(65_535);

export const NativeServiceSchema = z.object({
  id: NativeServiceIdSchema,
  kind: NativeServiceKindSchema,
  line: z.string().regex(/^\d{1,2}(?:\.\d{1,2})?$/),
  version: z.string().max(64).nullable(),
  available: z.boolean(),
  state: NativeServiceStateSchema,
  port: port.nullable(),
  uiPort: port.nullable(),
  dataBytes: z.number().int().nonnegative().nullable(),
  problem: SiteProblemSchema.nullable(),
  usedBy: z.array(z.string().max(64)).max(MAX_SITES),
  env: z.array(ServiceEnvLineSchema).max(32),
  unread: z.number().int().nonnegative().nullable(),
});
