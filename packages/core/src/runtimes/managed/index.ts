// Managed runtimes (sites Phase 3 plan §3.1, WP 13.15): the pinned manifest, the installer, and where installed
// runtimes live. Shared core, so `code` can use a managed PHP too; WP 13.15b wires discovery and sites.managed.*.
export { InstallError } from './errors';
export { extractArchive, type ExtractDeps, type ExtractOptions } from '#core/util/install';
export { installManaged, type InstallDeps, type InstallProgress } from './install';
export {
  cleanPartial,
  folderBytes,
  installedRuntimes,
  MARKER,
  parseMarker,
  removeRuntime,
  runtimeDir,
  writeMarker,
  type InstalledRuntime,
  type RuntimeMarker,
} from './layout';
export { entryFor, loadManifest, MANIFEST, type ArchiveKind, type ManifestEntry } from './manifest';
export { PROBE_ARGS, runProbe, type ProbeRunner } from './probe';
