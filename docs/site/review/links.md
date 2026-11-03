# Home, notifications and links

You don't have to open {applet.review} to find what's waiting for you: {brand}'s Home lists it, notifications tell you when a pull request you tested moves on, and a link opens a pull request ready to test. None of them posts anything or starts a session: they open the pull request, and you decide what to do.

## Home

Home's **Pull requests to test** section lists what's waiting for you across every repository your GitHub accounts reach, at most 20:

1. pull requests you tested that have **New commits** or a **New base** since;
2. the ones whose review is requested from you (**Review requested**), including requests to a team you're on;
3. the ones you're **Testing**, with steps still to answer.

Each card shows the pull request's title, why it's there, its repository and number, such as `acme/shop #128`, and how long ago it was updated. Click one to open it in {applet.review}; **All pull requests** opens {applet.review} itself.

The section shows once you've [signed in to GitHub](./accounts.md), and says **Nothing waiting for you to test.** when nothing is. It refreshes when your sessions or accounts change, at most once a minute, since GitHub limits how often it can be searched. If a GitHub host can't be reached, a line says so: the list may miss some of its pull requests.

<DocsScreenshot name="review-home" alt="Home's Pull requests to test, listing acme/shop #131 (New commits), acme/docs #12 (New base) and acme/shop #128" caption="Home: Pull requests to test" light-only />

## The command palette

With a Project open, type `test` and what to test in the [command palette](../guide/command-palette.md):

| You type                                      | Opens                                                                                                                           |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `test 128`, `test #128`, `test pr 128`        | Pull request 128 of the Project's repository.                                                                                   |
| `test acme/docs#12`, or a pull request's link | That pull request.                                                                                                              |
| `test feature/refunds`                        | The open pull request from that branch. If several come from it, such as from forks, the newest, with a note naming the others. |

If the Project has no repository on GitHub, or no open pull request comes from the branch, the palette says so.

## Notifications

While {brand} runs, it checks the pull requests you tested every few minutes (**Refresh pull requests every (minutes)** in [Settings](../guide/settings.md#review); 0 turns this off) and tells you when one:

- **has new commits**, such as **#128 Add bulk refunds has new commits**, with how many and how many steps to [test again](./testing.md#new-commits);
- **now targets** another base branch, such as **#128 Add bulk refunds now targets release**, so your sign-off was for another base (see [A new base](./testing.md#a-new-base));
- **was merged**, with the commit you tested. When you tested it in a Project, its notification opens the [approval view](./deploy-gate.md#the-approval-view) for the merge.

Clicking a notification in {brand}'s list opens the pull request in {applet.review}; from your system's notifications, {brand} asks first, as for any link. It checks at most 50 pull requests, tested in the last 30 days, and keeps some of each hour's GitHub requests in reserve.

## Links

**Copy link**, in a pull request's header, copies a link that opens that pull request ready to test, with the Project when you're in one. Send it to whoever should test the pull request: when they open it, {brand} asks first, naming the pull request, and **Open** shows it in {applet.review}. It doesn't start a session, run the branch or post anything.

A link to a pull request on a GitHub host you aren't signed in to asks you to sign in, and contacts nothing until you do.

{applet.deploy}'s plan and the merge notification use a link of their own, to the [approval view](./deploy-gate.md#the-approval-view) for a commit. It only reads, too.
