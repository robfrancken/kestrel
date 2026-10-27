# accounts

Review design §3.2, §4.1 and RV2 (`docs/superpowers/specs/2026-10-20-review-applet-design.md`), WP 14.5: sign-ins to GitHub, a suite-level record any applet may use. A suite-wide feature: it belongs to no applet. The core owns the accounts (`accounts.*`, WP 14.2): this window sees each account's identity and state, never a token or the device code.

- **The sign-in dialog** (`components/SignInDialog.vue`, a shell overlay, so it opens in any applet and over Settings): github.com or **GitHub Enterprise…** (a host name, `https://` and a trailing slash stripped, never an IP literal), and **Keep me signed in only until I quit**, ticked to begin with when `app.info().secretStorage` is weak or missing. Then either
  - **the device flow:** `accounts.signIn.start`, the user code in Geist Mono 20 px with **Copy** and **Open GitHub** (the verification page in the user's browser), a waiting line that follows `accounts.signIn.changed` (`slowDown` says so), and the outcome: signed in, declined, the code ran out, or the error of a failed flow, with **Try again**. Closing the dialog while it waits calls `accounts.signIn.cancel`. An Enterprise host asks for the client ID of the organisation's own GitHub App; on github.com the field appears only when the core answers INVALID_INPUT `clientIdRequired` (no App registered in `brand.json` yet);
  - **a personal access token** (**Use a token instead**): a masked field, the scopes it needs, and the note that a token posts a commit status rather than a check run. `accounts.addToken` checks it with GitHub; a refusal stays on the form.

  A host that already has an account of the kind is replaced only after the user confirms (one account per host). A host another kind signs in to, and a GitLab bot's token, are refused by the core (`hostKindTaken`, `botToken`), and the dialog says why in its own words (`.refused`).

- **GitLab** (review Phase 3 plan §3.3, PR 12): the host picker also offers **GitLab.com** and **GitLab self-managed…**. The dialog then says GitLab's words (`accounts.signInGitLab.*`, through `signInText`): the device grant's code with **Open GitLab**, a note that the sign-in asks for the `api` scope (`.scopeNote`), and a token needing that scope. `accounts.signIn { host?, kind? }` opens it on a kind; without one, the kind is the host's account's, else GitLab for gitlab.com and `gitlab.*` hosts. A pasted GitLab token shows its own expiry (`tokenExpiresAt`) and reads as expired once past it. Signing out shows its progress (GitLab revokes a sign-in made with a code, which can take a while) and then links to GitLab's applications or token page. Test leaves out the requests left when the host sends no rate-limit headers.

- **Settings → Accounts** (`components/AccountsSection.vue`, section `accounts`, order 57): each account with its login and name, host, how it signed in and its expiry; **Test** (`accounts.test`: the login and the requests left until the reset); **Sign out** after a confirmation (`accounts.remove`), then a link to GitHub's settings, because revoking the authorization there needs the App's client secret; **Sign in again** for an expired one; **Sign in to GitHub**.
- **Commands:** `accounts.signIn { host?, kind? }` opens the dialog (on that host and kind); `accounts.manage` opens Settings → Accounts.
- **Live:** `accounts.changed` from any window reloads the list once something has shown it (`stores/accounts.ts`).

The "Signed in as @ana · github.com" line is the review applet's (WP 14.6): the shell's status bar shows only in the database applet with a connection open, and the review design's layout puts the line at the foot of its sidebar. It reads `accounts.list` and opens these commands.

## Files

| File                                | What it holds                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| `composables/sign-in.ts`            | the dialog's steps, the host check and the memory-only default (no components) |
| `composables/labels.ts`             | expiry wording, the revoke link, dates and times                               |
| `composables/test.ts`               | Test's outcome                                                                 |
| `stores/accounts.ts`                | the accounts and whether the dialog is open                                    |
| `components/SignInDialog.vue`       | the dialog: host, memory-only, the device flow's start or the token            |
| `components/DeviceCode.vue`         | the code with Copy and Open GitHub, and the waiting line                       |
| `components/SignInOutcome.vue`      | how the sign-in ended, with Try again                                          |
| `components/AccountsSection.vue`    | Settings → Accounts                                                            |
| `components/AccountTestOutcome.vue` | what Test found                                                                |
| `components/AccountsOverlay.vue`    | renders the dialog while it's open                                             |

Test ids: `accounts.signIn.dialog`, `.form`, `.hostKind.<github|enterprise|gitlab|gitlabSelf>`, `.scopeNote`, `.refused`, `.host`, `.hostError`, `.clientId`, `.clientIdError`, `.memoryOnly`, `.memoryOnlyHint`, `.start`, `.busy`, `.token` (Use a token instead), `.useCode`, `.tokenInput`, `.tokenScopes`, `.tokenSubmit`, `.flow`, `.code`, `.copy`, `.open`, `.waiting`, `.cancel`, `.outcome`, `.done`, `.denied`, `.expired`, `.retry`, `.close`; `accounts.section`, `accounts.list.signIn`, `accounts.list.empty`, `accounts.list.item.<id>`, `accounts.list.login.<id>`, `accounts.list.host.<id>`, `accounts.list.expiry.<id>`, `accounts.list.test.<id>`, `accounts.list.testOk.<id>`, `accounts.list.signOut.<id>`, `accounts.list.signingOut.<id>`, `accounts.list.signInAgain.<id>`, `accounts.list.signedOut`, `accounts.list.revoke`.
