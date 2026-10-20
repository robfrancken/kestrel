# Testing a pull request

You test a pull request in a **session**: the commit you test, where you test it, a checklist, and your result for each step. Nothing goes to GitHub until you [sign off](./signing-off.md).

## Sessions

Open a pull request and click **Start testing** with its commit, such as **Start testing 3f2a1c0**. Choose the checklist first, if you want another one than the one offered (see [Checklists](./checklists.md)).

A session pins that commit: every result you record is about it, even if someone pushes while you test. The footer shows what you're testing, such as **Testing 3f2a1c0 · Smoke test**.

Your results and notes are saved on your computer as you go. Quit {brand}, come back to the pull request later, and the session is as you left it.

## Test at a URL

{applet.review} doesn't run the branch for you yet: run it yourself, such as with [{applet.sites}](../sites/index.md), `php artisan serve`, a staging server or a hosted preview. Then tell {applet.review} where it is:

1. Under **Where are you testing?**, click **Test at a URL…**.
2. Type **The address you test at**, such as `http://127.0.0.1:8200`.
3. Click **Save**, or press <kbd>↩</kbd> / <kbd>Enter</kbd>.

The address must start with `http://` or `https://`, and can't contain a user name or password. **Open** opens it in your browser, for an `https://` address or one on your own computer with a port, such as `http://127.0.0.1:8200`; any other address gets **Copy**. **Change…** sets another.

<!-- screenshot: review-target: the target bar showing http://127.0.0.1:8200 with Open and Change… -->

The address goes with your sign-off, on its **Tested by** line, without anything after a `?` or `#`.

## Work through the checklist

The checklist lists the steps to test. Above it, {applet.review} fills in your operating system, such as **macOS 26**; choose the **Browser** you test in, and it's remembered for your next session. The progress, such as **4/7**, counts the steps with a result.

For each step, choose its result:

| Result      | Means                                                        |
| ----------- | ------------------------------------------------------------ |
| **Pass**    | It works.                                                    |
| **Fail**    | It doesn't. Say what you saw in the note.                    |
| **Blocked** | You couldn't test it, such as when something else is broken. |
| **N/A**     | It doesn't apply to this pull request.                       |

<!-- screenshot: review-checklist: a checklist with Pass, Fail, Blocked and N/A on each step, one step failed with its note open, and Add a step -->

- **Show details** opens a step's detail, when the checklist gives one.
- **Notes**: a note field (**What did you see?**) opens when you choose **Fail** or **Blocked**; **Add a note** opens one on any step. Notes save as you type.
- **Add a step** adds a step of your own, marked **Added by the tester** here and on GitHub.

The checklist works from the keyboard too. With a step in focus:

| Key                                                    | Does                                     |
| ------------------------------------------------------ | ---------------------------------------- |
| <kbd>↑</kbd> <kbd>↓</kbd>                              | Moves to the step above or below         |
| <kbd>P</kbd>, <kbd>F</kbd>, <kbd>B</kbd>, <kbd>N</kbd> | **Pass**, **Fail**, **Blocked**, **N/A** |
| <kbd>↩</kbd> / <kbd>Enter</kbd>                        | Edits the step's note                    |
| <kbd>Escape</kbd>                                      | Leaves the note                          |

Choosing another checklist during a session starts over: {applet.review} asks first, then starts a new session at the pull request's current commit. Your results don't carry over.

## New commits

When someone pushes to the pull request while you test, a banner says **New commits since you started**, with the new commit and the one your results are about. Then either:

- click **Start over at** the new commit (also **Start over at the new head** in the command palette) to test it from the beginning; or
- [sign off](./signing-off.md) what you tested. GitHub shows that review as outdated.
