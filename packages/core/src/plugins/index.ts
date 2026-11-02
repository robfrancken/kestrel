import type { CoreServices } from '#core/services';
import type { PluginService } from './service';

// The plugin manager of this core (WP 5.2 §3.3, §3.5). startCore makes it once its external drivers are loaded; the
// handlers reach it here. A core without one (a test core that never configured it) answers UNSUPPORTED.

export { cleanUpPlugins, createPluginService, type PluginService, type PluginServiceDeps } from './service';
export { trustOf, type TrustVerdict } from './trust-check';

const services_ = new WeakMap<CoreServices, PluginService>();

export function configurePlugins(services: CoreServices, service: PluginService): void {
  services_.set(services, service);
}

export function pluginServiceOf(services: CoreServices): PluginService | null {
  return services_.get(services) ?? null;
}
