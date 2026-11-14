import type { AuthConfig, CloudTool, ConnectionConfig } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { entraEgressRules, mintEntraToken } from '#core/auth/azure-entra';
import { rdsIamMinter } from '#core/auth/aws-rds-iam';
import { redshiftIamMinter } from '#core/auth/aws-redshift-iam';
import {
  createTokenProvider,
  type CloudToken,
  type MintContext,
  type TokenProvider,
} from '#core/auth/tokens';
import { EGRESS_REASONS, type EgressGrant, type HostRule } from '#core/egress';
import { programApprover } from '#core/programs/approve';
import type { Logger, MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { cloudToolSearch, ensureCloudTool } from '#core/tunnels/tools';

// Cloud sign-in for one opening or one test (WP 5.19 §3.5, §3.7, §3.8): a token provider whose minters read this
// connection's `cloudSecret`, approve a configured tool on the asking window (or the opening one, for a background
// refresh), and post Entra's client secret only under the connection's own sign-in purpose. The rules sign-in adds
// join the open's one rule set.

export interface CloudSignInDeps {
  store: Pick<AppStore, 'settings' | 'programApprovals'>;
  main: MainClient;
  egress: EgressGate;
  logger: Logger;
}

export interface CloudSignInContext {
  /**
   * The connection's `cloudSecret` (a typed AWS key's secret, an Entra client secret), read under the mint's signal, so
   * a background refresh's read ends when the token is forgotten (review of #522, 7).
   */
  secret(signal: AbortSignal): Promise<string | null>;
  /** The connection's grant: Entra's call is recorded under its sign-in purpose. */
  grant: EgressGrant;
  /** The engine's default port, for a connection that names none. */
  defaultPort: number | null;
  /** The window that opened or tests the connection, for a refresh that has none of its own. */
  windowId: string | null;
}

/** The token provider for one runtime or one test. */
export function cloudSignIn(deps: CloudSignInDeps, ctx: CloudSignInContext): TokenProvider {
  const tool = (name: CloudTool, mint: MintContext) =>
    ensureCloudTool(name, {
      search: cloudToolSearch(deps.store.settings.get()),
      approve: programApprover(
        { windowId: mint.origin?.windowId ?? ctx.windowId, signal: mint.signal },
        deps,
      ),
      phase: 'token',
    });
  return createTokenProvider({
    logger: deps.logger,
    mint: {
      awsRdsIam: (config, mint) =>
        rdsIamMinter({
          aws: () => tool('aws', mint),
          secret: () => ctx.secret(mint.signal),
          defaultPort: () => ctx.defaultPort,
        })(config, mint),
      awsRedshiftIam: (config, mint) =>
        redshiftIamMinter({
          aws: () => tool('aws', mint),
          secret: () => ctx.secret(mint.signal),
        })(config, mint),
      azureEntra: (config, mint) => {
        const auth = config.auth as Extract<AuthConfig, { kind: 'azureEntra' }>;
        return mintEntraToken(auth, {
          signal: mint.signal,
          az: () => tool('az', mint),
          secret: () => ctx.secret(mint.signal),
          gate: deps.egress,
          purpose: ctx.grant.purpose(EGRESS_REASONS.signIn),
        });
      },
    },
  });
}

/** The rules sign-in adds to the open's one rule set: Entra's host for a client secret. */
export const signInRules = (auth: AuthConfig | null | undefined): HostRule[] =>
  auth?.kind === 'azureEntra' ? entraEgressRules(auth) : [];

const hhmm = (at: number): string => new Date(at).toISOString().slice(11, 16);

/** `connections.test`'s `token` step message: whose token, and until when (UTC). */
export function tokenMessage(config: Pick<ConnectionConfig, 'user'>, token: CloudToken): string {
  if (token.kind === 'awsRedshiftIam')
    return `Redshift credentials for ${token.user ?? ''}, valid until ${hhmm(token.expiresAt)} UTC`;
  return token.kind === 'awsRdsIam'
    ? `AWS IAM token for ${config.user ?? ''}, valid until ${hhmm(token.expiresAt)} UTC`
    : `Entra token, valid until ${hhmm(token.expiresAt)} UTC`;
}
