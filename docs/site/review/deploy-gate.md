# The deploy gate

Before [{applet.deploy}](../deploy/index.md) deploys a commit, it can ask {applet.review} whether that exact commit was signed off on GitHub. A team decides per environment whether the answer only informs, or holds the deploy until someone says why it should go anyway. {applet.review} only reads GitHub for this; GitHub's own branch rules stay the hard gate for merging.

## Approved for this commit

For the commit being deployed, {applet.review} finds the pull request that produced it: the one it merged, or the one whose latest commit it is. The commit is **Approved** when, on that pull request's final commit:

- the newest check run named after the [checklist's check](./checklists.md#the-team-s-checklists), such as `QA`, from your organisation's GitHub App, passed (with a token sign-in, the newest commit status of that name);
- that sign-off was made for the pull request's base branch, as it [records it](./signing-off.md#what-is-posted);
- and someone with write access to the repository, other than the pull request's author, approved that commit in a review.

A check run of the same name from another App, such as a CI job called `QA`, doesn't count.

| Answer                | Means                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approved**          | As above.                                                                                                                                                                       |
| **Changes requested** | The newest sign-off on that commit failed: changes were requested, or the approval was [withdrawn](./testing.md#a-new-base).                                                    |
| **Not signed off**    | Nobody has signed off that commit yet, or the sign-off has no approving review.                                                                                                 |
| **Out of date**       | It was approved, but new commits came after, or the pull request now targets another base, or the commit is part way into a pull request.                                       |
| **No pull request**   | The commit didn't come from a pull request, such as a direct push.                                                                                                              |
| **Unknown**           | {applet.review} couldn't tell: you aren't signed in to that host, GitHub can't be reached or its limit is used up, the App isn't installed, or the Project names no repository. |

Every answer comes with one line saying why, such as `QA: approved by @ana on 3f2a1c0 (#128, base main), 2 h ago` or `QA: #128 has new commits since @ana's approval`.

## Turn it on

The gate is set per environment in the [project file](../guide/projects.md#the-project-file), in the `review` section:

```json
"review": {
  "repository": "github.com/acme/shop",
  "gates": { "production": "required", "staging": "advisory" }
}
```

| Mode       | A deploy to the environment                                                                                                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`      | Doesn't check.                                                                                                                                                                                                                                                                                       |
| `advisory` | Shows the answer in its plan, and goes ahead as usual.                                                                                                                                                                                                                                               |
| `required` | Shows the answer, and when it isn't **Approved**, **Unknown** included, raises the deploy's confirmation to [**Type the name**](../guide/settings.md#safety) and asks why it should go anyway. The answer and your reason go on the Project's [timeline](../guide/projects.md#the-project-timeline). |

Without a `gates` entry, production environments are `advisory`, and the others `off`. The project file is read from the Project's folder, like the rest of its settings.

## In {applet.deploy}

A deploy's plan shows a **Release gates** row with the answer and its line, and **Open in {applet.review}**, which opens the approval view below. {applet.deploy} asks again just before you approve the plan, so a sign-off that arrives meanwhile counts. Nothing about an override reaches GitHub.

## The approval view

The approval view shows the answer for one commit: its state, its line, the pull request with its base and final commit, the sign-off's check run or status, and who approved it, with links to each on GitHub. **Test this pull request** opens the pull request in {applet.review}, to test it and sign it off.

It opens from **Open in {applet.review}** in a deploy's plan, from the notification when a pull request you tested is [merged](./links.md#notifications), and from a [link](./links.md#links). It only reads: it never starts a session or posts anything.
