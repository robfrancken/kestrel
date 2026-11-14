import type { SshSession } from '@suite/ssh';

import { probeServer } from '#core/servers/probe';
import { runRead, runReadOutput } from '#core/servers/read';
import { newMarker, refuseCut } from '#core/servers/remote';
import type { ServerApp } from '#core/servers/server-apps';
import { osEcosystem } from '../inventory/os';
import { unreadLockfile } from '../inventory/parse';
import { INVENTORY_FILE_MAX_BYTES, type InventoryFile } from '../inventory/types';
import type { InventoryRead, MonitorRemote } from '../seams';
import { accessRead, parseLogin } from './access';
import { discoveryRead, parseDiscovery, readsAsRoot, type RootCheck } from './discover';
import { Framed } from '#core/servers/frame';
import { parseHealth } from './health';
import { appName, parseLockfileList, parseLockfileRead, parseOsPackages } from './inventory';
import { helperVerdicts, parseChunks, rootVerdicts } from './logs';
import { planCycle } from './plan';
import {
  checkScript,
  cycleScript,
  discoverScript,
  inventoryApps,
  inventoryScript,
  lockfileScript,
  updatesScript,
  watcherScript,
} from './script';
import { rootReads } from './values';
import { parseServices } from './services';
import type { Discovery, LoginRead, ReadHelper } from './types';
import { parseSites } from './sites';
import { parseUpdates } from './updates';
import { parseWatcher } from './watcher';

// The remote reads (monitor applet design §4.4, §7 "MonitorRemote"; WP 16.3), as the service consumes them
// (../seams.ts): each a script from its named builder, run with `bash -c` through the shared read (servers/read.ts)
// within a deadline and an output cap, with a fresh marker; TOOL_FAILED (never the Server's stderr) when it fails,
// TIMEOUT past its deadline, CANCELLED when its caller cancels (runRead words them: "Could not check the server",
// "The scan was cancelled"). Nothing here prompts: the probe's and the check's `sudo -n true` and every root read
// never wait for a password (MON-3).
//
// Discovery is a scan (units, nginx's sites, the logs and apps, and the login's groups and tools) and the
// shared safe-read check of the logs only root can read; access is the shared probe and the same scan, without the
// seam's apps. The cycle is one read. The inventory (Phase 2) is a list of the OS's packages and the lockfiles each
// live release holds, then one read per lockfile, whole up to 16 MiB.

/** Deadlines (§4.4): a cycle 30 s, updates 90 s (the apt simulation), the rest 30 s. */
export const CYCLE_TIMEOUT_MS = 30_000;
export const UPDATES_TIMEOUT_MS = 90_000;
export const SCAN_TIMEOUT_MS = 30_000;
/** Output caps: a cycle's log text arrives as base64 (4/3 of its bytes), with the rest of the sample around it. */
const CYCLE_EXTRA_BYTES = 4 * 1024 * 1024;
const UPDATES_OUTPUT_MAX = 8 * 1024 * 1024;
const SCAN_OUTPUT_MAX = 24 * 1024 * 1024;
const CHECK_OUTPUT_MAX = 256 * 1024;
/** The watcher's read: its samples at most 4 MiB, with its alerts, config and frames around them. */
const WATCHER_OUTPUT_MAX = 6 * 1024 * 1024;
/** The inventory's list (up to 50,000 packages), and one lockfile as base64 (4/3 of its bytes) with its frame. */
export const INVENTORY_TIMEOUT_MS = 60_000;
const INVENTORY_OUTPUT_MAX = 16 * 1024 * 1024;
const LOCKFILE_OUTPUT_MAX = Math.ceil(((INVENTORY_FILE_MAX_BYTES + 1) * 4) / 3) + 64 * 1024;

async function scan(
  session: SshSession,
  apps: readonly ServerApp[],
  signal?: AbortSignal,
): Promise<{ discovery: Discovery; login: LoginRead }> {
  const marker = newMarker();
  const output = await runRead(
    session,
    discoverScript(marker, apps),
    { name: 'scan', timeoutMs: SCAN_TIMEOUT_MS, maxOutputBytes: SCAN_OUTPUT_MAX },
    signal,
  );
  const framed = new Framed(output, marker);
  return { discovery: parseDiscovery(framed, apps), login: parseLogin(framed) };
}

/** The check; through the read helper (`via helper`), its verdicts on the sources its file lists, by their ids. */
async function rootCheck(
  session: SshSession,
  paths: readonly string[],
  helper: ReadHelper | null,
  signal?: AbortSignal,
): Promise<RootCheck> {
  const marker = newMarker();
  const output = await runRead(
    session,
    checkScript(marker, paths, helper),
    { name: 'check', timeoutMs: SCAN_TIMEOUT_MS, maxOutputBytes: CHECK_OUTPUT_MAX },
    signal,
  );
  const framed = new Framed(output, marker);
  const root = framed.value('root') === '1';
  const ids = new Map(helper?.sources.map((source) => [source.path, source.id]) ?? []);
  return {
    root,
    verdicts: !root
      ? new Map()
      : framed.value('via') === 'helper'
        ? helperVerdicts(
            framed,
            paths.map((path) => ({ id: ids.get(path) ?? path, path })),
          )
        : rootVerdicts(output, marker, paths),
    containers: framed.lines('docker').map((line) => line.split('\t')[0] ?? ''),
  };
}

