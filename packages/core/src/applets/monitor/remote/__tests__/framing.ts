import { readFileSync } from 'node:fs';

import type { ServerProbe } from '@suite/contracts';

import { Framed } from '#core/servers/frame';
import type { AccessRead, SourceCursor } from '#core/applets/monitor/seams';

// Test helpers: framed output as monitor.sh sends it, from the per-distro fixtures (packages/core/test/monitor/
// fixtures/<distro>/<file>, raw command output) and from single values.

export const MARKER = '0123456789abcdef0123456789abcdef';
export const DISTROS = [
  'ubuntu-22.04',
  'ubuntu-24.04',
  'ubuntu-26.04',
  'debian-12',
  'debian-13',
  'rocky-9',
] as const;
export const APT_DISTROS = DISTROS.filter((distro) => distro !== 'rocky-9');
export type Distro = (typeof DISTROS)[number];

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const FIXTURES = new URL('../../../../../test/monitor/fixtures/', import.meta.url);

/** A fixture's text, or null when that distro has none. */
export function fixture(distro: Distro, file: string): string | null {
  try {
    return readFileSync(new URL(`${distro}/${file}`, FIXTURES), 'utf8');
  } catch {
    return null;
  }
}

export const frame = (key: string, ...fields: (string | number)[]): string =>
  `\u001e${MARKER}\u001f${[key, ...fields].join('\u001f')}`;

/** A command's output as `lines <key>` frames it: each line without control characters but tab, cut. */
export function framedLines(key: string, text: string | null, max = 65536): string[] {
  if (text === null) return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => frame(key, line.replace(CONTROL, '').slice(0, max)));
}

export const framed = (lines: readonly string[]): Framed => new Framed(lines.join('\n'), MARKER);

export const probe = (privilege: ServerProbe['privilege'] = 'sudo'): ServerProbe => ({
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  uptimeSeconds: 1000,
  load: [0.1, 0.2, 0.3],
  memory: { totalKb: 4_000_000, availableKb: 2_000_000 },
  disk: { totalKb: 40_000_000, freeKb: 20_000_000 },
  privilege,
  home: '/home/deploy',
  php: [],
  services: [],
  tools: { nginx: '1.24.0', supervisor: null, certbot: null, ufw: null },
  probedAt: '2026-11-14T00:00:00.000Z',
});

export const access = (
  privilege: ServerProbe['privilege'] = 'sudo',
  extra: Partial<AccessRead> = {},
): AccessRead => ({
  login: 'deploy',
  privilege,
  groups: { adm: false, systemdJournal: false },
  gaps: [],
  helper: null,
  appUser: false,
  family: 'apt',
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  tools: { journalctl: true, docker: true, supervisorctl: true, needrestart: true },
  ...extra,
});

/** A source as the service hands it to the cycle, with its cursor. */
export const source = (
  id: string,
  origin: 'file' | 'journal' | 'docker',
  locator: string,
  extra: { root?: boolean; kind?: SourceCursor['source']['kind']; cursor?: unknown } = {},
): SourceCursor => ({
  source: {
    id,
    origin,
    locator,
    root: extra.root ?? false,
    kind: extra.kind ?? (origin === 'journal' ? 'journal' : origin === 'docker' ? 'docker' : 'generic'),
  },
  cursor: extra.cursor ?? null,
});
