import {
  toSuiteError,
  type MonitorCertificates,
  type MonitorEolList,
  type MonitorFeed,
  type MonitorFeedsStatus,
  type MonitorHardening,
  type MonitorScan,
  type MonitorScanTarget,
  type MonitorVulnCounts,
  type MonitorVulnFinding,
  type SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { FeatureContext } from '#app/shell/types';
import { serversContext } from '../composables/context';

// What a server's Security tab or a Project's Dependencies page shows (monitor applet design §4.6–§4.8, §5.3;
// MON-20 to MON-28): the two data feeds' state, the vulnerability findings with their counts, the server's hardening,
// certificates and end of life, and the last scan, kept current by monitor.scan.changed. A server's tab also lists its
// linked Project's findings, under the Project filter. Turning a data setting on or off reads everything again.

/** The settings that turn each feed on, on this computer only (MON-20). */
export const FEED_SETTINGS = {
  osv: 'monitor.vulnerabilityData',
  endOfLife: 'monitor.endOfLifeData',
} as const satisfies Record<MonitorFeed, string>;

const NO_COUNTS: MonitorVulnCounts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
/** What a part answers before it was read (NOT_FOUND), or before the core serves it (UNSUPPORTED): nothing to show. */
const QUIET: ReadonlySet<string> = new Set(['NOT_FOUND', 'UNSUPPORTED']);

const sameTarget = (a: MonitorScanTarget, b: MonitorScanTarget): boolean =>
  'serverId' in a
    ? 'serverId' in b && a.serverId === b.serverId
    : 'projectId' in b && a.projectId === b.projectId;

export const useMonitorSecurityStore = defineStore('monitor.security', () => {
  const settings = useSettingsStore();
  const target = shallowRef<MonitorScanTarget | null>(null);
  /** A server's linked Project, whose findings its tab lists under Project. */
  const projectId = shallowRef<string | null>(null);
  const feeds = shallowRef<MonitorFeedsStatus | null>(null);
  const findings = shallowRef<MonitorVulnFinding[]>([]);
  const counts = shallowRef<MonitorVulnCounts>(NO_COUNTS);
  const hardening = shallowRef<MonitorHardening | null>(null);
  const certificates = shallowRef<MonitorCertificates | null>(null);
  const eol = shallowRef<MonitorEolList | null>(null);
  const scan = shallowRef<MonitorScan | null>(null);
  const loaded = shallowRef(false);
  const loadError = shallowRef<SuiteError | null>(null);

  const vulnerabilityData = computed(() => settings.settings[FEED_SETTINGS.osv]);
  const endOfLifeData = computed(() => settings.settings[FEED_SETTINGS.endOfLife]);
  const scanning = computed(() => scan.value?.state === 'running');

  /** Opens the Security tab of a server (with its linked Project), or a Project's Dependencies page. */
  async function open(next: MonitorScanTarget, linkedProject: string | null = null): Promise<void> {
    const changed = target.value === null || !sameTarget(target.value, next);
    target.value = next;
    projectId.value = 'serverId' in next ? linkedProject : null;
    if (changed) {
      [findings.value, counts.value, scan.value, loaded.value] = [[], NO_COUNTS, null, false];
      [hardening.value, certificates.value, eol.value] = [null, null, null];
    }
    await refresh();
  }

  /** Reads everything again: after a scan, an ignore, or a data setting turned on or off. */
  async function refresh(): Promise<void> {
    const shown = target.value;
    if (shown === null) return;
    const { core } = serversContext();
    const linked = projectId.value;
    const serverId = 'serverId' in shown ? shown.serverId : null;
    // Each part on its own: one the core hasn't read yet (end of life before the first versions read) or doesn't
    // serve yet shows as nothing, and any other failure is said once while the rest still shows.
    let failure: SuiteError | null = null;
    const read = <T>(call: () => Promise<T>): Promise<T | null> =>
      call().catch((error: unknown) => {
        const found = toSuiteError(error);
        if (!QUIET.has(found.code)) failure ??= found;
        return null;
      });
    const [status, own, project, scans, eolList, hard, certs] = await Promise.all([
      read(() => core.monitor.feeds.status({})),
      read(() => core.monitor.vulns.list(shown)),
      linked === null ? null : read(() => core.monitor.vulns.list({ projectId: linked })),
      read(() => core.monitor.scans.list(shown)),
      read(() => core.monitor.eol.list(shown)),
      serverId === null ? null : read(() => core.monitor.hardening.list({ serverId })),
      serverId === null ? null : read(() => core.monitor.certificates.list({ serverId })),
    ]);
    if (target.value !== shown) return;
    feeds.value = status;
    findings.value = [...(own?.findings ?? []), ...(project?.findings ?? [])];
    counts.value = own?.counts ?? NO_COUNTS;
    scan.value = scans?.scans[0] ?? null;
    eol.value = eolList;
    hardening.value = hard;
    certificates.value = certs;
    loadError.value = failure;
    loaded.value = true;
  }

  /** Scan now (`monitor.scanNow`): its progress arrives as monitor.scan.changed. */
  async function scanNow(): Promise<void> {
    const shown = target.value;
    if (shown === null || scanning.value) return;
    const { scanId } = await serversContext().core.monitor.scans.run(shown);
    if (target.value === shown && scan.value?.scanId !== scanId)
      scan.value = await serversContext().core.monitor.scans.get({ scanId });
  }

  /** Turns the data feeds on (the opt-in card) or off, on this computer only. */
  async function setFeeds(on: Partial<Record<MonitorFeed, boolean>>): Promise<void> {
    for (const [feed, value] of Object.entries(on) as [MonitorFeed, boolean][])
      await settings.set(FEED_SETTINGS[feed], value);
  }

  function close(): void {
    target.value = null;
    projectId.value = null;
  }

  // A data setting turned on or off here, or in Settings: what the feeds allow has changed.
  watch([vulnerabilityData, endOfLifeData], () => void refresh());

  /** Follows the scans of what is on screen; returns the function that stops. */
  function listen(ctx: FeatureContext): () => void {
    return ctx.core.on('monitor.scan.changed', ({ scan: changed }) => {
      if (target.value === null || !sameTarget(changed.target, target.value)) return;
      scan.value = changed;
      if (changed.state !== 'running') void refresh();
    });
  }

  return {
    target,
    projectId,
    feeds,
    findings,
    counts,
    hardening,
    certificates,
    eol,
    scan,
    loaded,
    loadError,
    vulnerabilityData,
    endOfLifeData,
    scanning,
    open,
    refresh,
    scanNow,
    setFeeds,
    close,
    listen,
  };
});
