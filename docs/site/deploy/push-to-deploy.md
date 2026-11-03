# Push-to-deploy

A target's **CI** tab sets up push-to-deploy: your GitHub Actions workflow deploys each push to the environment's branch, by running `ssh` to the server with the pushed commit. The server runs the same deploy a deploy from {applet.deploy} does, under the same lock and in the same release layout. {brand} writes the workflow file only when you press the button that says so, and you commit it.

## How it works

{brand} makes a new SSH key for the CI and puts two things on the server, in the deploy user's own home:

- **A deploy script**, `~/.<command>/ci/deploy-<environment>.sh`: the recipe's deploy, for this environment's path and branch.
- **The key's line** in the deploy user's `~/.ssh/authorized_keys`, ending in the comment `<command>-ci-<environment>`. It's a forced command: whatever the CI sends, sshd runs only the deploy script, with no terminal, no forwarding and no user rc.

The script takes one thing: a full commit SHA, 40 hex characters. It fetches the branch, and deploys the commit only when it's already on that branch. Anything else stops it before it runs anything: a short SHA, a branch name, another branch's commit, a command, or a shell.

The deploy runs detached from the CI's SSH session. A workflow that's cancelled, or a runner that times out, stops following it, and the deploy still finishes and frees the server's lock. The release's history says it was deployed **by ci**.

## Set it up

1. Open the target and click the **CI** tab. It shows **Push-to-deploy: Not set up**.
2. Click **Set up push-to-deploy…**. The plan shows:
   - **Key fingerprint**: the new key's, such as `SHA256:…`;
   - **CI secret**: the name of the GitHub secret the key goes in, `<COMMAND>_DEPLOY_KEY` (the command's name in capitals);
   - **Key line in**: **The deploy user's ~/.ssh/authorized_keys**;
   - **Show the deploy script**, **Show the key line** and **Show the workflow**, to read each in full.
3. Click **Install key on _server_ and copy it** and confirm. It changes the server now, and asks at the deploy rung, as a deploy there does: production asks you to type to confirm. {brand} writes the script and the key's line on the server, and puts the private key on the clipboard. The window never shows the key: it shows the fingerprint.
4. Paste the key into a GitHub **environment secret** named `<COMMAND>_DEPLOY_KEY`, on a GitHub environment named like the {brand} one (`production`), limited to the branch by a deployment-branch rule. Then only workflow runs on that branch can read it.
5. Under **Workflow file**, click **Write workflow file**. It writes `.github/workflows/<command>-deploy-<environment>.yml` into the Project folder. Nothing is written before you press it.
6. Commit the file and push to the branch.

The key stays on the clipboard for 60 seconds, then {brand} clears it, if the clipboard still holds it. It's also cleared when {brand} quits before then. {brand} keeps no copy: if the clipboard didn't take the key, the tab says so, and **Rotate key…** makes a new one.

## The workflow file

The workflow runs on a push to the branch, in the GitHub environment named after the {brand} one. It writes the secret's key to the runner's temporary folder, pins the server's host keys (`StrictHostKeyChecking=yes`), and sends the pushed commit's SHA. Runs don't overlap: a push waits for the deploy before it.

The file's first line says {brand} wrote it. {brand} never writes over a file it didn't write: **Someone else's file** asks you to move or remove it first. **Out of date** means the recipe or the server changed since: press **Write workflow file** again, and commit it.

## Keep it current

The tab shows **Set up**, or **Out of date** when the recipe changed since the script went on the server, or the key's line was changed there. Each of these plans first, shows what it does, and asks at the deploy rung:

- **Update…** puts the current script on the server, with a new key.
- **Rotate key…** replaces the key's line with a new key's, and copies the new private key: its plan's button is **Replace key on _server_ and copy it**. It asks first, in every environment: the old key stops working at once and can't be brought back, so CI deploys fail until you paste the new one into the CI secret. The deploy script and the workflow stay as they are.
- **Revoke…** takes the key's line and the deploy script off the server. The CI can't deploy any more: remove the secret from GitHub too. The deploy user's other keys stay.

If the plan changed or expired before you applied it, nothing changes on the server: press **Plan again**.

## What the server needs

- A Server the CI reaches directly. One behind a jump host is refused: the CI's `ssh` can't take it.
- The releases strategy with a repository the server fetches from, not the script strategy or an upload.
- One Server in the environment. See [Known limits](#known-limits).

## Known limits

- **One Server per environment.** An environment that deploys to [several Servers](./several-servers.md) is refused for now: deploy it from {applet.deploy}.
- **CI deploys skip {brand}'s gate and its migration preview.** No [deploy gate](../review/deploy-gate.md) and no [migration preview](./deploying.md#migrations) run before a CI deploy: use your CI's own required checks instead, such as `needs:` on your QA workflow, or branch protection.
- **The workflow names the server.** The file you commit holds the server's host, port and login. On a public repository, anyone can read the Actions log, which shows the deploy's output with the secrets masked.
- **The clipboard may keep the key.** Clipboard history or sync can keep a copy after {brand} clears it: on macOS, Universal Clipboard and clipboard managers; on Windows, clipboard history. Paste the key, then clear what your clipboard tools kept.
- **GitHub Actions only.** There's no workflow for GitLab CI or others yet.
- **A custom `AuthorizedKeysFile`.** The key's line goes in `~/.ssh/authorized_keys`. A server whose sshd reads keys only from somewhere else ignores it, and the tab doesn't say so yet: check `sshd -T | grep authorizedkeysfile` on the server.
