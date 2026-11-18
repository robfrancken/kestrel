# Signing off

When you've tested a pull request, sign it off: {applet.review} posts your verdict to GitHub, under your own name, with the checklist's results. You see exactly what will be posted before anything is.

## Finish testing

Click **Finish testing** at the top of the page, or press <kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd> (**Finish testing…** in the command palette). The **Finish testing #128** dialog shows how the steps went: a ring, a bar and a badge for each result, such as **2 passed**, **1 failed** and **4 not tested**. Nothing is posted until you press **Post to GitHub**.

<DocsScreenshot name="review-finish" alt="The Finish testing #128 dialog, with the verdict It works, a note for ana-dev, and who will see it" caption="Finish testing" light-only />

1. Choose **Your verdict**:
   - **It works** (Approve) needs a result for every step (**N/A** counts) and no failed step. It approves, and posts a passing check that can let the pull request merge.
   - **Needs changes** (Request changes) says the pull request needs work, and posts a failing check that can block merging.
   - **Just a note** (Comment only) posts your results without approving or asking for changes: no approval and no check.

   You can't approve or request changes on your own pull request: only **Comment only** is offered. A verdict you can't choose says why, such as **A step failed.**

2. Write **A note for** the author, if you like: anything they should know. It's posted as you write it, `@` mentions included.
3. Open **See exactly what's posted** to read it: one tab for each thing that goes to GitHub, showing the exact text (see [What is posted](#what-is-posted)).
4. Click **Post to GitHub**. The line beside it says it's posted as you, that everyone who can see the repository sees it, and that it replaces your earlier summary comment if you posted one.

The dialog warns about anything worth knowing first: steps with no result or blocked, new commits since you started, results [carried from an earlier commit](./testing.md#new-commits), a pull request that [now targets another base](./testing.md#a-new-base) (**Approve** waits for **Update for** _base_**, keep results** then), or that GitHub won't count your review because you can't push to the repository.

The preview holds for 15 minutes. If what will be posted has changed since you read it, or someone has pushed, **Post** stops and the dialog says **Check it again before posting.** with the new preview. When the pull request has moved on since you started, the button reads **Post for 3f2a1c0 anyway**: your sign-off is about the commit you tested, and GitHub shows it as outdated.

## What is posted

A sign-off posts up to three things to the pull request, in this order:

| What                                 | Posted                                                                                                                                                                                                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A review**                         | On the commit you tested, as an approval, a request for changes or a comment. It starts with the verdict and the tally, such as `Approved · Tested 3f2a1c0 · 6 of 7 passed · 1 N/A`, then your summary and the steps that failed or were blocked, with their notes.             |
| **A check run**, with a code sign-in | Named after the checklist's check, `QA` unless the [checklist](./checklists.md#the-team-s-checklists) names another. It passes on **Approve**, fails on **Request changes**, and is neutral on **Comment only**. Its summary is a table of every step, its result and its note. |
| **A commit status**, with a token    | Instead of a check run, because GitHub lets only Apps create check runs: the same name, **success** or **failure**, and the tally. **Comment only** posts no status.                                                                                                            |
| **A summary comment**                | The same table of results, and your earlier sign-offs on the pull request. You have one such comment on each pull request: signing off again updates it, instead of adding another.                                                                                             |

Each one also says which checklist was used, and where it came from, and ends with a line such as `Tested by @ana on macOS 26 · Safari, at http://127.0.0.1:8200`.

They also say:

- **the base** you tested against, such as `Base: main`. The check run ends with a hidden note of it, and a commit status's description ends with `· base main` when it fits, so the [deploy gate](./deploy-gate.md) can tell a sign-off for another base;
- after an [Update](./testing.md#new-commits), how much was tested again, such as `Updated from 3f2a1c0: 2 of 7 steps tested again`, and each carried result, such as `Passed (carried from 3f2a1c0)`;
- which steps came from the pull request's description, labelled `From the pull request` (see [From the pull request](./checklists.md#from-the-pull-request));
- how many [screenshots](./evidence.md) each step has, such as `2 screenshots kept by @ana`. The screenshots themselves stay on your computer.

Text from the checklist never notifies anyone: an `@` in a step's title is posted so that GitHub doesn't treat it as a mention. Your own summary's mentions work as usual.

After posting, the dialog says **Posted: Approve.**, with links to the **Review**, **Check run** (or **Status**) and **Comment** on GitHub. The session shows the verdict, and **Signed off on 3f2a1c0**.

After an **Approve**, with a Project open and [{applet.deploy}](../deploy/index.md) there, the dialog also offers **Deploy 3f2a1c0…**. It opens {applet.deploy}'s **Deploy to** sheet with the commit you tested filled in. Nothing goes live until you approve the deploy's plan there, as for [any deploy](../deploy/deploying.md). See [The deploy gate](./deploy-gate.md).

### When posting fails

If GitHub refuses part of the sign-off, the dialog says **Only part of the sign-off was posted.** and what stopped it, such as an expired sign-in or a missing permission. Fix that, then click **Retry the rest**: it posts only what's missing, even after you've quit and come back.

### Signing off again

You can change your results and sign off the same session again. Each sign-off posts a new review and a new check run or status, and updates your summary comment. To test new commits, [update the session](./testing.md#new-commits) or start over at the new head; a check run isn't re-run from GitHub.

## What stays on your computer

{applet.review} contacts only GitHub, or [GitLab](./gitlab.md), at the host you [signed in to](./accounts.md), over HTTPS, and only after you've signed in. It reads the repository, its open pull requests, the one you open, its comments, and the project file on the base branch; what changed between two commits, to know which steps to [test again](./testing.md#new-commits); the base branch's rules, for the [warnings before you test](./pull-requests.md#before-you-test); the check runs, statuses and reviews of a commit, for the [deploy gate](./deploy-gate.md); and the pull requests waiting for your review, for [Home](./links.md#home).

It writes only when you press a button that posts, after its preview:

- a sign-off: the review, the check run or status, and the summary comment, when you press **Post** (on GitLab, the approval, the note and the commit status);
- a [withdrawal](./testing.md#a-new-base), when you press **Withdraw**;
- a [finding](./findings.md#post-a-finding), as a comment on the pull request or as an issue, when you press **Post this comment** or **Create this issue**;
- an [exploratory session's wrap-up](./exploratory.md#wrap-up), as one comment, when you press **Post comment**.

Nothing else writes to GitHub or GitLab: not **Update**, not the notifications, the deploy gate, Home or a link.

What it posts is what you saw in the preview: your verdict and summary, each step's title, result and note, the checklist's name and where it came from, your login, your operating system and browser, and the address you tested at, without anything after a `?` or `#`.

Everything else stays on your computer:

- Your sessions, results and notes until you post them, in {brand}'s data folder.
- Your [screenshots](./evidence.md) and [captures](./review-window.md#captures), which are never uploaded, also when a finding that holds them is posted.
- Your GitHub and GitLab tokens, encrypted, sent only to their own host.
- Your copy of the project, its project file, and anything in the site you tested.

{brand} has no server of its own, and sends nothing anywhere else. **Settings → Network** lists every host {brand} has contacted; see [Network](../guide/settings.md#network).

If the Project you're in is the pull request's repository, your sign-off also goes on the Project's [timeline](../guide/projects.md#the-project-timeline), as **Review sign-off**. The timeline stays on your computer.
