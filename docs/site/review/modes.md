# Modes and roles

Not everyone tests a pull request the same way. A tester, a designer and a product manager each care about different steps, so a session has a **mode**: **QA**, **Design** or **Product**. The mode decides which of the checklist's steps the session keeps, and how {applet.review} words them.

## Choose a mode

The start card shows the mode the next session starts in, from **Settings → {applet.review} → Mode for new sessions** (QA unless you change it). Click another to start in it.

During a session, choosing another mode starts the session over in that mode, after asking: a session keeps only its mode's steps, so another mode needs a new session. What you recorded stays with the old session.

## Roles in a checklist

A team marks who a checklist or a step is for with `roles`, in the [project file's checklists](./checklists.md#the-team-s-checklists):

```json
{
  "id": "smoke",
  "name": "Smoke test",
  "steps": [
    "Sign in as the seeded admin",
    { "title": "Partial refunds keep the order open", "roles": ["qa"] },
    { "title": "The refund email reads well", "roles": ["design", "product"] }
  ]
}
```

- `roles` is one to three of `qa`, `design` and `product`, on a checklist or on a step.
- A step without `roles` takes its checklist's. With neither, a step is for everyone.

A session keeps the steps for its mode. Approving still needs every step in the session answered.

## Steps left out, and the check

When the mode leaves any of the checklist's steps out, the sign-off posts your review and its summary comment, but **no check run or status**. The finish dialog says so, such as **Some steps of this checklist are for other roles than Product, so they weren't in this session and no QA check is posted.** Otherwise a product manager's Approve could satisfy a required QA check that nobody ran.

Only the steps for the check's own role count. A QA session posts the QA check once every QA step is done, even if the checklist also has product steps. A checklist with its [own check](./checklists.md#the-team-s-checklists), such as `"check": "Design"`, posts that check as usual when all its steps are in the session.

## Product mode

Product mode is for checking that a feature does what it should, without the tester's vocabulary:

- the results read **Works**, **Doesn't work**, **Couldn't check** and **Not relevant** (Pass, Fail, Blocked and N/A);
- each step's details are open;
- no commit hashes are shown.

What is posted says it was **Tested in product mode**.

## Design mode

Design mode puts the design steps first, and adds [**Overlay a mock-up…**](./review-window.md#a-mock-up-over-the-site) to the review window's strip, to compare the running site with a design export.
