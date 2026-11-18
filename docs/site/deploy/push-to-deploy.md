# Push-to-deploy

A target's **CI** tab sets up push-to-deploy: your GitHub Actions workflow or GitLab CI job deploys each push to the environment's branch, by running `ssh` to the servers with the pushed commit. Each server runs the same deploy a deploy from {applet.deploy} does, under the same lock and in the same release layout. {brand} writes the workflow file only when you press the button that says so, and you commit it.

Pick **GitHub Actions** or **GitLab CI** at the top of the tab. {brand} remembers the choice for each environment.

## How it works

{brand} makes one new SSH key for the CI and puts two things on each of the environment's servers, in the deploy user's own home:

- **A deploy script**, `~/.<command>/ci/deploy-<environment>.sh`: the recipe's deploy, for this environment's path and branch.
- **The key's line** in the deploy user's `~/.ssh/authorized_keys`, ending in the comment `<command>-ci-<environment>`. It's a forced command: whatever the CI sends, sshd runs only the deploy script, with no terminal, no forwarding and no user rc.

On an environment with one server, the script takes one thing: a full commit SHA, 40 hex characters. It fetches the branch, and deploys the commit only when it's already on that branch. Anything else stops it before it runs anything: a short SHA, a branch name, another branch's commit, a command, or a shell.

On an environment with [several servers](./several-servers.md), the CI deploys them as {applet.deploy} does. The script takes exactly a full SHA and a stage: `prepare`, `preswitch`, `switch` or `abort`, and nothing else.

1. Every server prepares the release, all at the same time.
2. Each server runs its before-switch steps in turn. The migrate server goes first, and only it runs the migrations.
3. Every server switches to the new release, all at the same time.

If a server fails before the switch, the CI runs `abort` on every server. That removes the prepared release, never the live one, and frees the lock, so nothing live changed.

The deploy runs detached from the CI's SSH session. A workflow that's cancelled, or a runner that times out, stops following it, and the deploy still finishes and frees the server's lock. The release's history says it was deployed **by ci**.

## Through a jump host

A server behind [jump hosts](./servers.md) takes CI deploys too. The CI connects through the same hops, in order, and pins each hop's host key as well as the server's.

Each jump host's login gets a line for the same key, ending in `<command>-cijump-<environment>`. The line is `restrict,port-forwarding,permitopen="<next host>:<port>",command="/bin/false"`: the key can only open a tunnel to the hosts behind that hop, and never gets a shell there. {brand} writes it with your saved login for the hop, in the same plan as the servers' lines, and **Revoke…** takes it away too.

A jump host saved only by its name in your ssh config can't be used: the CI has no ssh config of yours. Save it with its host, port and login in the server's settings.

## Set it up

