# Pull requests

{applet.review}'s sidebar lists a repository's open pull requests. Choose the repository at the top, then a pull request to test.

<DocsScreenshot name="review-list" alt="The sidebar with the repository acme/shop, the account chip and Show set to All open, listing #128 Tested · Approved, #131 Tested an earlier commit, #132 Draft and #134 Testing" caption="The pull-request list" light-only />

## Choose a repository

Click the repository picker at the top of the sidebar (it reads **Choose repository** until you do):

- **This project** is the repository of the [Project](../guide/projects.md) you're in: the one named under `review.repository` in its [project file](../guide/projects.md#the-project-file), such as `"github.com/acme/shop"`, or else its Git remote.
- **Recent** lists the last eight repositories you chose.
- **Choose repository…** (also in the [command palette](../guide/command-palette.md)) takes any repository: type it as `owner/name`, or paste a link to any of its pages on GitHub, or its clone URL. With a code sign-in, the dialog also lists the repositories **Where the GitHub App is installed**.

Each window remembers its repository, its filter and the pull request you opened.

Beside the picker, the account chip shows who you're signed in as on the repository's host. Its menu offers **Sign in to GitHub** or **Settings → Accounts**. It turns to a warning when the sign-in has expired.

## The list

The sidebar shows the repository's 100 most recently updated open pull requests. **Show** filters them:

- **All open**: every open pull request.
- **Requested**: the ones waiting for your review, including requests to a team you're on.
- **Mine**: the ones you opened.

Each row shows the pull request's number and title, its author and how long ago it was updated, **fork** for one from a fork, and what you've done with it:

| Mark                                                                          | Means                                                                  |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Draft**                                                                     | It's a draft on GitHub.                                                |
| **Testing**                                                                   | You have a [session](./testing.md#sessions) open on its latest commit. |
| **Tested · Approved**, **Tested · Changes requested**, **Tested · Commented** | You signed off its latest commit.                                      |
| **Tested an earlier commit**                                                  | Your last session was on a commit the pull request has moved on from.  |

Move through the list with <kbd>↑</kbd> and <kbd>↓</kbd>, and press <kbd>↩</kbd> / <kbd>Enter</kbd> to open one. Type while the list has the focus to filter it by number or title; <kbd>Escape</kbd> or **Clear the filter** shows them all again.

The list refreshes every 5 minutes while {applet.review} is on screen, when you come back to the window, and when you click **Refresh pull requests**. Change how often in [Settings](../guide/settings.md#review).

When there's nothing to list, {applet.review} says why, with what to do:

- **Sign in to GitHub to see the pull requests you can test.**, or **Your GitHub sign-in has expired.**: see [Signing in to GitHub](./accounts.md).
- **The GitHub App isn't installed on** the repository **yet**: with a code sign-in, an owner or admin of the repository installs your organisation's App on it once.
- **GitHub's limit is used up until** a time: GitHub allows each account only so many requests an hour. The list refreshes after that.

## Open a pull request

Click a pull request to open it on the right. Its header shows its number and title, **Open on GitHub**, its author, its branches (such as `ana/refunds → main`), the commit it's at, and how many commits and files it changes. **Description** shows what the author wrote, as plain text.

To test it, [start a session](./testing.md#sessions). You can also open a pull request from [Home, the command palette or a link](./links.md).

## Before you test

When you open a pull request, {applet.review} reads the repository's settings and the base branch's rules on GitHub, and warns about anything that would make your sign-off count for less, before you spend time testing:

| Warning                                                                                   | What to do                                                                                                             |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Your approval won't count: you don't have write access to** the repository.             | Ask for write access, or post your results as **Comment only**.                                                        |
| **You opened this pull request: you can post results but not approve.**                   | Ask someone else to approve it.                                                                                        |
| **The GitHub App isn't installed on** the repository.                                     | An owner or admin installs your organisation's App on it.                                                              |
| The repository **doesn't require the QA check on main: your sign-off is a record only.**  | Require the check in the branch's rules, so a pull request can't merge without a sign-off (below).                     |
| **main doesn't require an approving review.**                                             | Require one in the branch's rules.                                                                                     |
| **main requires QA from a GitHub App: a token posts a commit status, which won't count.** | [Sign in with a code](./accounts.md#sign-in-with-a-code) instead of a token.                                           |
| **main requires QA, but this checklist posts Design.**                                    | Choose the checklist that posts the required check, or change the [check name](./checklists.md#the-team-s-checklists). |

{applet.review} reads both kinds of rules GitHub has, branch protection and rulesets. A rule it can't read leaves out its warning, rather than guessing.

### Recommended branch rules

If you're an admin of the repository, the warnings offer **Recommended branch rules…**: the rules that make a sign-off from {applet.review} count, as a ruleset for the base branch. It requires one approving review, dismisses approvals when new commits are pushed, and requires the checklist's check.

1. Click **Copy**, and save the text as a `.json` file.
2. Click **Open rules on GitHub**, then **New ruleset → Import a ruleset**, and choose the file.

{brand} never changes a repository's rules itself.
