# Uploading the code

By default the server fetches the commit it deploys from your repository, with its own [deploy key](./environment.md#the-deploy-key). When the server can't reach your Git host, or you'd rather it had no access to the repository, {brand} can upload the code from your computer instead.

## Turn it on

In the [Recipe tab](./recipe.md#the-recipe-tab), set **Code comes from** to **This machine uploads**, and save. In the project file it's `"source": "upload"` in the recipe:

```json
"deploy": {
  "recipe": {
    "strategy": "releases",
    "source": "upload",
    …
  }
}
```

<DocsScreenshot name="deploy-upload" alt="The Recipe tab of Staging with the Zero downtime strategy and Code comes from set to This machine uploads, with its note on what goes up" caption="The recipe, uploading the code" light-only />

Uploading needs the **Zero downtime** strategy: a [script](./recipe.md#script) deploy always fetches. [Push-to-deploy](./push-to-deploy.md) runs on GitHub, not your computer, so it refuses a recipe that uploads.

## What goes up

When you deploy, {brand} finds the branch, tag or commit in the Project folder's own repository, on your computer, and sends `git archive` of that commit to the new release folder, over the deploy's SSH connection.

- **Only committed files** go up, as they are in the commit. Changes you haven't committed, and files Git doesn't track, never do.
- **`.env` files**, and a committed `vendor/` folder, are left out: the server keeps its own `.env` in `shared/`, and the build makes `vendor/`.
- The commit's `.gitattributes` still apply, such as `export-ignore`.
- A release can be at most 256 MiB.

The [Run a program?](./recipe.md#run-a-program) box says **Uploads from** with the Project folder, where a fetch says **Fetches from**. Everything after the upload, the build, the plan and going live, is the same as for a fetched release.
