# {applet.review}

{applet.review} ({applet.review.descriptor}) is the {brand} applet for testing a pull request and signing it off on GitHub or GitLab. Pick an open pull request, test the branch wherever it runs, work through the team's checklist step by step, and post your verdict: a review, a check run or commit status, and one summary comment, all under your own name. Every feature is free.

Open it from the applet rail on the left of the window, or with <kbd>⌥⌘4</kbd> / <kbd>Ctrl+Alt+4</kbd>. It needs a GitHub or GitLab account: sign in once, in **Settings → Accounts**.

<DocsScreenshot name="review-session" alt="acme/shop #128 Add bulk refunds open in {applet.review}: the pull-request list on the left, the target bar with https://staging.acme.com/, and the Smoke test checklist with its first two steps passed" caption="A pull request in {applet.review}" />

## Signing in to GitHub

- [Sign in with a code](./accounts.md#sign-in-with-a-code), approved on GitHub, or [with a personal access token](./accounts.md#sign-in-with-a-token).
- [GitHub Enterprise](./accounts.md#github-enterprise): your own GitHub host, or a `ghe.com` one.
- [Test and sign out](./accounts.md#test-and-sign-out) in **Settings → Accounts**.
- [Where your sign-in is kept](./accounts.md#where-your-sign-in-is-kept): encrypted on your computer.
- [GitLab](./gitlab.md): sign in with a code or a token, test merge requests, and what a sign-off posts there.

## Pull requests

- [Choose a repository](./pull-requests.md#choose-a-repository): the Project's, a recent one, or any `owner/name` or GitHub link.
- [The list](./pull-requests.md#the-list): open pull requests, filtered to **All open**, **Requested** or **Mine**, with the ones you've tested marked.
- [Open a pull request](./pull-requests.md#open-a-pull-request) to see what it changes and start testing it.
- [Before you test](./pull-requests.md#before-you-test): warnings when your sign-off would count for less, and the [recommended branch rules](./pull-requests.md#recommended-branch-rules) for an admin.

## Testing

- [Sessions](./testing.md#sessions): a session pins the commit you test, so every result is about that commit.
- [Run locally](./testing.md#run-locally) as a branch site in [{applet.sites}](../sites/index.md), or [test at a URL](./testing.md#test-at-a-url), such as a preview.
- [Work through the checklist](./testing.md#work-through-the-checklist): **Pass**, **Fail**, **Blocked** or **N/A** for each step, with notes, from the mouse or the keyboard.
- [New commits](./testing.md#new-commits): **Move to** _head_**, keep results** keeps what still holds and marks the steps to test again.
- [A new base](./testing.md#a-new-base): test it again, and withdraw an approval made for the old base.
- [Screenshots](./evidence.md): paste or drop them on a step, view them, and export them with a report. They stay on your computer.
- [Findings](./findings.md): a bug report filed from a step, with its own copy of what you saw, posted as a comment or an issue.
- [The review window](./review-window.md): the site inside {brand}, reaching only what you allow, with a capture of its console and network for each step.
- [Exploratory sessions](./exploratory.md): a charter, a timer and notes, wrapped up in one comment.
- [Modes and roles](./modes.md): QA, Design or Product, each with its own steps; a design mock-up over the running site.

## Checklists

- [The team's checklists](./checklists.md), kept in the project file under `review`, and read from the pull request's base branch.
- [Steps from the pull request](./checklists.md#from-the-pull-request): its description's checkboxes.
- [The built-in smoke test](./checklists.md#the-built-in-smoke-test), and [custom steps](./checklists.md#custom-steps) of your own.

## Signing off

- [Finish testing](./signing-off.md#finish-testing): **Approve**, **Request changes** or **Comment only**, with a summary.
- [What is posted](./signing-off.md#what-is-posted): exactly what goes to GitHub, previewed before you post.
- [What stays on your computer](./signing-off.md#what-stays-on-your-computer): everything else.

## Across {brand}

- [Home](./links.md#home) lists the pull requests waiting for you, and [notifications](./links.md#notifications) say when one you tested moves on.
- [The command palette](./links.md#the-command-palette): `test 128` or `test feature/refunds`.
- [Links](./links.md#links): **Copy link** sends a pull request to whoever tests it.
- [The deploy gate](./deploy-gate.md): {applet.deploy} checks that the commit it deploys was signed off, and [every pull request since the last deploy](./deploy-gate.md#every-pull-request-since-the-last-deploy).

## Settings

- **Settings → {applet.review}** sets how often pull requests refresh, how long screenshots of closed pull requests are kept, and the mode new sessions start in; **Review window hosts** lists the hosts always allowed. See [Settings](../guide/settings.md#review).
- **Settings → Accounts** holds your GitHub and GitLab sign-ins. See [Signing in to GitHub](./accounts.md) and [GitLab](./gitlab.md#sign-in).
