import type { ExternalSourceStatus } from '@suite/contracts';
import { onMounted, shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';

// The other apps the import feature checked on this computer, for Home's welcome, and for the database start page's
// import panel and notice. Features never import each other, so the list comes from the import feature's `importConnections.detect`
// command, checked here; without that feature it stays empty.

export interface DetectedApp {
  source: string;
  name: string;
  status: ExternalSourceStatus;
  found: boolean;
  count: number | null;
  reason?: string;
}

const STATUSES: readonly string[] = [
  'found',
  'notFound',
  'unavailable',
  'chooseFile',
] satisfies ExternalSourceStatus[];

const isApp = (value: unknown): value is DetectedApp =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as DetectedApp).source === 'string' &&
  typeof (value as DetectedApp).name === 'string' &&
  STATUSES.includes((value as DetectedApp).status) &&
  typeof (value as DetectedApp).found === 'boolean' &&
  ['string', 'undefined'].includes(typeof (value as DetectedApp).reason);

/** The apps with connections to bring in, as the welcome and the start page's notice say them. */
export interface FoundApps {
  sources: string[];
  /** How many connections they hold together. */
  count: number;
  /** Their names as one list in `locale`: "TablePlus and Beekeeper Studio". */
  names: string;
  /** Their names, one each (FirstRun v2 shows them as chips). */
  apps: string[];
  /** connections.importExternal's arguments: with one app, its wizard opens at that app. */
  importArgs: { source: string } | undefined;
}

export function foundApps(apps: readonly DetectedApp[], locale: string): FoundApps {
  const found = apps.filter((app) => app.status === 'found' && (app.count ?? 0) > 0);
  const [only] = found;
  return {
    sources: found.map((app) => app.source),
    count: found.reduce((sum, app) => sum + (app.count ?? 0), 0),
    names: new Intl.ListFormat(locale, { type: 'conjunction' }).format(found.map((app) => app.name)),
    apps: found.map((app) => app.name),
    importArgs: found.length === 1 && only ? { source: only.source } : undefined,
  };
}

export function useDetectedApps(ctx: Pick<FeatureContext, 'commands'>): Readonly<ShallowRef<DetectedApp[]>> {
  return useDetection(ctx).apps;
}

/** The apps, and whether the check is still running, so a view can hold their place until it answers. */
export function useDetection(ctx: Pick<FeatureContext, 'commands'>): {
  apps: Readonly<ShallowRef<DetectedApp[]>>;
  pending: Readonly<ShallowRef<boolean>>;
} {
  const apps = shallowRef<DetectedApp[]>([]);
  const pending = shallowRef(ctx.commands.exists('importConnections.detect'));
  onMounted(async () => {
    pending.value = ctx.commands.exists('importConnections.detect');
    if (!pending.value) return;
    const result = await ctx.commands.execute('importConnections.detect').catch(() => []);
    apps.value = Array.isArray(result) ? result.filter(isApp) : [];
    pending.value = false;
  });
  return { apps, pending };
}
