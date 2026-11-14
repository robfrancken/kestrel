import { MonitorVulnIdSchema } from '@suite/contracts';
import { z } from 'zod';

// OSV's answers as the core reads them (monitor applet design §4.6 steps 4–5, §4.15): a querybatch result and a
// vulnerability record (ossf.github.io/osv-schema), both text from outside. Every list and string is bounded, keys
// this version doesn't read are dropped, and the parts whose shape varies by ecosystem (`ecosystem_specific`,
// `database_specific`) are read one known field at a time, so an odd one leaves that field out rather than the record.

const short = z.string().max(256);
const time = z.string().max(64);
const ids = z.array(z.string().max(128)).max(200);

export const OsvSeveritySchema = z.object({ type: z.string().max(32), score: z.string().max(256) });
export type OsvSeverity = z.output<typeof OsvSeveritySchema>;

/** One event of a range: exactly one of these is set. */
export const OsvEventSchema = z.object({
  introduced: short.optional(),
  fixed: short.optional(),
  last_affected: short.optional(),
  limit: short.optional(),
});
export type OsvEvent = z.output<typeof OsvEventSchema>;

export const OsvRangeSchema = z.object({
  type: z.string().max(32),
  events: z.array(OsvEventSchema).max(1000),
});

export const OsvAffectedSchema = z.object({
  package: z.object({ ecosystem: z.string().max(128), name: z.string().max(512) }).optional(),
  ranges: z.array(OsvRangeSchema).max(200).optional(),
  versions: z.array(short).max(20_000).optional(),
  severity: z.array(OsvSeveritySchema).max(20).optional(),
  ecosystem_specific: z.unknown().optional(),
});
export type OsvAffected = z.output<typeof OsvAffectedSchema>;

export const OsvRecordSchema = z.object({
  id: MonitorVulnIdSchema,
  modified: time,
  published: time.optional(),
  withdrawn: time.optional(),
  aliases: ids.optional(),
  upstream: ids.optional(),
  summary: z.string().max(4096).optional(),
  details: z
    .string()
    .max(512 * 1024)
    .optional(),
  severity: z.array(OsvSeveritySchema).max(20).optional(),
  affected: z.array(OsvAffectedSchema).max(5000).optional(),
  references: z
    .array(z.object({ type: z.string().max(32), url: z.string().max(2048) }))
    .max(1000)
    .optional(),
  database_specific: z.unknown().optional(),
});
export type OsvRecord = z.output<typeof OsvRecordSchema>;

/** A querybatch answer: one result per query, in order, each the ids and modified times that affect it. */
export const OsvBatchSchema = z.object({
  results: z
    .array(
      z.object({
        vulns: z
          .array(z.object({ id: MonitorVulnIdSchema, modified: time }))
          .max(5000)
          .optional(),
        next_page_token: z.string().max(4096).optional(),
      }),
    )
    .max(1000),
});

// ── The parts that vary by source ────────────────────────────────────────────────────────────────────────────────

const UbuntuBinariesSchema = z.object({
  binaries: z.array(z.object({ binary_name: short, binary_version: short })).max(500),
});
const UrgencySchema = z.object({ urgency: z.string().max(64) });
const GithubSeveritySchema = z.object({ severity: z.string().max(32) });

/** The binaries a distro's fix ships, with their versions (Ubuntu's records name them); empty when not given. */
export function fixedBinaries(affected: OsvAffected): { name: string; version: string }[] {
  const parsed = UbuntuBinariesSchema.safeParse(affected.ecosystem_specific);
  return parsed.success
    ? parsed.data.binaries.map((binary) => ({ name: binary.binary_name, version: binary.binary_version }))
    : [];
}

/** Debian's urgency for the package (`low`, `medium`, `high`, `unimportant`…), or null. */
export function debianUrgency(affected: OsvAffected): string | null {
  const parsed = UrgencySchema.safeParse(affected.ecosystem_specific);
  return parsed.success ? parsed.data.urgency : null;
}

/** GitHub's rating in a GHSA record (`LOW`, `MODERATE`, `HIGH`, `CRITICAL`), or null. */
export function githubSeverity(record: OsvRecord): string | null {
  const parsed = GithubSeveritySchema.safeParse(record.database_specific);
  return parsed.success ? parsed.data.severity : null;
}
