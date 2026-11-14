# Testing a pull request

You test a pull request in a **session**: the commit you test, where you test it, a checklist, and your result for each step. Nothing goes to GitHub until you [sign off](./signing-off.md).

## Sessions

Open a pull request and click **Start testing** with its commit, such as **Start testing 3f2a1c0**. Choose the checklist first, if you want another one than the one offered (see [Checklists](./checklists.md)).

A session pins that commit: every result you record is about it, even if someone pushes while you test. The page's header shows the commit you're testing, such as **3f2a1c0**, beside the branch, and the card beside the checklist says how far you are, such as **3 of 7 done**, with a ring and a badge for each result.

Your results and notes are saved on your computer as you go. Quit {brand}, come back to the pull request later, and the session is as you left it.

## Run locally

With the pull request's repository open as a [Project](../guide/projects.md) and [{applet.sites}](../sites/index.md) there, **Run locally** runs the pull request on your computer as a branch site of that Project. While the session has nowhere to test yet, the page asks **Where are you testing?** with two cards, **Run locally** and **Test at a URL…**, and **Finish testing** waits, quiet.

1. **Run locally** opens {applet.sites}'s **Run branch** dialog, filled in with the pull request: a branch such as `pr-128`, fetched from GitHub's `refs/pull/128/head`. The dialog shows what it will do, and warns first when the pull request comes from a fork, whose code you haven't seen.
2. Nothing runs until you press **Run** there. While {applet.sites} sets the branch up, a card across the page says **Setting up pr-128**, with a bar and a dot for each step: a tick for those done, a ring on the one running.
3. When the site is ready, the card shows the branch with **Running**, its address, **Open site**, and **Open in {applet.sites}**, **Reset database…** (a fresh copy of the branch's database), **Open database**, and **Update the branch site** when the site serves an older commit than the one you test. **Start over at** _head_ **without results…** there starts a new session at the pull request's head; when the branch site serves another commit, a note says it keeps serving that one until you update it.

If a step fails, the card names it, with **Open in {applet.sites}**, where its log is. Without a Project for the repository, the first card is **Open a project folder…** instead.

## Run image

When your CI builds an image of each pull request and records it on the commit, a designer or QA can try the change without staging and without checking anything out. {applet.review} reads the tested commit's `preview-image` status, and offers **Run image** beside **Run locally**. A link sent with `target: 'image'` puts it first.

1. **Run image** opens {applet.sites}'s **Run image** dialog with the image, pulled by its digest (never a tag). The dialog shows where it comes from, which container runtime runs it, its port, and every value that goes into the container. No secret does.
2. Nothing runs until you press **Run image** there, and you confirm.
3. The session then tests on that image: the card shows the image and who built it, and **Open site** once it answers.

An image is offered only when the status names an image by its digest, from the code host's registry (`ghcr.io` for GitHub, `registry.gitlab.com` for GitLab), set by the CI's bot or someone who can write to the repository. Otherwise the page says why, such as **No image for 9b8e7d1 yet: CI hasn't built it.** **Set up images in CI…** shows a workflow that builds the image and records it, to copy into the repository.

**Update** at a new head drops the old head's image: the new head's is offered, once CI has built it.

## Test at a URL

Or run the branch yourself, such as with `php artisan serve`, a staging server or a hosted preview, and tell {applet.review} where it is:

1. Under **Where are you testing?**, click **Test at a URL…**.
2. Type **The address you test at**, such as `http://127.0.0.1:8200`.
3. Click **Save**, or press <kbd>↩</kbd> / <kbd>Enter</kbd>.

The address must start with `http://` or `https://`, and can't contain a user name or password. **Open** opens it in your browser, for an `https://` address or one on your own computer with a port, such as `http://127.0.0.1:8200`; any other address gets **Copy**. **Change…** sets another.

<DocsScreenshot name="review-target" alt="The target bar showing http://127.0.0.1:8200, with Open and Change…" caption="The target bar" light-only />

The address goes with your sign-off, on its **Tested by** line, without anything after a `?` or `#`.

## Work through the checklist

The checklist lists the steps to test, under a thin bar that shows how far you are. Under **More**, {applet.review} fills in your operating system, such as **macOS 26**; choose the **Browser** you test in, and it's remembered for your next session.

The next step to test is highlighted in blue and shows **Fail** and **Pass**, with **Blocked** and **N/A** in its **···** menu; any other step shows them when you point at it. Once a step has a result, its circle shows it: a green tick for **Passed**, a red cross for **Failed**, and a failed step's note shows under it in red. The results:

| Result      | Means                                                        |
| ----------- | ------------------------------------------------------------ |
| **Pass**    | It works.                                                    |
| **Fail**    | It doesn't. Say what you saw in the note.                    |
| **Blocked** | You couldn't test it, such as when something else is broken. |
| **N/A**     | It doesn't apply to this pull request.                       |

<DocsScreenshot name="review-checklist" alt="The Smoke test checklist: Sign in as the seeded admin Passed, Refund two orders at once Failed with the note The second order stays paid, Pass and Fail on the next step, and Add a step below" caption="The checklist" light-only />

- The arrow beside a step's title, **Show the details of "**_step_**"**, opens the step's detail, when the checklist gives one.
- **Notes**: a note field (**What did you see?**) opens when you choose **Fail** or **Blocked**; **Add a note** opens one on any step. Notes save as you type, and show as their first line once you leave them; click it to edit.
- **Add a step** adds a step of your own, marked **Added by the tester** here and on GitHub.
- **Suggest steps…**, beside it while [AI is on](../guide/ai.md), asks your AI provider for steps worth checking. See [Suggested steps](#suggested-steps).

### Suggested steps

**Suggest steps…** first shows exactly what would be sent, and to which provider and model: the pull request's title and description (the first 8 KB), the names of the files it changes (the first 300) and the titles of your steps. Never its code, a `.env` file, a token, your screenshots, captures or notes. Nothing goes until you press **Send**; **Stop** stops the answer.

What comes back is shown as plain text, at most 10 suggestions, each with **Add**. A suggestion you add becomes one of your own steps, with its detail, marked **Added by the tester (suggested)** here and on GitHub. Nothing is added, answered or posted by itself.

If AI is off, or the provider has no key or model, the dialog says so, with **Open AI settings**.

The checklist works from the keyboard too. With a step in focus:

| Key                                                    | Does                                     |
| ------------------------------------------------------ | ---------------------------------------- |
| <kbd>↑</kbd> <kbd>↓</kbd>                              | Moves to the step above or below         |
| <kbd>P</kbd>, <kbd>F</kbd>, <kbd>B</kbd>, <kbd>N</kbd> | **Pass**, **Fail**, **Blocked**, **N/A** |
| <kbd>↩</kbd> / <kbd>Enter</kbd>                        | Edits the step's note                    |
| <kbd>Escape</kbd>                                      | Leaves the note                          |

**Change the checklist**, at the foot of the page, starts over: {applet.review} asks first, then starts a new session at the pull request's current commit. Your results don't carry over.

## New commits

When someone pushes to the pull request after you tested it, a notice at the top says what changed since, such as **3 new commits since you tested 3f2a1c0, now at 9b8e7d1 · 2 steps to re-test**. You also get a [notification](./links.md#notifications), even while {applet.review} isn't on screen. Then choose:

- **Move to 9b8e7d1, keep results** starts a new session at the new commit, and keeps the results of the steps the changes don't affect:
  - a step whose [`paths`](./checklists.md#the-team-s-checklists) match a file the new commits changed, or whose title changed on the base branch, is marked **To re-test**, with what it was, such as **Was Pass at 3f2a1c0**;
  - every other step keeps its result and note, marked **Carried from 3f2a1c0**;
  - the steps you added, and your [screenshots](./evidence.md), come along; a screenshot says which commit it was taken on.

  Test the steps marked **To re-test**: giving a step a result clears its marks. With [Run locally](#run-locally), **Update the branch site** in the **Testing on** card moves the branch site to the new commit; with an address, make sure it serves the new commit.

- **Start over at 9b8e7d1 without results…**, in the page's **···** menu (also **Start over at the new head** in the command palette), tests the new commit from the beginning, after asking. The session you leave stays in your history, but its results don't carry over.
- Or [sign off](./signing-off.md) what you tested. GitHub shows that review as outdated.

**Move to … keep results** re-tests every step when it can't tell what changed: when the new commits change more than 300 files, or when the base changed (below). When the pull request's history was rewritten, such as by a force-push, the notice says **its history changed since you tested**, and the button is **Move to** _head_**, show earlier results**: every step is tested again, and each shows its earlier result.

When you sign off an updated session, what's posted says which results were carried, such as `Passed (carried from 3f2a1c0)`.

## A new base

When the pull request's base branch changes after you tested it, such as from `release` to `main`, a notice says **This pull request now targets main. You tested it against release.** Your results were about the other base, so:

- **Approve** waits until you choose **Update for main, keep results**, which tests the pull request against the new base with that base's checklist, every step again. **Request changes** and **Comment only** stay available.
- If you approved it, **Withdraw the QA check…** (named after your check, in the page's **···** menu) takes the approval back. A check belongs to a commit, so your success would otherwise still count on the new base. The dialog shows exactly what it posts, a failing check run titled **Base changed: test again** (or a failing commit status, with a token), and nothing is posted until you press **Withdraw**. A branch that requires the check then waits for a new sign-off.

{applet.review} never withdraws anything by itself.

## Screenshots

Each step can keep screenshots of what you saw: paste one onto a step, drop one on it, or choose **Add screenshot…**. They stay on your computer. See [Screenshots](./evidence.md).
