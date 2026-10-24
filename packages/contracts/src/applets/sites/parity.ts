import { z } from 'zod';

// Local sites design §4.6 (workflow 12) and the Phase 3 plan §3.5 (WP 13.21, 2.32.0): a local site against its
// environment's server. Key names and whether each is set, never a value or a hash of one; PHP's version and the
// extensions that differ. Trouble is a problem in the answer, never a rejection.

export const PARITY_PROBLEMS = ['noLocalSite', 'noServer', 'noDeployRecipe', 'serverUnreachable'] as const;
export const PHP_MATCHES = ['same', 'patch', 'minor', 'major', 'unknown'] as const;

/** A `.env` key as phpdotenv reads it (the same rule as deploy's `.env` keys). */
export const PARITY_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const MAX_PARITY_KEYS = 1000;

export interface SiteParity {
  site: { id: string; name: string } | null;
  server: { id: string; name: string } | null;
  env: { key: string; local: 'set' | 'empty' | 'missing'; server: 'set' | 'empty' | 'missing' | 'unknown' }[];
  localEnv: 'present' | 'missing';
  serverEnv: 'present' | 'missing' | 'unknown';
  truncated: boolean;
  php: { local: string | null; server: string | null; match: (typeof PHP_MATCHES)[number] };
  extensions: { name: string; local: boolean; server: boolean }[]; // differences only
  problems: (typeof PARITY_PROBLEMS)[number][];
}

const ref = z.object({ id: z.string().min(1).max(256), name: z.string().min(1).max(200) });
const version = z.string().max(64).nullable();

export const SiteParitySchema = z.object({
  site: ref.nullable(),
  server: ref.nullable(),
  env: z
    .array(
      z.object({
        key: z.string().regex(PARITY_KEY_PATTERN),
        local: z.enum(['set', 'empty', 'missing']),
        server: z.enum(['set', 'empty', 'missing', 'unknown']),
      }),
    )
    .max(MAX_PARITY_KEYS),
  localEnv: z.enum(['present', 'missing']),
  serverEnv: z.enum(['present', 'missing', 'unknown']),
  truncated: z.boolean(),
  php: z.object({ local: version, server: version, match: z.enum(PHP_MATCHES) }),
  extensions: z
    .array(
      z.object({ name: z.string().regex(/^[A-Za-z0-9_ ]{1,64}$/), local: z.boolean(), server: z.boolean() }),
    )
    .max(200),
  problems: z.array(z.enum(PARITY_PROBLEMS)).max(PARITY_PROBLEMS.length),
});
