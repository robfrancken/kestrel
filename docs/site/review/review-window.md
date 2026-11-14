# The review window

The review window shows the site you test inside {brand}, kept apart from everything else on your computer. A pull request can come from anyone, including a fork you haven't read, so the window lets its site reach only what you allow, and records what it does for each step you test: a screenshot, its console and its network requests.

## Open it

When a session has somewhere to test, the **Testing on** card shows **Review window**:

- a branch site that serves, from [Run locally](./testing.md#run-locally);
- an address from [Test at a URL](./testing.md#test-at-a-url) that starts with `https://`, or one on your own computer with a port, such as `http://127.0.0.1:8200`.

The window opens beside the app window, titled after the pull request, such as **acme/shop #128 · Review window**. It shows the site and nothing else. Each session has one review window, plus one per [test user](#sign-in-as-a-test-user) and one to [compare with base](#compare-with-base); closing the app window that opened them closes them too.

<DocsScreenshot name="review-window-strip" alt="The strip under the target bar, with the address https://staging.acme.test/orders?page=…, Go, Back, Forward, Reload, Capture, Blocked (3) open on its hosts, and Close" caption="The review window's strip" light-only />

## The strip

While the window is open, a strip above the checklist drives it:

- **Back**, **Forward**, **Reload**, and the address with **Go** (or <kbd>↩</kbd> / <kbd>Enter</kbd>), with a lock for an `https://` address. The address shows each query value as `…`.
- A badge such as **#128 · step 5** names the step a screenshot or finding goes to: the step you last worked on, else the first without a result.
- **Screenshot**: see [Captures](#captures).
- **File a finding** files one from that step. See [Findings](./findings.md).
- **Close** closes the window.

Under it, while the page has tried to reach hosts it couldn't, an amber line says how many, such as **3 hosts blocked**, with the first few hosts. Click it, or **Allow…**, for the list, each with how many times. See [Allow a host](#allow-a-host).

An address the window may not reach yet says so, such as **This window may not reach cdn.example.com yet. Allow it from the blocked hosts first.** If the page stops responding, the strip says **The page stopped responding.**, with **Reload**.

## What the site can reach

At first, the window reaches only the site you test. Every connection it makes goes through {brand}'s egress gate, listed in [Settings → Network](../guide/settings.md#network), so:

- **On your computer**, it reaches only the site's own address and port, such as `pr-128.shop.localhost:8180`. Not your databases, not Mailpit, not another branch site, and never {brand}'s own pages or files.
- **Anywhere else**, it reaches a host only over `https`, and only once you allow it. Plain `http` never leaves your computer.
- **A host name you allow** must lead to the internet: a name that turns out to point at your computer or your network is refused, so a site can't use its own name to reach them. To test against a server on your network, allow it by its IP address instead.
- **Never**: link-local and cloud metadata addresses, such as `169.254.169.254`, whatever you allow.

Each review window also has its own cookies, storage and cache, which go when it closes. It never has your GitHub or GitLab sign-in, or anything else from {brand}.

The site can't use your camera, microphone, location, notifications, clipboard, USB or Bluetooth devices, or share your screen: every request is refused. Downloads are cancelled, the site's own password prompts too (open the site in your browser for those), and no client certificate is ever offered. A popup to an address the window may reach opens in the same window; any other is refused, and an `https` one is offered under **Blocked** with **Open in browser**.

### Allow a host

Click **Allow…** on the amber line and choose, for each host:

- **Allow for this window**: until the window closes.
- **Always allow for acme/shop**: for every review window of the repository from now on. Hosts on your computer can only be allowed per window.

A port that usually belongs to a database or a service, such as `3306` or `8025`, says **This looks like a database or service, not a site.** before you allow it.

**Settings → Review window hosts** lists the hosts always allowed for the repository you have open in {applet.review}, each with **Remove**. While a window is open, **Settings → Network** lists what it reached as **A review window**.

## Captures

**Screenshot** takes, for one step:

- a screenshot of the visible page, added to the step's [screenshots](./evidence.md);
- the console (messages, errors, and the browser's own warnings) and the network requests since the last capture.

It captures for the step whose row last had the focus, else the first step without a result. <kbd>⇧⌘S</kbd> / <kbd>Ctrl+Shift+S</kbd> captures too: in the review window, or on a step's row, for that step. A session keeps up to 50 captures.

Each capture shows as a badge on its step, such as **console 2 · network 3**, in red when there were errors or failed requests. Click it to open the capture:

- **Console**: each message's level, its text, and where it came from.
- **Network**: each request's method, address, status, type, size and time. Failed and blocked requests are marked.
- **Copy** puts the open tab on the clipboard as text. **Delete** removes the capture; its screenshot stays with the step.

<DocsScreenshot name="review-capture" alt="The capture viewer's Network tab, with a POST to https://staging.acme.test/refunds that failed with 500 and a googletagmanager request blocked by the review window" caption="A capture: Network" light-only />

### What a capture keeps

A capture is about what you saw, not what the site holds:

- addresses keep their host and path; each query value becomes `…`, and anything that looks like a token or a password becomes `[redacted]`;
- console text loses anything that looks like a secret, such as `Bearer …` or `"password": "…"`;
- no request or response body, no cookie, and no header but the response's type;
- at most 500 console entries and 500 requests, the newest; the capture says how many earlier ones weren't kept.

Captures stay on your computer. What you post counts them per step, such as `1 capture: 2 console errors, 1 failed request`, and never includes an address or a console line. [Export evidence…](./evidence.md#export-evidence) writes each capture's console and network as text files beside its screenshots. Captures are kept and deleted with the session's screenshots.

## Sign in as a test user

When the branch site's [recipe lists test users](../sites/recipe.md#test-users), the **Testing on** card shows **Open as…**. It lists them, such as **Admin** and **Customer**; pick one to open a review window already signed in as that user. {brand} runs the site's login command, which may first ask **Run a program?**, and gives the one-time login URL to that window alone: you never see it, and neither does anything {brand} keeps.

Each test user gets a window of their own, with their own cookies, so two users are never mixed up. With more than one window open, the strip shows which one it drives (**Site**, **Admin**, …) and **Signed in as Admin** while it drives a test user's. What you post says who you tested as, such as **Tested as Admin (persona)**.

## Compare with base

**Compare with base** shows the pull request's base branch beside its branch, in one window: the base on the left, each with its own cookies.

1. The first time, it reads **Run base to compare**. It opens the [Run branch](../sites/branches.md) dialog for the base branch, as `pr-128-base`; press **Run** there.
2. Once that site serves, **Compare with base** opens both. When the strip drives a test user's window, both sides sign in as that user.

In the strip, **Match base** opens the branch's page in the base view, and **Match branch** the other way round. **Screenshot** takes both views, and the step shows both captures, labelled **Branch** and **Base**.

## The site's DevTools

<kbd>F12</kbd>, or <kbd>⌥⌘I</kbd> / <kbd>Ctrl+Shift+I</kbd>, opens the site's own DevTools in a window of their own. They inspect the site only: never {brand}.

## A mock-up over the site

In [design mode](./modes.md#design-mode), an **Overlay** panel beside the strip offers **Overlay a mock-up…**: pick a PNG, JPEG or WebP image, such as a design export, and {brand} shows it over the site, without stopping your clicks or scrolling from reaching it.

- The panel names the image's file, and the eye hides or shows it (or <kbd>O</kbd>).
- **Opacity** fades it, from 10% to 90%.
- **Normal** or **Difference** chooses how it blends with the page.
- The arrow keys, with the panel in focus, nudge it a pixel at a time, or 10 with <kbd>⇧</kbd>.
- **Follow the page** keeps it aligned as the page scrolls.
- **Pick another** replaces it, and **Remove** takes it away.

The image is shown and never stored, posted, or shown to the site.
