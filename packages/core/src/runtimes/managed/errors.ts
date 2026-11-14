import type { RuntimeInstallProblem } from '@suite/contracts';
import { InstallError as SharedInstallError } from '#core/util/install';

// Why a runtime install stopped (sites Phase 3 plan §3.1.3): the shared InstallError (core/src/util/install, WP 5.2
// PR 2), whose problem is one of the contract's runtime install problems: an archive problem from the download or the
// unpack, or the probe's own (`probeFailed`, `cpuUnsupported`, `missingLibrary`, `signatureInvalid`).

// The same class, typed so a runtime's problem names are checked where one is thrown (review of #491).
export const InstallError = SharedInstallError as new (
  ...args: ConstructorParameters<typeof SharedInstallError<RuntimeInstallProblem>>
) => SharedInstallError<RuntimeInstallProblem>;
export type InstallError = SharedInstallError<RuntimeInstallProblem>;
