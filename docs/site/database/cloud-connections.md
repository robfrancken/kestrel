# Cloud tunnels and sign-in

Many production databases can't be reached directly: they sit in a private network, and you get to them through AWS Systems Manager or a Kubernetes cluster, and sign in with a short-lived cloud token instead of a password. {brand} does this with the cloud tools you already use: the AWS CLI, `kubectl`, the Azure CLI and Google's Cloud SQL Auth Proxy. They keep your credentials; {brand} only runs them.

This page covers what each tunnel and sign-in needs, where your credentials come from, TLS, what the Network page lists, and how to fix each failure. For the rest of the connection form, see [Connections and SSH](./connections.md).

## What you can use

| In the connection form                      | What it does                                                                                              | Engines                    | What it runs                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------- |
| **Cloud tunnel: AWS Systems Manager (SSM)** | Port forwarding through an EC2 instance (or another managed node) to a host it can reach, such as RDS     | any engine with a host     | the AWS CLI and the Session Manager plugin     |
| **Cloud tunnel: Kubernetes port-forward**   | `kubectl port-forward` to a pod or a service                                                              | any engine with a host     | `kubectl`                                      |
| **Sign in with: AWS IAM**                   | An RDS IAM token instead of a password                                                                    | PostgreSQL, MySQL, MariaDB | the AWS CLI                                    |
| **Sign in with: Azure Entra ID**            | An Entra ID token instead of a password, for flexible servers                                             | PostgreSQL, MySQL          | the Azure CLI, or nothing with a client secret |
| **Sign in with: AWS IAM** (Redshift)        | Temporary Redshift credentials instead of a password, for a provisioned cluster or a Serverless workgroup | Redshift                   | the AWS CLI                                    |
| **Sign in with: Google Cloud SQL IAM**      | The Cloud SQL Auth Proxy reaches the instance and signs in with your Google identity                      | PostgreSQL, MySQL          | the Cloud SQL Auth Proxy                       |

