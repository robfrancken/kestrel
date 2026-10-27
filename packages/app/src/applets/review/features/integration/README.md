# integration

The `review` applet's place in the suite (review Phase 2 plan §3.8, review design §4.1; REVIEW-15, REVIEW-16, REVIEW-17): Home's _Pull requests to test_, the palette verb "test", and the approval view. It talks to the `pulls` feature only through the command id `review.testPullRequest` and the core (03 §5). Nothing here writes to GitHub, starts a session or starts a run.

## Home: _Pull requests to test_

Section `review-to-test`, order 38 (between Sites 35 and Deploys 40). `review.pulls.toTest`: tested pull requests with new commits or a new base first, then review requests (one GitHub search per account), then sessions with steps unanswered; at most 20.

- A row card per pull request: its title (GitHub's text, as text) with the reason pill, then `owner/name #n` and the age. A row runs `review.testPullRequest { pr: 'host/owner/name#n' }`, which opens the pull request's panel; the section's link opens the applet.
- Hidden without an account (`accounts.list`). Empty: "Nothing waiting for you to test." A line names the hosts the core couldn't reach.
- Read once there is an account, then on `review.sessions.changed` and `accounts.changed`, at most once a minute (search allows 30 a minute). A failed read keeps what is shown.

## The palette verb "test" (`review.test`)

With a Project active, "test 128", "test #128", "test pr 128", "test owner/name#128" or a pull request's link runs `review.testPullRequest` with the Project and environment. "test feature/refunds" lists the Project repository's open pull requests (`review.pulls.list all`) and opens the newest whose head is that branch, with a toast naming the others; none is a toast. A Project without a repository says so. No argument shows the applet.

## The approval view (`review.approvalFor`)

A hand-off (`{ branch?, sha?, since? }`, `sha` wins) from deploy's plan row and the merge notification. With the envelope's Project (and environment) it asks `review.approvals.forCommit`, the lookup deploy's gate uses, and shows the state pill, the summary, the pull request with its base and head, the record and the approver. Links open through `openExternal`, and only for https pages on the repository's own host. **Test this pull request** runs `review.testPullRequest`. Without a Project it asks nothing and says why: a commit alone doesn't name its repository. The dialog is a shell overlay, so it opens over whatever is on screen.

Review Phase 3 plan §3.4 (PR 12, REVIEW-23): the payload's `since` (the commit live on the environment; null when deploy can't say) goes to `forCommit`, and the view lists every pull request merged since it with its state pill and link, and the commits no pull request brought. **Approved by** names the newest pull request's approver only, so beside a range it shows only when the whole range is approved. When the walk couldn't reach the live commit (`rangeTooLarge`) or what is live isn't known, the view says the range wasn't checked. Titles and URLs from the host show as text; links open only on the repository's host.

## Files

| File                                                   | What it holds                                           |
| ------------------------------------------------------ | ------------------------------------------------------- |
| `feature.ts`                                           | the commands, the overlay and the Home section          |
| `composables/commands.ts`                              | `review.test` and `review.approvalFor`                  |
| `composables/verb.ts`                                  | what the verb's argument names, and the verb itself     |
| `composables/view.ts`                                  | pill tones, short commits and the host check for links  |
| `composables/context.ts`                               | the feature context, for the commands                   |
| `stores/to-test.ts`                                    | Home's list, its accounts and the once-a-minute refresh |
| `stores/approval.ts`                                   | the approval view's request and the core's answer       |
| `components/HomeToTest.vue`                            | the Home section's rows                                 |
| `components/ApprovalOverlay.vue`, `ApprovalDialog.vue` | the approval view                                       |

Test ids: `review.home.item.<owner>/<name>#<n>` (and `.reason`), `review.home.unreachable`; `review.approval.dialog`, `.loading`, `.noProject`, `.error`, `.state` (with `data-state`), `.summary`, `.pull`, `.record`, `.approver`, `.open.<pull|record|review>`, and for a range `.range`, `.range.pull.<n>` (its pill with `data-state`), `.range.open.<n>`, `.range.unreviewed`, `.range.truncated`, `.range.reason`, `.test`, `.close`. The shell adds `home.section.review-to-test`, `home.link.review-to-test` and the palette's `shell.palette.verb.review.test`.