export function createMonitorRemote(): MonitorRemote {
  return {
    async access(session, signal) {
      const probe = await probeServer(session, signal);
      const { discovery, login } = await scan(session, [], signal);
      return accessRead(probe, login, discovery);
    },

    async cycle(input, signal) {
      const { session, access, budgetBytes, pinned, sites = [] } = input;
      const plan = planCycle(input.sources, access.privilege === 'root');
      const maxOutputBytes = Math.ceil((budgetBytes * 4) / 3) + CYCLE_EXTRA_BYTES;
      const readCycle = async (budget: number) => {
        const marker = newMarker();
        const script = cycleScript(marker, { plan, access, budgetBytes: budget, pinned, sites });
        const options = { name: 'check', timeoutMs: CYCLE_TIMEOUT_MS, maxOutputBytes };
        return { marker, ...(await runReadOutput(session, script, options, signal)) };
      };
      // A read the session cut is never parsed: a chunk it cut short would move its file's cursor past bytes that never
      // came, and Docker's `since` past lines that didn't. It is read again from the same cursors with a quarter of the
      // files' budget, which leaves the journal and Docker more of the same cap, and refused when that is cut too.
      let cycle = await readCycle(budgetBytes);
      if (cycle.truncated) cycle = await readCycle(Math.floor(budgetBytes / 4));
      refuseCut(cycle, 'Could not check the server');
      const { marker, stdout: output } = cycle;
      const framed = new Framed(output, marker);
      const health = parseHealth(framed);
      const mode = rootReads(access);
      const read = parseChunks(framed, output, marker, plan, {
        serverSeconds: Math.floor(health.serverTime / 1000),
        root: mode !== null,
        helper: mode === 'helper',
      });
      return {
        health,
        services: parseServices(framed, health.offsetMinutes),
        chunks: read.chunks,
        unavailable: read.unavailable,
        sites: parseSites(framed, sites),
      };
    },

    async updates(session, family, access, signal) {
      const marker = newMarker();
      const output = await runRead(
        session,
        updatesScript(marker, family, rootReads(access), access.tools.needrestart),
        { name: 'check', timeoutMs: UPDATES_TIMEOUT_MS, maxOutputBytes: UPDATES_OUTPUT_MAX },
        signal,
      );
      return parseUpdates(new Framed(output, marker), family);
    },

    async inventory(session, { access, apps }, signal) {
      const ecosystem = osEcosystem(access.os);
      const plain = inventoryApps(apps);
      const marker = newMarker();
      const output = await runRead(
        session,
        inventoryScript(marker, { packages: ecosystem?.family ?? null, apps: plain }),
        { name: 'scan', timeoutMs: INVENTORY_TIMEOUT_MS, maxOutputBytes: INVENTORY_OUTPUT_MAX },
        signal,
      );
      const framed = new Framed(output, marker);
      const read: InventoryRead = {
        os: parseOsPackages(framed, ecosystem),
        apps: plain.map((app) => ({ app: appName(app.appPath), files: [] as InventoryFile[] })),
      };
      for (const lockfile of parseLockfileList(framed, plain.length)) {
        let file: InventoryFile;
        if (lockfile.state !== 'ok') file = unreadLockfile(lockfile.format, lockfile.file, lockfile.state);
        else {
          const one = newMarker();
          const text = await runRead(
            session,
            lockfileScript(one, plain[lockfile.app]!, lockfile.file),
            { name: 'scan', timeoutMs: INVENTORY_TIMEOUT_MS, maxOutputBytes: LOCKFILE_OUTPUT_MAX },
            signal,
          );
          file = parseLockfileRead(new Framed(text, one), lockfile);
        }
        read.apps[lockfile.app]!.files.push(file);
      }
      return read;
    },

    async discover(session, apps, signal) {
      const { discovery, login } = await scan(session, apps, signal);
      const rootLogin = login.login === 'root';
      const candidates = discovery.files
        .filter((file) => readsAsRoot(file, rootLogin))
        .map((file) => file.path);
      return discoveryRead(discovery, login, await rootCheck(session, candidates, login.helper, signal));
    },

    async watcher(session, since, signal) {
      const marker = newMarker();
      const output = await runRead(
        session,
        watcherScript(marker, since),
        { name: 'check', timeoutMs: SCAN_TIMEOUT_MS, maxOutputBytes: WATCHER_OUTPUT_MAX },
        signal,
      );
      return parseWatcher(new Framed(output, marker), since, Date.now());
    },
  };
}
