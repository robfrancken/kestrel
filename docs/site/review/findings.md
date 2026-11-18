# Findings

A finding is a bug report filed from the step where something went wrong. It keeps its own copy of what you saw: the step's screenshot, the review window's capture, the site's requests and logs, and what changed in the database. Post it to the pull request, or as an issue, when you're ready.

## File a finding

During a session, click the bug icon on a step's row (**File a finding from "**_step_**"…**). In **File a finding**:

- **What went wrong**: one line, which becomes the title.
- **What you did and what you expected**: optional.

Under **It keeps its own copy of**, {applet.review} lists what the finding will hold, such as the step's newest [screenshot](./evidence.md) and the [review window](./review-window.md)'s capture. Press **File**. A session holds at most 50 findings.

<DocsScreenshot name="review-finding" alt="The File a finding dialog for the refunds step, with What went wrong filled in, a description, and the list under It keeps its own copy of: the step's newest screenshot, the review window's newest capture with the site's records, and no database diff because the target has no branch database" caption="File a finding" light-only />

To include what the step changed in the database, switch on **Track database changes** before you start the step. It works on a branch site's own database, on your computer.

## See your findings

The session's **Findings** list shows each one, with the step and the commit it was tested on. Open one to see what it kept: the address and the commit as chips, then three tiles, **Screenshot** (click it to see it), **Network log** with how many requests it kept (click it to go to them) and **Capture** from the review window (click it to replay it); then the site's records with **Open in {applet.sites}**, and the database changes with **Open in {applet.database}**. **Remove** deletes a finding from your computer; what was posted stays. A grey line at the bottom says what stays on this computer: a posted finding carries your words and counts only.

## Post a finding

Findings aren't posted when you [sign off](./signing-off.md). Post each one on its own, under **Post it**:

- **Preview as a comment on the pull request** (the merge request, on GitLab).
- **Preview as an issue** in the repository.

The preview shows exactly what would be posted. **Post this comment** or **Create this issue** posts it under your name, and the finding is marked **Posted**. {applet.review} warns you first when the pull request has new commits since you filed it, when the repository has issues turned off, or when you've posted the finding before.

Screenshots and captures stay on your computer: the post says what the finding holds, without uploading them.