1. Open the target and click the **CI** tab. It shows **Push-to-deploy: Not set up**.
2. Click **Set up push-to-deploy…**. The plan shows:
   - **Key fingerprint**: the new key's, such as `SHA256:…`;
   - **CI secret**: the name of the CI secret the key goes in, `<COMMAND>_DEPLOY_KEY` (the command's name in capitals);
   - **Where the key goes**: each server (with **Show the deploy script** and **Show the key line**; on several servers, the migrate one says it runs the migrations) and each jump host login (with **Show the key line**);
   - **Show the workflow**, to read it in full.
3. Click **Install key on _servers_ and copy it** and confirm. It changes the servers now, and asks at the deploy rung, as a deploy there does: production asks you to type to confirm. {brand} writes the script and the key's line on each server, the line on each jump host, and puts the private key on the clipboard. The window never shows the key: it shows the fingerprint.
4. Paste the key into the CI:
   - **GitHub Actions**: an **environment secret** named `<COMMAND>_DEPLOY_KEY`, on a GitHub environment named like the {brand} one (`production`), limited to the branch by a deployment-branch rule. Then only workflow runs on that branch can read it.
   - **GitLab CI**: a **CI/CD variable** named `<COMMAND>_DEPLOY_KEY`, of type **File**, **Protected**, and scoped to the environment named like the {brand} one. Protect the branch too, so only its pipelines can read the variable.
5. Under **Workflow file**, click **Write workflow file**. Nothing is written before you press it. It writes, into the Project folder:
   - **GitHub Actions**: `.github/workflows/<command>-deploy-<environment>.yml`.
   - **GitLab CI**: `.gitlab/ci/<command>-deploy-<environment>.yml`. {brand} never changes your `.gitlab-ci.yml`: the tab shows the `include:` line to add to it, with **Copy**.
6. Commit the file (and, for GitLab, your `.gitlab-ci.yml`) and push to the branch.

The key stays on the clipboard for 60 seconds, then {brand} clears it, if the clipboard still holds it. It's also cleared when {brand} quits before then. {brand} keeps no copy: if the clipboard didn't take the key, the tab says so, and **Rotate key…** makes a new one.

## The workflow file

The workflow runs on a push to the branch, in the CI environment named after the {brand} one. It writes the key to a file only the job can read, pins the host keys of every server and jump host (`StrictHostKeyChecking=yes`), and sends the pushed commit's SHA. Runs don't overlap: a push waits for the deploy before it.

The GitLab job runs in a pinned Alpine image (`alpine:3.22`) with `openssh-client` added. It's in the `deploy` stage, so your pipeline needs that stage, as GitLab's default pipeline has.

The file's first line says {brand} wrote it. {brand} never writes over a file it didn't write: **Someone else's file** asks you to move or remove it first. **Out of date** means the recipe or the server changed since: press **Write workflow file** again, and commit it.

## Keep it current

The tab shows **Set up**, or **Out of date** when the recipe changed since the script went on the servers, or a key's line was changed there. With several servers or a jump host, it lists each server and jump host login with its own state. Each of these plans first, shows what it does, and asks at the deploy rung:

- **Update…** puts the current script on the server, with a new key.
- **Rotate key…** replaces the key's line with a new key's, and copies the new private key: its plan's button is **Replace key on _server_ and copy it**. It asks first, in every environment: the old key stops working at once and can't be brought back, so CI deploys fail until you paste the new one into the CI secret. The deploy script and the workflow stay as they are.
- **Revoke…** takes the key's lines and the deploy scripts off the servers, and the lines off the jump hosts. The CI can't deploy any more: remove the secret or variable from the CI too. The logins' other keys stay.

If the plan changed or expired before you applied it, nothing changes on the server: press **Plan again**.

## What the server needs

- Servers the CI reaches directly or through jump hosts saved with their host, port and login.
- The releases strategy with a repository the server fetches from, not the script strategy or an upload.

## Known limits

- **CI deploys skip {brand}'s gate and its migration preview.** No [deploy gate](../review/deploy-gate.md) and no [migration preview](./deploying.md#migrations) run before a CI deploy: use your CI's own required checks instead, such as `needs:` on your QA workflow, or branch protection.
- **The workflow names the servers.** The file you commit holds the hosts, ports and logins of the servers and jump hosts. On a public repository, anyone can read the CI's log, which shows the deploy's output with the secrets masked.
- **Several servers aren't switched in one instant.** The CI switches every server at the same time, as {applet.deploy} does, but a switch that fails on one server leaves the others on the new release. Roll back from {applet.deploy}.
- **The clipboard may keep the key.** Clipboard history or sync can keep a copy after {brand} clears it: on macOS, Universal Clipboard and clipboard managers; on Windows, clipboard history. Paste the key, then clear what your clipboard tools kept.
- **GitHub Actions and GitLab CI only.** There's no workflow for other CIs yet.
- **A custom `AuthorizedKeysFile`.** The key's line goes in `~/.ssh/authorized_keys`. A server whose sshd reads keys only from somewhere else ignores it, and the tab doesn't say so yet: check `sshd -T | grep authorizedkeysfile` on the server.
