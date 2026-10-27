import type { SmokeCheckReason, SmokeValueType } from '@suite/contracts';

import type { CoreServices, OriginPort } from '#core/services';

// Deploy Phase 4 plan §3.1.3 (DEPLOY-38): the seam smoke checks run code through. An applet that can run a snippet on
// a Server adds `applets/<id>/smoke.ts` (code does, a lane amendment, Q14), found at build time as release gates are
// (index.ts), so deploy imports no applet. A code check always runs at code's own readOnly level. What comes back is
// the value's type, a number or a boolean value, and whether PHP reads it as true; or the class of what it threw;
// never text, which could quote a production value (the review of #394).

export interface SmokeCodeRequest {
  services: CoreServices;
  serverId: string;
  /** The deploy's current folder on the Server: `<path>/current`, or the path itself for the script strategy. */
  path: string;
  code: string;
  timeoutSeconds: number;
  origin: OriginPort;
  signal: AbortSignal;
}

export type SmokeCodeOutcome =
  | { kind: 'value'; valueType: SmokeValueType; value: number | boolean | null; truthy: boolean }
  /** It threw: the class only, never the message, which can carry a query's bindings. */
  | { kind: 'exception'; exception: string | null }
  | {
      kind: 'error';
      reason: Extract<
        SmokeCheckReason,
        'readOnlyUnavailable' | 'refusedWrite' | 'connectionFailed' | 'timeout' | 'failed'
      >;
      exception: string | null;
    };

export interface SmokeCodeRunner {
  run(request: SmokeCodeRequest): Promise<SmokeCodeOutcome>;
}

export interface SmokeRunners {
  code?: SmokeCodeRunner;
}

export const defineSmokeRunners = (runners: SmokeRunners): SmokeRunners => runners;
