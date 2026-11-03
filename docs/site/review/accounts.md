# Signing in to GitHub

{applet.review} reads pull requests and posts your sign-offs with your own GitHub account, so GitHub shows them as yours. Sign in once, in **Settings → Accounts**, and {brand} keeps the sign-in on your computer.

## Settings → Accounts

Open **Settings** (<kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>) and choose **Accounts**, or run **Manage accounts** from the [command palette](../guide/command-palette.md). Click **Sign in to GitHub**, or run **Sign in to GitHub…**, to open the sign-in dialog.

<DocsScreenshot name="review-sign-in" alt="The Sign in to GitHub dialog with GitHub.com chosen, Sign in with a code and Use a token instead" caption="Sign in to GitHub" light-only />

First, choose **Where your repositories are**: **GitHub.com**, or **GitHub Enterprise…** for your own host (see [GitHub Enterprise](#github-enterprise)). Then sign in with a code or with a token.

You have one sign-in for each host. Signing in again to a host you're signed in to asks first, and replaces that sign-in.

## Sign in with a code

A code sign-in goes through a GitHub App: you approve it on GitHub, in your browser, and {brand} never sees your password.

1. Click **Sign in with a code**. {brand} asks GitHub for a code and shows it under **Your code**.
2. Click **Open GitHub** (or **Copy** the code first), enter the code on GitHub's page, and approve the sign-in.
3. {brand} waits, checking with GitHub every few seconds, and says **Signed in to github.com as @ana.** once you've approved it.

This version of {brand} has no GitHub App of its own yet. So on GitHub.com, as on [GitHub Enterprise](#github-enterprise), it asks for the **Client ID of your organisation's GitHub App**: your GitHub administrator finds it on the App's settings page, and it isn't a secret. Fill it in and click **Sign in with a code** again. Without one, [sign in with a token](#sign-in-with-a-token).

<DocsScreenshot name="review-device-code" alt="The sign-in dialog showing the code WDJB-MJHT with Copy and Open GitHub, Waiting for you to approve the sign-in on GitHub…, and the time the code works until, 09:57" caption="Sign in to GitHub, waiting for the code" light-only />

The code works for about 15 minutes, until the time the dialog shows. **Cancel**, or closing the dialog, stops waiting. If you decline on GitHub, or the code runs out, the dialog says so, with **Try again**.

A code sign-in renews itself while you use {brand}. The account says **Stays signed in while {brand} uses it**, or **Signed in until** a date.

## Sign in with a token

Click **Use a token instead**, paste a **Personal access token** from GitHub's settings, and click **Sign in with the token**. {brand} checks it with GitHub once, then stores it encrypted; it's never shown again.

The token needs:

- **A classic token:** the `repo` scope, or `public_repo` for public repositories only.
- **A fine-grained token:** **Pull requests** read and write, **Commit statuses** read and write, **Contents** read and **Metadata** read. Your organisation may need to approve it.

{brand} checks only that the token signs in. A token without these permissions fails later, when it lists pull requests or posts a sign-off.

GitHub lets only Apps create check runs, so a sign-off made with a token posts a **commit status** instead of a check run. See [What is posted](./signing-off.md#what-is-posted).

## GitHub Enterprise

Choose **GitHub Enterprise…** and type your **Host name**, such as `github.acme.internal` or `acme.ghe.com`. {brand} connects to it over HTTPS only, and works out where its API is: `api.acme.ghe.com` for a `ghe.com` host, `/api/v3` on the host itself for GitHub Enterprise Server.

A code sign-in on GitHub Enterprise always needs the **Client ID of your organisation's GitHub App**, which the dialog asks for before **Sign in with a code**. A token works as it does on GitHub.com.

You can be signed in to GitHub.com and to an Enterprise host at the same time. {applet.review} uses the account of the host the repository is on.

## Test and sign out

Each account in **Settings → Accounts** shows its login and name, its host, how it signed in (**Signed in with a code** or **Personal access token**) and how long it lasts.

- **Test** checks the sign-in with GitHub, and says **Signed in as @ana.** with how many requests GitHub still allows, or **The sign-in didn't work** and why.
- **Sign out** asks first, then forgets the sign-in and stops contacting the host for it. GitHub keeps the authorization until you revoke it there: **Open GitHub settings** takes you to the page.
- An account GitHub no longer accepts is marked **Expired**: click **Sign in again**. {applet.review} asks too, with **Sign in again**, when you open a repository on its host.

## Where your sign-in is kept

Tokens are encrypted with your system's keychain, like a connection's password, and stored on your computer. They're never shown again, and they're only ever sent to the host they belong to.

If your computer can't keep secrets safely, such as on Linux without a keyring, the dialog ticks **Keep me signed in only until I quit**: {brand} then holds the sign-in in memory, and forgets it when you quit. You can tick it yourself on any computer. See [secret storage on Linux](../troubleshooting.md#secret-storage-on-linux).

{brand} contacts GitHub only once you've signed in, and only the host you signed in to. [What stays on your computer](./signing-off.md#what-stays-on-your-computer) lists what it sends.
