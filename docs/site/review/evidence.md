# Screenshots

Each step of a session can keep screenshots of what you saw, as evidence for a pass or a failure. They stay on your computer: {applet.review} never uploads them. What you post says how many each step has.

<DocsScreenshot name="review-evidence" alt="Two screenshots on the step Refund two orders at once, and the viewer open on the first, 1 of 2, 1440 × 900, with Copy image and Delete" caption="A step's screenshots, and the viewer" light-only />

## Add a screenshot

During a session, add a screenshot to a step in any of three ways:

- **Paste** an image while the step's row has the focus, such as just after choosing its result. Pasting into a note pastes into the note.
- **Drop** an image file onto the step's row.
- Click **Add screenshot…** on the row and choose one or more files.

{applet.review} keeps PNG, JPEG and WebP images. It goes by what is in the file, never by its name, so an SVG or a web page renamed `.png` is refused with **Only PNG, JPEG and WebP screenshots can be kept**, and so is a file cut short.

The limits:

| Limit                                   | Says                                                |
| --------------------------------------- | --------------------------------------------------- |
| 10 MB for each screenshot               | **A screenshot can be at most 10 MB**               |
| 16,384 pixels a side, 40 million in all | **That image is too large to show**                 |
| 50 screenshots in a session             | **A session keeps at most 50 screenshots**          |
| 2 GB for all screenshots                | **Screenshots fill their 2 GB. Delete some first.** |

### What is kept

Before a screenshot is saved, {applet.review} removes what a camera or an editor writes into the file besides the picture: EXIF data such as the place a photo was taken and the device that took it, XMP, comments and text. The picture itself isn't changed or re-compressed.

Screenshots are saved in {brand}'s data folder, in a folder only your user account can open.

## The viewer

Click a thumbnail, or press <kbd>↩</kbd> / <kbd>Enter</kbd> on it, to open the viewer. It shows the screenshot with where it is in the step's list, the step, its size, and the commit it was taken on when that's an earlier one (after an [Update](./testing.md#new-commits)).

- <kbd>←</kbd> and <kbd>→</kbd> show the step's previous and next screenshots.
- **Copy image** puts the screenshot on the clipboard, as a PNG, to paste into an issue or a chat.
- **Delete** removes it, after asking. Screenshots are never uploaded, so there's no other copy.

## The evidence page

**Evidence**, in the pull request page's **···** menu, shows every screenshot and [capture](./review-window.md#captures) of the session on one page, newest first. **All**, **Screenshots** and **Captures** narrow it, each with its count. Each card names its step, such as **Step 2 · Refund two orders at once**, its kind (a capture with how many requests it saw) and the time; click one to open it. The header says how many there are and how long screenshots are kept (see [Settings](../guide/settings.md#review)), with **Export…**. The pull request's number, at the top, goes back to the session.

## Export evidence

**Export evidence…**, in the pull request page's **···** menu (also in the command palette), saves the session's screenshots and a report into a folder you choose. {applet.review} makes a new folder there, named after the pull request and the commit, such as `acme-shop-128-3f2a1c0`, and never writes into one that exists: a second export of the same session goes to `acme-shop-128-3f2a1c0-2`.

The folder holds:

- the screenshots, numbered in the checklist's order and named after their step, such as `01-refunds.png`;
- `report.md`: the commit, the base, where you tested, who tested, the operating system and browser, and the checklist's table with each step's result, note and screenshots.

## What is posted

Nothing of the screenshots themselves. When you [sign off](./signing-off.md#what-is-posted), the table of results in the check run and the summary comment says how many each step has, such as `2 screenshots kept by @ana`, so the team knows to ask you.

## How long they're kept

Screenshots move to the new session when you [move to new commits or start over](./testing.md#new-commits). Once the pull request is closed or merged, they're deleted after **Keep screenshots of closed pull requests (days)**: 90 days by default, from 7 to 365, in [Settings](../guide/settings.md#review).
