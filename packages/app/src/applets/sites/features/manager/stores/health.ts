import type { SiteCheck, SiteCheckAction } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { manager, tryCore } from '../composables/context';
import { localhostFailed } from '../composables/health';
import { useManagerUiStore } from './ui';

// The shown site's health ladder (local sites design §10.4): its rungs, Check migrations (only when asked: it boots the
// app), and a rung's fix, whose task the Logs tab then follows. Whether this computer resolves `*.localhost` names is
// one lookup per core lifetime, so the last ladder that said tells Open in browser which URL to use.

export const useHealthStore = defineStore('sites.manager.health', () => {
  const siteId = shallowRef<string | null>(null);
  const checks = shallowRef<SiteCheck[]>([]);
  /** True once a ladder said `*.localhost` names don't resolve here; false once one said they do. */
  const localhostBroken = shallowRef(false);
  const busy = shallowRef<SiteCheckAction | 'migrations' | null>(null);
  /** The migrations rung each site last checked: later reads skip it until the user asks again. */
  const migrations = new Map<string, SiteCheck>();

  let asked = 0;
  /** Reads the ladder again; a newer read wins over a slower older one. */
  async function load(id: string, withMigrations = false): Promise<void> {
    const n = (asked += 1);
    if (siteId.value !== id) checks.value = [];
    siteId.value = id;
    const call = () =>
      manager().core.sites.checks({ siteId: id, ...(withMigrations ? { migrations: true } : {}) });
    const found = withMigrations
      ? await tryCore('sites.error.checks', call)
      : await call().catch(() => undefined);
    if (found === undefined || n !== asked) return;
    const checked = found.find((check) => check.id === 'migrations' && check.state !== 'skipped');
    if (checked) migrations.set(id, checked);
    checks.value = found.map((check) =>
      check.id === 'migrations' && check.state === 'skipped' ? (migrations.get(id) ?? check) : check,
    );
    const names = found.find((check) => check.id === 'localhostNames');
    if (names && names.state !== 'skipped') localhostBroken.value = localhostFailed(found);
  }

  /** Whether the site's ladder, while it is the one shown, says its Composer packages aren't installed. */
  const packagesMissing = (id: string): boolean =>
    siteId.value === id &&
    checks.value.some((check) => check.id === 'vendor' && check.problem === 'vendorMissing');

  async function checkMigrations(id: string): Promise<void> {
    busy.value = 'migrations';
    await load(id, true);
    busy.value = null;
  }

  /**
   * A rung's fix: a task the Logs tab follows, or (`.env` from `.env.example`) the ladder read again. A rung's managed
   * install doesn't come here: the runtimes panel installs the build its confirmation named.
   */
  async function fix(
    id: string,
    action: SiteCheckAction,
  ): Promise<{ process: string | null; installId?: string } | undefined> {
    busy.value = action;
    const result = await tryCore('sites.error.fix', () =>
      manager().core.sites.fixCheck({ siteId: id, action }),
    );
    busy.value = null;
    if (result === undefined) return undefined;
    if (result.process !== null) useManagerUiStore().showLog(id, result.process);
    else await load(id);
    return result;
  }

  return { siteId, checks, localhostBroken, busy, load, packagesMissing, checkMigrations, fix };
});
