# .env and the deploy key

A target's **Environment** tab holds what the app needs on its server besides the code: its `.env` file and the server's deploy key for your repository. With [several Servers](./several-servers.md), pick one in **Server**: each has its own.

<DocsScreenshot name="deploy-environment" alt="The Environment tab of shop · Staging: the .env keys on shop-staging with Set value and Remove, Add key and Write to .env on shop-staging, and the new Deploy key with its public key, Fingerprint, Copy public key and its git host, github.com" caption="The Environment tab" light-only />

## The .env file

The app's `.env` is `shared/.env` in the deploy path, or the clone's own `.env` for a [script](./recipe.md#script). It stays on the server. {brand} shows its keys by name, each with **Empty** when it has no value, and never their values: **Values go straight to the server and never come back here.**

- **Set value** beside a key opens a field for its new value. What you type is hidden, as a password is.
- **Remove** marks a key **Removed on save**. Click it again to keep it.
- **Add a key** adds one: a **Key name** (**Use letters, digits and \_, not starting with a digit.**) and its **New value**. A key that's there already says **That key exists: use its Set value.**

**Write to .env on _server_** writes them, and says what it does by name, such as **Set APP_KEY, MAIL_PASSWORD; remove OLD_KEY**. Saving is a **Write** on [the safety ladder](../guide/safety.md), so on staging and production it asks first, naming the keys and the file, never a value. Saving changes the live app's settings at once. When you removed keys, it asks first in any environment, naming them: their values can't be recovered, the other keys stay, and the button says **Remove 2 keys and save**. With no `.env` yet, the tab says **No .env yet at** its path, and **Write to .env on _server_** creates it.

The values go to the server over the SSH connection's input, never on a command line, so no process list on the server shows them, and nothing logs them. The server rewrites the file in place: each key you set takes the place of its line, keys you remove go, new ones go at the end, and comments and every other line stay as they were. The file keeps its permissions and its group, so your app can still read it. Each value is written in double quotes, so Laravel reads back exactly what you typed, `$`, `#`, quotes and spaces included. A value must be one line.

## Keys changed since the last good deploy

When a deploy fails, the run's **Investigate** rows help find out why: **Open** for the environment's database, **New scratchpad**, and **Compare** for the `.env` keys.

**Changed .env keys** compares the `.env` with how it was when the release before the deploy went live, such as **Since 20261021-140311-a1b2c3d:**, then **Added:**, **Removed:** and **Changed:**, by name only, or **No .env keys changed since** that release.

Each release that goes live records its keys on the server, in `.<command>/env/`: each key's name, with a hash of its value mixed with a random value the server keeps. The comparison runs on the server, so {brand} only ever learns the names. A release from before {brand} did this has nothing to compare with: **No snapshot to compare with: the release before this deploy didn't record its .env keys.**

## The deploy key

The server fetches your code itself, so it needs read access to your repository. A deploy key is an SSH key the server keeps for that one job.

**Create deploy key** makes one on the server, with `ssh-keygen`, in the deploy path's `.<command>/` folder. Only its public half leaves the server: the tab shows it with its **Fingerprint** and **Copy public key**. **Add it to the repository host as a read-only deploy key. The private key never leaves the server.** On GitHub, that's the repository's **Settings → Deploy keys**. Creating it is a **Write**, and a server keeps one key for each deploy path: **This server already has a deploy key.**

Once the key is there, every fetch, and the [Repository check](./targets.md#checks), use it and only it. For a script, {brand} sets the clone's own Git to use it too.

### Trust the git host

The first time the server connects to your Git host, it has to trust the host's key. The tab shows **Git host:** the host, with the fingerprints the server sees for it: **Compare these fingerprints with the ones your git host publishes before you trust it.** GitHub, GitLab and Bitbucket publish theirs in their documentation.

**Trust its ed25519 key** (it offers the strongest key type the host has) asks the server to look again, and adds to the Server user's known hosts only the key with the fingerprint you saw. If the host offers a different one by then, it refuses: **The git host's key changed since you looked. Compare it again.** It also refuses when the server already trusts another key of that type for the host: remove the old one there first, if the host really changed its key. Once it's done, the tab says **Trusted on this server**.

A repository fetched over `https://`, or from a path on the server, needs no key: **The repository needs no SSH host key.**
