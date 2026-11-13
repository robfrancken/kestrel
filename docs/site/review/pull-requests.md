# Pull requests

{applet.review} opens on a page listing a repository's open pull requests. Choose the repository, then a pull request to test.

<DocsScreenshot name="review-list" alt="The Pull requests page for acme/shop, grouped into Waiting for you and Everything else, each row with what to do next" caption="The pull-request list" light-only />

## Choose a repository

Click **Another repository** beside the page's title (it reads **Choose a repository** until you do):

- **This project** is the repository of the [Project](../guide/projects.md) you're in: the one named under `review.repository` in its [project file](../guide/projects.md#the-project-file), such as `"github.com/acme/shop"`, or else its Git remote.
- **Recent** lists the last eight repositories you chose.
- **Choose a repository…** (also in the [command palette](../guide/command-palette.md)) takes any repository: type it as `owner/name`, or paste a link to any of its pages on GitHub, or its clone URL. With a code sign-in, the dialog also lists the repositories **Where the GitHub App is installed**.

A [Project](../guide/projects.md) is a workspace: with one open, the page lists its repository's pull requests. Choosing another repository switches the window to the Project whose repository it is, or to **No Project** when it belongs to none, and a message says so. With **No Project**, the page shows the repository you chose last. Each window remembers its repository, its filter and the pull request you opened.

The page's **···** menu shows who you're signed in as on the repository's host, and offers **Sign in to GitHub** or **Open Settings → Accounts**. It says so when the sign-in has expired.

## The list

The page shows the repository's 100 most recently updated open pull requests. Its title line says how many are open and how many wait for you. **Show**, in the **···** menu, filters them:

- **All open**: every open pull request.
- **Requested**: the ones waiting for your review, including requests to a team you're on.
- **Mine**: the ones you opened.

Over the list, three tiles count what waits: **Waiting for you** (with how many ask you for a review), **Testing now** (sessions you've started and not signed off), and **New commits to test** (ones you tested that moved on since). The page's header names the repository, its host and how many pull requests are open.

The list comes in two cards. **Waiting for you** holds the pull requests you were asked to review and haven't signed off, and the ones with a [session](./testing.md#sessions) open on their latest commit. **Everything else** holds the rest.

Each row shows the pull request's number and title, its author, its branch (**fork:** and the branch for one from a fork), how long ago it was updated, a badge saying why it's where it is, and what to do next:

| Badge                                      | Next          |
| ------------------------------------------ | ------------- |
| **Asks you**, **Yours**, or none           | Start testing |
| **Testing**                                | Continue      |
| **New commits**                            | Test again    |
| **Approved**, **Changes asked**, **Noted** | Open          |
| **Draft**                                  |               |

Point at a badge for the whole reason, such as "new commits since you tested it". Click a row to open its pull request.

Move through the list with <kbd>↑</kbd> and <kbd>↓</kbd>, and press <kbd>↩</kbd> / <kbd>Enter</kbd> to open one. Type while the list has the focus to filter it by number or title; <kbd>Escape</kbd> or **Clear the filter** shows them all again.

The list refreshes every 5 minutes while {applet.review} is on screen, when you come back to the window, and when you click **Refresh pull requests** in the **···** menu. Change how often in [Settings](../guide/settings.md#review).

When there's nothing to list, {applet.review} says why, with what to do:

- **Sign in to GitHub to see the pull requests you can test.**, or **Your GitHub sign-in has expired.**: see [Signing in to GitHub](./accounts.md).
- **The GitHub App isn't installed on** the repository **yet**: with a code sign-in, an owner or admin of the repository installs your organisation's App on it once.
- **GitHub's limit is used up until** a time: GitHub allows each account only so many requests an hour. The list refreshes after that.

## Open a pull request

Click a pull request to open its page; **← Pull requests** goes back to the list. The page's header shows its number and title and, in a sentence, where testing stands. Its **···** menu holds **Copy link** and **Open on GitHub**. **More** shows its author, its branches (such as `ana/refunds → main`), the commit it's at, how many commits and files it changes, and what the author wrote, as plain text.

To test it, [start a session](./testing.md#sessions). You can also open a pull request from [Home, the command palette or a link](./links.md).

## Before you test

When you open a pull request, {applet.review} reads the repository's settings and the base branch's rules on GitHub, and says what would make your sign-off count for less, before you spend time testing. Before you start a session, a card says **Your sign-off will count** (green) or that it won't yet (amber), with the base branch and **Branch rules**; under it, **Before you start** lists what holds, with a tick, and each warning, the one that needs you most first, with its fix. Once you're testing, the one that needs you most shows at the top of the page and the rest are in the line at its foot:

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
