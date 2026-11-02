import { currentPlatform } from '#core/external-drivers/discovery';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import { appVersion } from '#core/util/app-version';
import { REGISTRY_KEYS, type RegistryKey } from './keys';
import { createRegistryService, type RegistryService } from './service';

// The driver registry's service for this core (WP 5.2 §3.1), made on first use. Its keys are the app's own; tests (and,
// in PR 8, main in a test build that isn't packaged) pass the fake registry's key and artifact origin through
// `startCore`'s `plugins` option, never through a setting.

export { DEFAULT_REGISTRY_URL, STALE_MS, type RegistryService, type VerifiedIndex } from './service';
export { REGISTRY_KEYS, keyIdOf, vouches, type RegistryKey, type RegistryKeyStatus } from './keys';
export { openSignedRegistry, RegistryError, REGISTRY_PREFIX, MAX_REGISTRY_BYTES } from './signature';
export { parseIndex, type RegistryIndex, type RegistryPlugin, type RegistryVersion } from './schema';

/** Test-only: the registry's keys and a loopback origin for artifacts (plan §3.10). */
export interface RegistryTestOptions {
  registryKeys?: readonly RegistryKey[];
  artifactOrigin?: string;
}

const options = new WeakMap<CoreServices, RegistryTestOptions>();
const instances = new WeakMap<CoreServices, RegistryService>();

/** Sets this core's test-only registry options; startCore calls it before any call is served. */
export function configureRegistry(services: CoreServices, testOptions: RegistryTestOptions = {}): void {
  options.set(services, testOptions);
}

/** The keys this core trusts: the built-in ones, or a test core's. */
export const registryKeysOf = (services: CoreServices): readonly RegistryKey[] =>
  options.get(services)?.registryKeys ?? REGISTRY_KEYS;

/** A test core's artifact origin (its loopback registry), else null: archives come from GitHub. */
export const artifactOriginOf = (services: CoreServices): string | null =>
  options.get(services)?.artifactOrigin ?? null;

export function registryOf(services: CoreServices): RegistryService {
  let service = instances.get(services);
  if (!service) {
    const testOptions = options.get(services) ?? {};
    service = createRegistryService({
      store: services.store,
      gate: runtimeInternals(services).egress,
      keys: testOptions.registryKeys ?? REGISTRY_KEYS,
      appVersion: appVersion(),
      platform: currentPlatform(),
      now: () => new Date(),
      logger: services.logger,
      ...(testOptions.artifactOrigin === undefined ? {} : { artifactOrigin: testOptions.artifactOrigin }),
    });
    instances.set(services, service);
  }
  return service;
}
