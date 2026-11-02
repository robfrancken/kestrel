import type { RuntimeInstallProblem } from '@suite/contracts';
import { InstallError as SharedInstallError } from '#core/util/install';

// Why a runtime install stopped (sites Phase 3 plan §3.1.3): the shared InstallError (core/src/util/install, WP 5.2
// PR 2), whose problem is one of the contract's runtime install problems: an archive problem from the download or the
// unpack, or the probe's own (`probeFailed`, `cpuUnsupported`, `missingLibrary`, `signatureInvalid`).

export const InstallError = SharedInstallError;
export type InstallError = SharedInstallError<RuntimeInstallProblem>;