- **A tunnel and a sign-in combine:** an AWS SSM tunnel with AWS IAM sign-in is the usual way to reach a private RDS database. With both, the profile, region and access key are shared.
- **A cloud tunnel replaces SSH:** a connection uses an SSH tunnel or a cloud tunnel, not both.
- **Cloud sign-in replaces the password:** a [pre-connect command](./connections.md#pre-connect-command) can still run, but it can't output the password.
- **Google Cloud SQL IAM sign-in is its own tunnel:** the Cloud SQL Auth Proxy, so it can't go through SSH or another cloud tunnel.

## The tools

Install the tools for what you use, from their makers:

| Tool                                                | Needed for                                             | Install                                                                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| AWS CLI, version 2 (`aws`)                          | AWS SSM tunnels, AWS IAM sign-in                       | [Installing the AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)                                             |
| Session Manager plugin                              | AWS SSM tunnels                                        | [Install the Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) |
| `kubectl`                                           | Kubernetes tunnels                                     | [Install kubectl](https://kubernetes.io/docs/tasks/tools/)                                                                                          |
| Azure CLI (`az`)                                    | Azure Entra ID sign-in, unless you use a client secret | [Install the Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli)                                                                    |
| Cloud SQL Auth Proxy, version 2 (`cloud-sql-proxy`) | Google Cloud SQL IAM sign-in                           | [Install the Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/connect-auth-proxy#install)                                           |

The connection form lists each tool the chosen tunnel and sign-in need: where {brand} found it and its version, or what to do when it's missing.

### How {brand} finds them

{brand} runs each tool by its absolute path, never through a shell, so what runs is the file it found:

1. **The path you set** in **Settings → {applet.database} → Cloud tools**, if any. It must be an absolute path to the file. If the file isn't there, {brand} says so and doesn't look anywhere else.
2. **Otherwise your `PATH`,** then the usual install folders a desktop app's `PATH` often lacks: `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin` on macOS and Linux, plus each tool's own folder:
   - the AWS CLI: `/usr/local/aws-cli` on macOS, `Program Files\Amazon\AWSCLIV2` on Windows;
   - the Session Manager plugin: `/usr/local/sessionmanagerplugin/bin` on macOS and Linux, `Program Files\Amazon\SessionManagerPlugin\bin` on Windows;
   - `kubectl`: Docker Desktop's `Program Files\Docker\Docker\resources\bin` on Windows.

To point {brand} at a tool, open **Settings → {applet.database} → Cloud tools**. Each tool has a path field: leave it empty to let {brand} find the tool, type the file's path, or use **Choose…** to pick it. **Detect** says which file {brand} would run and its version, or why it can't run it. A path you set needs your approval before it runs (see below).

On Windows only an `.exe` runs, never a `.cmd`, `.bat` or `.ps1`. The Azure CLI ships as `az.cmd`, so {brand} runs the CLI's own `python.exe` instead, from the `CLI2` folder two levels above `wbin\az.cmd`.

The tools run with your environment, minus {brand}'s own variables and database passwords, so they find your profiles, kubeconfig and sign-in plugins as they do in a terminal. The AWS CLI finds the Session Manager plugin by name: {brand} puts the plugin it found first on the CLI's `PATH`, so the plugin that runs is the one the form showed.

### Approving a tool you configured

A tool {brand} finds itself runs without asking. A path you set in Settings runs nothing, not even `--version` to read its version, until you approve it. Settings can come from an imported file, so a path alone isn't your consent.

- The first time it's needed, {brand} asks **Run a program?** with the full path. Choose **Run** only for a program you recognise.
- {brand} asks again whenever the path changes. A link the path goes through can change (a Homebrew upgrade, say) without asking again.
- Until you approve it, the form shows the tool as not approved, with no version. If you decline, {brand} doesn't ask again until you change the setting or restart {brand}.

## AWS SSM tunnels

An AWS SSM tunnel uses Session Manager's port forwarding to a remote host (the `AWS-StartPortForwardingSessionToRemoteHost` document): {brand} starts `aws ssm start-session` through an instance that can reach the database, and connects to the local end. Nothing needs to listen on the internet, and no SSH key is involved.

Fill in:

- **Target:** the instance id, such as `i-0123456789abcdef0` (or a managed node `mi-…`, or an ECS task `ecs:…`).
- **Database host from there** and **Port:** the database as the instance sees it. They follow **Host** and **Port** until you change them. Leave **Host** as the database's real name (the RDS endpoint, for example): TLS checks the certificate against it, and an RDS IAM token is signed for it.
- **Profile:** one of your AWS CLI profiles (from `aws configure list-profiles`), or none for the default.
- **Region:** the target's region, or empty to use the profile's (or `AWS_REGION`).
- **Use an access key instead:** an access key id and its secret access key, in place of a profile.

Your AWS identity needs `ssm:StartSession` on the instance and on the document, and the instance's SSM agent must be running and able to reach SSM.

**The idle timeout.** Session Manager ends a session that has been idle for its idle session timeout, 20 minutes unless your account changed it. {brand} sends no keepalive queries, so an idle connection holds no cloud session. When the session ends, {brand} keeps the connection's local port, and the next query starts a new session and waits for it: you see a short delay, not an error. To make idle sessions last longer, raise **Idle session timeout** in Session Manager's preferences (up to 60 minutes): see [Specify an idle session timeout value](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-preferences-timeout.html).

::: warning Old Session Manager plugins
The AWS CLI hands a Session Manager plugin older than **1.2.536.0** the session's StartSession response, its session token included, on the plugin's command line, where other users of the same computer can read it. Newer plugins get it in their environment instead. {brand} marks an older plugin as outdated, and the form and **Test** warn about it. [Update the plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/plugin-version-history.html).
:::

## Kubernetes tunnels

A Kubernetes tunnel runs `kubectl port-forward` to a pod or a service, on `127.0.0.1` only. Fill in:

- **Kubeconfig:** your default (`KUBECONFIG`, or `~/.kube/config`), or a file you pick, as you pick an SSH key file.
- **Context:** one of the kubeconfig's contexts.
- **Namespace:** from the cluster's list, or typed when your user can't list namespaces.
- **Target:** a service or a running pod, with its ports, and the **Port** to forward to.

Through a service, each new tunnel picks a running pod, so if the pod is replaced, the next query reconnects to the new one.

**Contexts that sign in by running a command.** A kubeconfig user can sign in with an `exec` plugin, such as `aws eks get-token`, `gke-gcloud-auth-plugin` or `kubelogin`: `kubectl` runs that command each time it talks to the cluster. Reading the contexts runs nothing, so for such a context:

- the form shows the command and its arguments, with the value after a secret-named flag such as `--token` or `--client-secret` masked;
- the namespace and target lists wait until you press **Load namespaces** beneath it, so nothing runs before you've seen what will.

There's no other approval: it's your kubeconfig, run by your `kubectl`. A user that signs in with an `auth-provider` (such as `oidc`) runs no local command, so its lists load at once.

Your Kubernetes user needs `get` and `list` on pods and services in the namespace for the lists, and `create` on `pods/portforward` for the tunnel.

## AWS IAM sign-in (RDS)

With **Sign in with: AWS IAM**, {brand} asks the AWS CLI for an RDS IAM token (`aws rds generate-db-auth-token`) each time it signs in, and sends it as the password. The CLI signs the token on your computer with your profile's credentials, or an access key you enter. A token lasts 15 minutes.

On the database side, IAM authentication must be on, and the user set up for it:

- PostgreSQL: the user has the `rds_iam` role (`GRANT rds_iam TO app_user;`);
- MySQL and MariaDB: the user was created `IDENTIFIED WITH AWSAuthenticationPlugin AS 'RDS'`;
- and your IAM policy allows `rds-db:connect` for that user. See [IAM database authentication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.html).

## Azure Entra ID sign-in

With **Sign in with: Azure Entra ID**, {brand} signs in to an Azure Database for PostgreSQL or MySQL flexible server with an Entra ID token. Choose how:

- **Your `az login`** (the default): {brand} runs `az account get-access-token --resource-type=oss-rdbms`, optionally for a **tenant** you enter.
- **A client secret:** enter the **tenant id**, the **client id** of an app registration and its **client secret**. {brand} asks Entra ID for the token itself, over HTTPS to `login.microsoftonline.com`, and the Azure CLI isn't needed.

The server's Entra admin must have created a database user for your identity, and the **User** must match it.

## AWS IAM sign-in (Redshift)

With **Sign in with: AWS IAM** on a Redshift connection, {brand} asks the AWS CLI for temporary credentials each time it signs in, with your profile's credentials or an access key you enter, as for RDS. Choose what you connect to:

- **Provisioned cluster:** its **cluster identifier**. {brand} runs `aws redshift get-cluster-credentials-with-iam`.
- **Serverless workgroup:** the **workgroup**'s name. {brand} runs `aws redshift-serverless get-credentials`.

Both answer with the database user to sign in as (`IAM:<your IAM user>`, or `IAMR:<your role>`) and a password for it, so the form has no **User**: Redshift names it. **Database**, when set, is the database the credentials are for. They last 15 minutes unless your setup says otherwise.

Your IAM policy needs `redshift:GetClusterCredentialsWithIAM` on the cluster, or `redshift-serverless:GetCredentials` on the workgroup. See [Using IAM authentication to generate database user credentials](https://docs.aws.amazon.com/redshift/latest/mgmt/generating-user-credentials.html).

## Google Cloud SQL IAM sign-in

With **Sign in with: Google Cloud SQL IAM**, {brand} runs your Cloud SQL Auth Proxy (`cloud-sql-proxy --auto-iam-authn`) for the instance, on this computer's loopback, and connects through it. The proxy finds the instance through the Cloud SQL Admin API, reaches it over mutual TLS, checks its identity, and signs in for you with your **Application Default Credentials**. No token passes through {brand}, and no password is sent.

Fill in:

- **Instance connection name:** `project:region:instance`, as the instance's **Overview** page shows it.
- **Connect through:** its public IP, its private IP (from a network that can reach it), or Private Service Connect.
- **User:** the database user Cloud SQL made for your Google identity. For PostgreSQL, a user's email address, or a service account's without `.gserviceaccount.com`; for MySQL, the part of the email before `@`.

**Host** and **Port** aren't used: the proxy is the way in. On the Google Cloud side:

- the instance has IAM database authentication on (the `cloudsql.iam_authentication` flag for PostgreSQL, `cloudsql_iam_authentication` for MySQL), and your identity is added to it as an IAM user;
- your identity has the **Cloud SQL Client** and **Cloud SQL Instance User** roles, and the project has the Cloud SQL Admin API on;
- your Application Default Credentials are set: run `gcloud auth application-default login`, or set `GOOGLE_APPLICATION_CREDENTIALS` to a service account's key file. See [IAM database authentication](https://cloud.google.com/sql/docs/postgres/iam-authentication).

## Credentials: where they come from, what {brand} stores

Your credentials stay with your tools. {brand} reads none of these files and stores none of what's in them:

| Credential                                                                                                       | Read by                         | What {brand} keeps                                                                   |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| AWS profiles, SSO sign-ins, `credential_process` and assumed roles (`~/.aws`)                                    | the AWS CLI                     | the profile's name                                                                   |
| Your kubeconfig, its certificates, tokens and sign-in plugins                                                    | `kubectl`                       | the context, namespace and target names, and the kubeconfig's path if you picked one |
| Your `az login` (`~/.azure`)                                                                                     | the Azure CLI                   | nothing                                                                              |
| Your Application Default Credentials (`gcloud auth application-default login`, `GOOGLE_APPLICATION_CREDENTIALS`) | the Cloud SQL Auth Proxy        | nothing                                                                              |
| An AWS secret access key you type                                                                                | {brand}, to hand to the AWS CLI | the access key id in the connection; the secret in your system's secret store        |
| An Entra client secret you type                                                                                  | {brand}, for one HTTPS request  | the secret in your system's secret store                                             |

- **Only what you type is stored.** A secret access key or client secret is saved as the connection's cloud secret, encrypted with your operating system's secret storage, as passwords are (see [Passwords and other secrets](./connections.md#passwords-and-other-secrets)). The form never shows it again, and it's never exported.
- **A typed secret goes only where it's needed:** a secret access key into the AWS CLI's environment (with `AWS_PROFILE` and `AWS_SESSION_TOKEN` removed), never on its command line; a client secret only in the body of the request to Entra ID.
- **Sign-in tokens are never stored,** and nor are Redshift's temporary passwords. {brand} gets one when it signs in, keeps it in memory, and gets the next one a few minutes before it expires, so a new tab or a reconnect doesn't wait for the CLI. A token never reaches the window, a log, an error message or the command line of any program {brand} runs, and it's dropped when the connection closes.
- **"Kept in memory" means sealed:** {brand} keeps a token encrypted (AES-GCM) with a key that lives only in its running process. That keeps it out of logs, crash dumps and anything written to disk. It doesn't stop a program that can read {brand}'s memory.
- **The tunnel's processes don't outlive it.** They run without a shell and listen on this computer's loopback only, and stop when the connection closes or {brand} quits. If {brand} crashes, it stops any it left behind the next time it starts.

## TLS

A sign-in token is a password, so cloud sign-in needs TLS:

- **TLS modes Off and Prefer are refused** with cloud sign-in: Prefer could fall back to sending the token in plain text. Choosing a sign-in moves the mode to **Require**, or to **Require and verify the CA and host name** for Azure.
- **Google Cloud SQL IAM is the exception: it needs TLS mode Off**, and choosing it moves the mode there. The Cloud SQL Auth Proxy encrypts the way to the instance itself, so the only plain hop is the one to the proxy on this computer's loopback, and no token or password crosses it.
- **Azure Entra ID needs Require and verify the CA and host name** (`verify-full`): an Entra token works on every Azure server your identity can reach, for about an hour, so {brand} sends it only to the server whose certificate it checked. Azure's certificates come from public authorities, so no CA file is needed.
- **For RDS, use Require and verify the CA and host name** with the RDS certificate bundle as the **CA certificate**. Download it from AWS ([Using SSL/TLS to encrypt a connection to a DB instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html)): {brand} doesn't ship it. Keep **Host** as the RDS endpoint, so the host name check passes through a tunnel.
- **MySQL and MariaDB** need the token in clear text inside TLS (the `mysql_clear_password` plugin). {brand} sends it only on a connection that uses TLS, never otherwise.

Through a tunnel, {brand} connects to the tunnel's local end but checks the certificate against **Host**, the server's real name.

### Backup, restore and other tools

How [backups and restores](./import-export-backup.md) sign in through a cloud connection:

- **PostgreSQL:** its own tools, such as `pg_dump` and `pg_restore`, work through a cloud tunnel, with a fresh token, at every TLS mode, **Require and verify the CA and host name** included: they connect to the tunnel's local end while checking the certificate against the server's name.
- **MySQL and MariaDB:** with cloud sign-in, backup, restore, snapshots and copies are refused in this version, with "Backup, restore, snapshots and copies can’t sign in to MySQL or MariaDB with a cloud token yet". Their tools would get the token on a command line or in a file. Use a user with a password for backups, or run them from your cloud's console.

## The Network page

**Settings → Network** lists each cloud tunnel's hosts under its connection, with the reason **Tunnel**:

- AWS SSM: `ssm.<region>.amazonaws.com` and `ssmmessages.<region>.amazonaws.com` (`amazonaws.com.cn` in China), on port 443. With no region set anywhere, none is listed.
- Kubernetes: the context's API server.
- Entra ID with a client secret: `login.microsoftonline.com`, with the reason **Signing in**.
- Google Cloud SQL IAM: `sqladmin.googleapis.com` and `oauth2.googleapis.com`, on port 443. The instance's own address isn't listed: the proxy looks it up.

**These are the hosts the tools are expected to contact, not what they did.** The AWS CLI, the Session Manager plugin, `kubectl`, the Azure CLI and the Cloud SQL Auth Proxy make their own connections, which don't go through {brand}'s network gate, so {brand} can't see or block them. An endpoint override (`AWS_ENDPOINT_URL`, a profile's `endpoint_url`), a proxy or a VPC endpoint changes where they really go, and the list can't tell. Nor does it list the hosts the tools reach on their own way to a token: AWS SSO and STS, and a kubeconfig's sign-in plugins.

What {brand} does control: the database connection itself goes only to the tunnel's local end, and the Entra client-secret request goes through the gate like any connection {brand} makes.

## Test and open

**Test** adds two steps for a cloud connection:

- **Cloud tunnel**, after the pre-connect command: the route and its local port, such as "AWS SSM through i-0123456789abcdef0 to db.internal:5432, on local port 52814", "kubectl port-forward service/postgres in shop (prod-eks), on local port 52815" or "Cloud SQL Auth Proxy to shop-prod:europe-west4:shop-db, on local port 52816", and the old-plugin warning if it applies.
- **Sign-in token**, between TLS and Authentication: "AWS IAM token for app_user, valid until 14:35 UTC", "Redshift credentials for IAM:ada, valid until 14:35 UTC", or "Entra token, valid until …". The token itself is never shown. Google Cloud SQL IAM has no token step: the proxy signs in.

When a step fails, the steps after it are skipped, and its hint says what to do (the table below). **Test** uses a tunnel and a token of its own, so it never disturbs an open connection.

Opening a connection shows **Starting the tunnel…** and **Signing in…** in the dialog. If the tunnel drops while the connection is open (an idle timeout, a pod replaced), the next query starts a new one behind the same local port.

## When something fails

| What you see                                                                                                | What to do                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The AWS CLI, the Session Manager plugin, `kubectl`, the Azure CLI or the Cloud SQL Auth Proxy was not found | Install it (see [The tools](#the-tools)), or set its path in **Settings → {applet.database} → Cloud tools**. A path you set that isn't there, or isn't an `.exe` on Windows, is named in the hint.   |
| A tool is not approved, or "Run a program? was declined"                                                    | Change or clear its path in Settings, or restart {brand}, to be asked again.                                                                                                                         |
| The SSO session has expired                                                                                 | Run `aws sso login --profile <your profile>` in a terminal (the hint names the profile), then try again.                                                                                             |
| No credentials were found                                                                                   | Choose a profile, run `aws configure`, or enter an access key.                                                                                                                                       |
| The profile wasn't found                                                                                    | Check its name: `aws configure list-profiles` lists them.                                                                                                                                            |
| A region is missing, or the CLI couldn't reach SSM's endpoint                                               | Enter the region, or set one for the profile. If it's right, check the network.                                                                                                                      |
| AWS didn't accept the access key                                                                            | Check the access key id and its secret in the connection's settings.                                                                                                                                 |
| The credentials have expired                                                                                | Sign in again (for example `aws sso login`) or enter new keys.                                                                                                                                       |
| An access key with no saved secret                                                                          | Enter the secret access key in the connection's tunnel or sign-in settings.                                                                                                                          |
| Access denied by AWS                                                                                        | Your AWS identity needs `ssm:StartSession` on the target and the document.                                                                                                                           |
| The instance's SSM agent isn't connected                                                                    | Check that the instance is running and its agent can reach SSM.                                                                                                                                      |
| The target was not found (AWS)                                                                              | Check the instance id and the region.                                                                                                                                                                |
| Forbidden (Kubernetes)                                                                                      | Your Kubernetes user needs `get` and `list` on pods and services in the namespace for the lists, and `create` on `pods/portforward` for the tunnel.                                                  |
| Not found (Kubernetes)                                                                                      | Check the pod or service name and the namespace.                                                                                                                                                     |
| The context was not found                                                                                   | Choose a context from the kubeconfig.                                                                                                                                                                |
| Kubernetes sign-in failed or expired                                                                        | Sign in to the cluster again (for example `aws sso login` or `gcloud auth login`), then try again.                                                                                                   |
| The pod isn't running                                                                                       | Check it with `kubectl get pods`.                                                                                                                                                                    |
| {brand} couldn't reach the cluster's API server                                                             | Check the network, a VPN, and the context's server.                                                                                                                                                  |
| Please run `az login`                                                                                       | Run `az login` in a terminal, then try again.                                                                                                                                                        |
| The client secret is wrong or expired                                                                       | Create a new secret for the app registration and enter it.                                                                                                                                           |
| Entra ID can't find the tenant or the client                                                                | Check the tenant and the client id.                                                                                                                                                                  |
| Authentication failed with an AWS IAM token (PostgreSQL)                                                    | Check that the user has the `rds_iam` role and that your IAM policy allows `rds-db:connect`.                                                                                                         |
| Authentication failed with an AWS IAM token (MySQL, MariaDB)                                                | Check that the user was created `IDENTIFIED WITH AWSAuthenticationPlugin AS 'RDS'`, and that your IAM policy allows `rds-db:connect`.                                                                |
| Authentication failed with an Entra token                                                                   | Check that the server's Entra admin created this user for your identity, and that the user name matches it.                                                                                          |
| Access denied by AWS (Redshift)                                                                             | Your IAM policy needs `redshift:GetClusterCredentialsWithIAM` on the cluster, or `redshift-serverless:GetCredentials` on the workgroup.                                                              |
| No Application Default Credentials, or they have expired (Cloud SQL)                                        | Run `gcloud auth application-default login` in a terminal, or set `GOOGLE_APPLICATION_CREDENTIALS`, then try again.                                                                                  |
| Access denied (Cloud SQL)                                                                                   | Your identity needs the Cloud SQL Client and Cloud SQL Instance User roles, and the Cloud SQL Admin API must be on.                                                                                  |
| The instance was not found (Cloud SQL)                                                                      | Check the instance connection name, `project:region:instance`.                                                                                                                                       |
| The instance has no IP of that type                                                                         | Choose the public IP, the private IP or Private Service Connect, as the instance has.                                                                                                                |
| Authentication failed through the Cloud SQL Auth Proxy                                                      | Check that IAM database authentication is on, that your identity is added as an IAM user, and that **User** is that user's name (see [Google Cloud SQL IAM sign-in](#google-cloud-sql-iam-sign-in)). |
| "The Cloud SQL Auth Proxy encrypts the connection to the instance"                                          | Choose TLS mode **Off** (see [TLS](#tls)).                                                                                                                                                           |
| "Cloud sign-in sends a token as the password, so it needs TLS"                                              | Choose TLS mode **Require** or stronger (see [TLS](#tls)).                                                                                                                                           |
| "Azure Entra ID sign-in needs TLS mode verify-full"                                                         | Choose **Require and verify the CA and host name**.                                                                                                                                                  |
| "A connection can't use SSH and a cloud tunnel together"                                                    | Turn one of them off.                                                                                                                                                                                |
| A short delay on the first query after a while                                                              | The tunnel had dropped (the SSM idle timeout) and is starting again; see [AWS SSM tunnels](#aws-ssm-tunnels).                                                                                        |

When an authentication failure comes from an expired token, {brand} gets a new one and tries once more before it shows the error. Errors and hints never contain a token or a secret: what a tool printed is shown with secrets masked.
