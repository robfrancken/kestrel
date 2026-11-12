import type { ExternalSourceStatus } from '@suite/contracts';
import { onMounted, shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';

// The other apps the import feature checked on this computer, for the first run's import panel and the start page's
// notice. Features never import each other, so the list comes from the import feature's `importConnections.detect`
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

export function useDetectedApps(ctx: Pick<FeatureContext, 'commands'>): Readonly<ShallowRef<DetectedApp[]>> {
  const apps = shallowRef<DetectedApp[]>([]);
  onMounted(async () => {
    if (!ctx.commands.exists('importConnections.detect')) return;
    const result = await ctx.commands.execute('importConnections.detect').catch(() => []);
    apps.value = Array.isArray(result) ? result.filter(isApp) : [];
  });
  return apps;
}
