# Pull requests

{applet.review}'s sidebar lists a repository's open pull requests. Choose the repository at the top, then a pull request to test.

<!-- screenshot: review-list: the sidebar with the repository acme/shop, the account chip, Show set to All open, and pull requests marked Draft, Testing and Tested · Approved -->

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

To test it, [start a session](./testing.md#sessions).
