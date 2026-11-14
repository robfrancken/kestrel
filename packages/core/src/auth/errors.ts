import type { AuthConfig, EngineId } from '@suite/contracts';

// WP 5.19 §3.9, errors from the database: an AUTH_FAILED on a connection that signs in with a cloud token keeps its
// code and gains a hint naming what the server or the identity is missing.

/** The hint for a refused cloud token, by the sign-in and the engine; null without a token sign-in. */
export function cloudAuthHint(auth: AuthConfig | null | undefined, engine: EngineId): string | null {
  if (auth?.kind === 'awsRdsIam')
    return engine === 'mysql' || engine === 'mariadb'
      ? "Check that the user was created IDENTIFIED WITH AWSAuthenticationPlugin AS 'RDS', and that your IAM policy allows `rds-db:connect`."
      : 'Check that the user has the `rds_iam` role and that your IAM policy allows `rds-db:connect`.';
  if (auth?.kind === 'azureEntra')
    return "Check that the server's Entra admin created this user for your identity, and that the user name matches it.";
  if (auth?.kind === 'awsRedshiftIam')
    return 'Check that your IAM policy allows `redshift:GetClusterCredentialsWithIAM` (or `redshift-serverless:GetCredentials`) for this cluster or workgroup and database.';
  if (auth?.kind === 'gcpCloudSqlIam')
    return 'Check that the instance has IAM database authentication on, that your identity is a database user (Postgres: the e-mail, without `.gserviceaccount.com` for a service account), and that it has the Cloud SQL Instance User role.';
  return null;
}
