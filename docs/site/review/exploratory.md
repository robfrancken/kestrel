# Exploratory sessions

An exploratory session tests with a charter and a time box instead of a checklist: you explore, take notes as you go, and wrap up with one comment on the pull request. It's for finding what a checklist wouldn't, such as rounding errors in partial refunds.

## Start one

1. Open the pull request, and in the **Checklist** picker choose **Exploratory session…**.
2. Write the **Charter**: what you'll explore and what you're looking for, such as `Explore refunds with partial payments to find rounding errors`. Up to 2,000 characters.
3. Choose the **Time box**: 15, 30, 45, 60, 90 or 120 minutes.
4. Click **Use**, then **Start testing**.

The session pins the pull request's commit, as any session does. Instead of steps, it shows the charter, your notes, and the session's screenshots and captures; the timer and **Wrap up…** are at the top, beside the title.

<DocsScreenshot name="review-explore" alt="An exploratory session on #128: the charter Explore refunds with partial payments to find rounding errors, the timer at 12:40 of 30 min with Pause, a bug at 4:12 and a question at 9:05, and Wrap up…" caption="An exploratory session" light-only />

## The timer

**Start the timer** when you begin, **Pause** for a break, and **Resume**. The timer shows the minutes spent as a ring, such as **12/30 min**. {brand} keeps it, so two windows show the same time, and quitting doesn't lose it.

At the time box, the panel says **Time's up: wrap up when you're ready.**, and the timer keeps counting, such as **+4 min**. Nothing happens by itself: you decide when you're done.

## Notes

Take a note whenever you find something:

1. Click the **What did you notice?** line, or press <kbd>N</kbd> anywhere in the panel.
2. Choose its kind beside it: **Finding**, **Question**, **Idea** or **Note**.
3. Write it, and press <kbd>↩</kbd> / <kbd>Enter</kbd> or click **Add**.

The notes form a timeline: each shows when you took it on the timer, such as **12:40**, and its kind as a badge (a finding red, a question blue). To change a note's kind, focus it and press <kbd>1</kbd> to <kbd>4</kbd> (Finding, Question, Idea, Note). A session keeps up to 200 notes of up to 4,000 characters each.

Screenshots and captures belong to the session as a whole: add them under **Screenshots and captures**, or [capture](./review-window.md#captures) from the review window.

## Wrap up

Click **Wrap up…**, or **Wrap up…** in the footer (<kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd>). Write a **Summary**, and check the preview below it: it's exactly the comment that will be posted.

The comment says how long you explored and on which commit, such as `Exploratory session · 45 of 60 min · 3f2a1c0 (base main)`, then the charter, your notes grouped as Bugs, Questions, Ideas and Notes with their times and screenshot and capture counts, and your summary.

- Mentions such as `@ana`, images and links in **your summary** are posted as written, as in a sign-off's summary, so they're live on GitHub. The preview shows them before you post.
- Your notes and the charter are posted as plain text: a mention or a link in them doesn't notify anyone or load anything.

Click **Post comment**. That one comment is all a wrap-up posts: no review, no check run or status, and no approval. Wrapping up the same session again updates the comment instead of adding another. If anything changed since the preview, such as a note you added in another window, {brand} asks you to check the preview again before posting.

On GitLab, the wrap-up is a note on the merge request.

## Start over

**Start over at** _head_ **without results…** starts a new exploratory session, after asking, at the pull request's current commit, with the same charter and time box. Your notes, screenshots and captures move to the new session, each labelled with the commit it was taken on. Keeping results doesn't apply: there are no steps to carry.
