import { probeServer } from '#core/servers/probe';
import { runRead } from '#core/servers/read';
import { newMarker } from '#core/servers/remote';
import { parseAccess } from './access';
import { parseDiscovery } from './discover';
import { Framed } from './frame';
import { parseHealth } from './health';
import { parseDocker, parseFiles, parseJournals } from './logs';
import { accessScript, cycleScript, discoverScript, isUsableFile, updatesScript } from './script';
import { parseServices } from './services';
import type { MonitorRemote, SourceCursor } from './types';
import { parseUpdates } from './updates';

// The remote reads (monitor applet design §4.4, §7 "MonitorRemote"; WP 16.3): each a script from its named builder,
// run with `bash -c` through the shared read (servers/read.ts), within a deadline and an output cap, with a fresh
// marker; TOOL_FAILED (never the Server's stderr) when it fails, TIMEOUT past its deadline, CANCELLED when its caller
// cancels (runRead words them: "Could not check the server", "The scan was cancelled"). Nothing here prompts: the probe's `sudo -n true` and every root read never wait for a password (MON-3).

/** Deadlines (§4.4): a cycle 30 s, updates 90 s (the apt simulation), access and discovery 30 s. */
export const CYCLE_TIMEOUT_MS = 30_000;
export const UPDATES_TIMEOUT_MS = 90_000;
export const ACCESS_TIMEOUT_MS = 30_000;
export const DISCOVERY_TIMEOUT_MS = 30_000;
/** Output caps: a cycle's log text arrives as base64 (4/3 of its bytes), with the rest of the sample around it. */
const CYCLE_EXTRA_BYTES = 4 * 1024 * 1024;
const UPDATES_OUTPUT_MAX = 8 * 1024 * 1024;
const ACCESS_OUTPUT_MAX = 64 * 1024;
const DISCOVERY_OUTPUT_MAX = 24 * 1024 * 1024;

type FileCursor = Extract<SourceCursor, { origin: 'file' }>;

export function createMonitorRemote(): MonitorRemote {
  return {
    async access(session, signal) {
      const probe = await probeServer(session, signal);
      const marker = newMarker();
      const output = await runRead(
        session,
        accessScript(marker),
        { name: 'check', timeoutMs: ACCESS_TIMEOUT_MS, maxOutputBytes: ACCESS_OUTPUT_MAX },
        signal,
      );
      return parseAccess(new Framed(output, marker), probe);
    },

    async cycle(input, signal) {
      const marker = newMarker();
      const { session, ...rest } = input;
      const output = await runRead(
        session,
        cycleScript(marker, rest),
        {
          name: 'check',
          timeoutMs: CYCLE_TIMEOUT_MS,
          maxOutputBytes: Math.ceil((input.budgetBytes * 4) / 3) + CYCLE_EXTRA_BYTES,
        },
        signal,
      );
      const framed = new Framed(output, marker);
      const health = parseHealth(framed);
      const appPaths = input.appPaths ?? [];
      const files = input.sources.filter((source): source is FileCursor => source.origin === 'file');
      const usable = files.filter((source) => isUsableFile(source, appPaths));
      const read = parseFiles(framed, output, marker, usable);
      return {
        at: new Date().toISOString(),
        health,
        services: parseServices(framed, health.clock?.offsetMinutes ?? 0),
        ...read,
        unavailable: [
          ...files
            .filter((source) => !usable.includes(source))
            .map((source) => ({ id: source.id, reason: 'unusualPath' as const })),
          ...read.unavailable,
        ],
        ...parseJournals(framed, input.sources),
        docker: parseDocker(framed, input.sources),
      };
    },

    async updates(session, family, access, signal) {
      const marker = newMarker();
      const output = await runRead(
        session,
        updatesScript(marker, family, access),
        { name: 'check', timeoutMs: UPDATES_TIMEOUT_MS, maxOutputBytes: UPDATES_OUTPUT_MAX },
        signal,
      );
      return parseUpdates(new Framed(output, marker), family);
    },

    async discover(session, apps, signal) {
      const marker = newMarker();
      const output = await runRead(
        session,
        discoverScript(marker, apps),
        { name: 'scan', timeoutMs: DISCOVERY_TIMEOUT_MS, maxOutputBytes: DISCOVERY_OUTPUT_MAX },
        signal,
      );
      return parseDiscovery(new Framed(output, marker), apps);
    },
  };
}
