# GitLab

{applet.review} tests and signs off GitLab merge requests as it does GitHub pull requests: the same sessions, checklists, screenshots, review window and finish dialog, with GitLab's words (merge requests, `!12`) and GitLab's own ways of recording a sign-off.

## Sign in

Open **Settings → Accounts** and click **Sign in to GitLab**, or run **Sign in to GitHub or GitLab…** from the command palette. Choose **GitLab.com**, or **GitLab self-managed…** and type your host, such as `gitlab.acme.dev`. {brand} connects to it over HTTPS only.

<DocsScreenshot name="review-gitlab-sign-in" alt="The Sign in to GitLab dialog with GitLab.com chosen, the note on the api scope, Sign in with a code and Use a token instead" caption="Sign in to GitLab" light-only />

### With a code

A code sign-in uses GitLab's device authorization: you approve it on GitLab, in your browser, and {brand} never sees your password.

1. This version of {brand} has no GitLab application of its own yet, so fill in the **Application ID of your organisation's GitLab application**. Anyone can register one on the GitLab host, under **User settings → Applications**: not confidential, with the `api` scope. It isn't a secret.
2. Click **Sign in with a code**, then **Open GitLab**, enter the code and authorize the sign-in.
3. {brand} waits, and says it's signed in once you've approved it.

GitLab asks you to allow the `api` scope: it's the only scope that can approve, comment and set statuses. A code sign-in renews itself while you use {brand}.

### With a token

Click **Use a token instead** and paste a **personal access token** with the `api` scope (`read_api` can't post sign-offs). {brand} checks it with GitLab once, then stores it encrypted.

A project or group access token signs in as a bot, whose approval never counts on GitLab, so {brand} refuses it.

Sign-ins are kept as for GitHub: see [Where your sign-in is kept](./accounts.md#where-your-sign-in-is-kept). **Sign out** asks GitLab to revoke a sign-in made with a code; a token you pasted stays valid on GitLab until you revoke it there (**Open GitLab settings**).

## Merge requests

Choose a GitLab project in the repository picker by its address, such as `gitlab.com/acme/web/storefront`, or paste a link to it or to a merge request. Projects in subgroups work too. The list shows **Open merge requests**, with the same filters as for GitHub.

Everything else works as for a pull request: [start a session](./testing.md#sessions), [run it locally](./testing.md#run-locally), test in the [review window](./review-window.md), and [sign off](./signing-off.md). The checklists come from the project file on the merge request's target branch.

## What a sign-off posts on GitLab

The finish dialog previews each call before you post, as for GitHub. On GitLab:

| Verdict             | Posts                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Approve**         | Your approval of the commit you tested (GitLab refuses it if someone pushed since), a note with your results, a commit status named after the [check](./checklists.md#the-team-s-checklists), such as `QA`, that passed. |
| **Request changes** | Withdraws your approval if you gave one, a note, and a failed commit status.                                                                                                                                             |
| **Comment only**    | A note.                                                                                                                                                                                                                  |

When the project has an external status check named after the check (GitLab Ultimate), the sign-off answers it too, passed or failed.

{brand} reads the project's approval rules before you test. If you already approved the commit in GitLab, Approve records your approval as there rather than approving twice; if GitLab won't let you approve, it says so and posts nothing.

## Whose approval counts

For the [deploy gate](./deploy-gate.md), an approval counts when it comes from a Developer or above, not from a bot, and not from the merge request's author. When a project keeps approvals after new commits, an approval counts only on the exact commit it was given for.

## Limits

GitLab.com limits how often it can be asked. When the limit is used up, {applet.review} says until when, and the lists refresh after that. A self-managed host may not say, in which case {applet.review} doesn't guess.
