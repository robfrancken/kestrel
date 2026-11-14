// Cloud sign-in (WP 5.19 §3.5): the token provider and its minters. PR 6 builds a provider per runtime, and one per
// `connections.test`, from these.

export {
  createTokenProvider,
  type CloudToken,
  type MintContext,
  type MintedToken,
  type TokenDeps,
  type TokenKind,
  type TokenMinter,
  type TokenProvider,
} from './tokens';
export { rdsIamMinter, type RdsIamDeps } from './aws-rds-iam';
export { redshiftIamMinter, type RedshiftIamDeps } from './aws-redshift-iam';
export {
  ENTRA_LOGIN_HOST,
  entraEgressRules,
  entraTenant,
  mintEntraToken,
  type EntraAuth,
  type EntraDeps,
  type EntraToken,
} from './azure-entra';
