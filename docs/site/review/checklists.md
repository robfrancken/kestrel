# Checklists

A checklist is the list of steps a tester works through. A team keeps its checklists in the repository's [project file](../guide/projects.md#the-project-file), so everyone tests the same things; without one, {applet.review} offers a built-in smoke test.

## Choose a checklist

Before you start a session, choose its checklist in the **Checklist** picker. It lists the team's checklists, **Smoke test (built-in)** and **Custom…**. It starts on the team's default checklist, else its first one, else the built-in one.

Choosing another checklist once a session has started asks first, then starts a new session. See [Work through the checklist](./testing.md#work-through-the-checklist).

## The team's checklists

Checklists live in the project file, `.<command>/project.json`, under `review`:

```json
"review": {
  "check": "QA",
  "checklists": [
    {
      "id": "smoke",
      "name": "Smoke test",
      "default": true,
      "steps": [
        "Sign in as the seeded admin",
        {
          "id": "refunds",
          "title": "Refund two orders at once",
          "detail": "Orders 1001 and 1002 are seeded as paid."
        }
      ]
    },
    {
      "id": "design",
      "name": "Design review",
      "check": "Design",
      "steps": ["Spacing matches the mock-up", "Dark mode reads well"]
    }
  ]
}
```

| Key          | What it is                                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`      | The name of the [check run or commit status](./signing-off.md#what-is-posted) a sign-off posts, up to 100 characters. `QA` when left out.                                    |
| `checklists` | Up to 20 checklists.                                                                                                                                                         |
| `id`         | The checklist's id: lower-case letters, digits and hyphens, such as `smoke`.                                                                                                 |
| `name`       | Its name, up to 80 characters, one line.                                                                                                                                     |
| `default`    | `true` for the checklist a session starts with. At most one checklist is the default.                                                                                        |
| `check`      | In a checklist: its own check name, instead of the section's. A design review, for example, can post its own check beside QA's.                                              |
| `steps`      | From 1 to 100 steps. A step is its title, or an object with a `title` (up to 200 characters, one line), an `id` and a `detail` (up to 2,000 characters) the tester can open. |

A step written as plain text gets an id made from its title. Like the rest of the project file, the section is data only: {brand} never runs anything in it, and it mustn't contain passwords, tokens or user names.

`review` can also name the Project's repository, as `"repository": "github.com/acme/shop"`, when it isn't the folder's Git remote. See [Choose a repository](./pull-requests.md#choose-a-repository).

### Read from the base branch

{applet.review} reads the checklists from the project file **on the pull request's base branch**, such as `main`, through GitHub: never from the pull request's own branch, and never from your copy of the folder. So a pull request can't change or weaken the checks it's tested against. A change to a checklist counts once it's merged.

If the file on the base branch is invalid, {applet.review} says **The checklist file on main is invalid, so the built-in checklist is used.**, with the line or the key that's wrong. Without a project file, or without a `review` section, only the built-in checklist and custom steps are offered.

## The built-in smoke test

**Smoke test (built-in)** has five steps:

1. The site loads without errors
2. Signing in and out works
3. The change works as the pull request describes
4. Nothing nearby that the change touches is broken
5. No errors appear in the browser console

## Custom steps

**Custom…** in the picker lets you type steps for this session only: give the checklist a **Name**, write the **Steps, one per line**, and click **Use these steps**. **Add a step**, under any checklist, adds one more as you test.

Steps you add are marked **Added by the tester** everywhere they appear, on GitHub too, so no one mistakes them for the team's checklist.
