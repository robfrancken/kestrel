import {
  ServerDraftSchema,
  ServerInUseDataSchema,
  toSuiteError,
  type Server,
  type ServerDraft,
  type ServerUse,
  type SuiteError,
} from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';

// Settings → Servers and the overview's Server form (suite integration §3.5, §5.4). Secrets are never typed here:
// the core asks for them when it connects (a Server-secret prompt) and stores them if the user says so.

export const MAX_JUMP_HOSTS = 4;

/** "deploy@shop.example.com:22": where a Server is. */
export const serverAddress = (s: Pick<Server, 'user' | 'host' | 'port'>): string =>
  `${s.user ? `${s.user}@` : ''}${s.host}:${s.port}`;

export function emptyServer(): ServerDraft {
  return {
    name: '',
    host: '',
    port: 22,
    user: '',
    auth: 'auto',
    keyPath: null,
    jumpHosts: [],
    environment: 'production',
    color: null,
    secretPolicy: 'store',
  };
}

/** An editable copy of a saved Server. */
export function draftOf(server: Server): ServerDraft {
  const { id, ...draft } = server;
  void id;
  return structuredClone(draft);
}

/** The draft's problems by field ('name', 'host', 'port', 'jumpHosts.0.port' …); empty when it can be saved. */
export function serverErrors(draft: ServerDraft): Record<string, string> {
  const parsed = ServerDraftSchema.safeParse(draft);
  if (parsed.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) errors[issue.path.join('.')] ??= 'projects.servers.invalid';
  return errors;
}

/** What keeps a Server from being removed, from a SERVER_IN_USE error; null for any other error. */
export function serverUses(error: SuiteError): ServerUse[] | null {
  if (error.code !== 'SERVER_IN_USE') return null;
  const parsed = ServerInUseDataSchema.safeParse(error.data);
  return parsed.success ? parsed.data.uses : [];
}

export type TestOutcome = { ok: true; roundTripMs: number } | { ok: false; error: SuiteError };

/** Connects through the jump hosts and back; a declined secret prompt is an error like any other. */
export async function testServer(ctx: FeatureContext, serverId: string): Promise<TestOutcome> {
  try {
    const result = await ctx.core.servers.test({ id: serverId });
    return { ok: true, roundTripMs: result.roundTripMs };
  } catch (error) {
    return { ok: false, error: toSuiteError(error) };
  }
}
