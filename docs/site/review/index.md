# {applet.review}

{applet.review} ({applet.review.descriptor}) is the {brand} applet for testing a pull request and signing it off on GitHub. Pick an open pull request, test the branch wherever it runs, work through the team's checklist step by step, and post your verdict: a review, a check run or commit status, and one summary comment, all under your own name. Every feature is free.

Open it from the applet rail on the left of the window, or with <kbd>⌥⌘4</kbd> / <kbd>Ctrl+Alt+4</kbd>. It needs a GitHub account: sign in once, in **Settings → Accounts**.

<!-- screenshot: review-session: a pull request open in {applet.review}, with the pull-request list on the left, the target bar with its URL, and the checklist with some steps passed -->

## Signing in to GitHub

- [Sign in with a code](./accounts.md#sign-in-with-a-code), approved on GitHub, or [with a personal access token](./accounts.md#sign-in-with-a-token).
- [GitHub Enterprise](./accounts.md#github-enterprise): your own GitHub host, or a `ghe.com` one.
- [Test and sign out](./accounts.md#test-and-sign-out) in **Settings → Accounts**.
- [Where your sign-in is kept](./accounts.md#where-your-sign-in-is-kept): encrypted on your computer.

## Pull requests

- [Choose a repository](./pull-requests.md#choose-a-repository): the Project's, a recent one, or any `owner/name` or GitHub link.
- [The list](./pull-requests.md#the-list): open pull requests, filtered to **All open**, **Requested** or **Mine**, with the ones you've tested marked.
- [Open a pull request](./pull-requests.md#open-a-pull-request) to see what it changes and start testing it.

## Testing

- [Sessions](./testing.md#sessions): a session pins the commit you test, so every result is about that commit.
- [Test at a URL](./testing.md#test-at-a-url): where you test the branch, such as a local site or a preview.
- [Work through the checklist](./testing.md#work-through-the-checklist): **Pass**, **Fail**, **Blocked** or **N/A** for each step, with notes, from the mouse or the keyboard.
- [New commits](./testing.md#new-commits): start over at the new head, or sign off what you tested.

## Checklists

- [The team's checklists](./checklists.md), kept in the project file under `review`, and read from the pull request's base branch.
- [The built-in smoke test](./checklists.md#the-built-in-smoke-test), and [custom steps](./checklists.md#custom-steps) of your own.

## Signing off

- [Finish testing](./signing-off.md#finish-testing): **Approve**, **Request changes** or **Comment only**, with a summary.
- [What is posted](./signing-off.md#what-is-posted): exactly what goes to GitHub, previewed before you post.
- [What stays on your computer](./signing-off.md#what-stays-on-your-computer): everything else.

## Not yet

{applet.review} is new. It doesn't run the branch for you yet: run it yourself, such as with [{applet.sites}](../sites/index.md), and test it at its URL. It works with GitHub only.

## Settings

- **Settings → {applet.review}** sets how often the list of pull requests refreshes. See [Settings](../guide/settings.md#review).
- **Settings → Accounts** holds your GitHub sign-ins. See [Signing in to GitHub](./accounts.md).
