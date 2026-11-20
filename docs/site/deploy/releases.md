# Releases and rollback

A zero-downtime deploy leaves each release in its own folder on the server, so going back to an earlier one is a switch of the `current` link, not a new build. A [script](./recipe.md#script) keeps no releases: **The script strategy keeps no releases to roll back to.**

## Releases

The **Releases** tab lists **Releases on the server**, as the server reports them (**Refresh** reads them again). Each shows what it was deployed from, such as **main a1b2c3d**, who deployed it and when, and **ran 2 migrations** when it ran some. The live one is marked **Current**; one that was prepared but never went live says **never live**.

<DocsScreenshot name="deploy-releases" alt="The Releases tab of shop · Staging: Releases on the server with the Current one, deployed from develop by dev, two earlier ones by sam with Prepare rollback to this release, and History from every machine" caption="The Releases tab" light-only />

The server keeps the number of releases the recipe's **Releases kept on the server** says, and never removes the live one or the one before it. Older releases are deleted after each deploy, so you can only roll back to the ones kept.

## Roll back

Click **Roll back to this** beside an earlier release that was live once. It only prepares the plan: nothing changes until you approve it, and then every server in the environment rolls back. Migrations stay as they are. **Roll back…** in the toolbar's **···** menu, and **Show releases to roll back to** in the command palette, open this tab. A rollback works like a deploy, with its own plan: **Roll Production back to** the release, marked **Ready to switch back**, and **Roll back Production** to approve it, with the same [confirmation](./deploying.md#approve-and-go-live) as a deploy.

A rollback runs, on the server:

1. **Lock**.
2. **Switch**: points `current` at the earlier release.
3. **After switch**: the recipe's **After switch** commands, such as restarting the queue workers.
4. **Health check**, when the recipe has one.
5. **Unlock**.

It builds nothing, and runs no migrations. With [several Servers](./several-servers.md), it rolls every one back at once, each to its own release from that deploy, and **Roll back all** on a deploy that failed after its switch puts every Server back where it was before it.

**A rollback doesn't undo migrations**: if the release you leave ran some, the plan warns **The release being left ran migrations; rolling back the code doesn't undo them.** Roll the database back yourself if you need to, such as with a migration of its own.

## History

Under the releases, **History from every machine** lists every deploy and rollback recorded on the server, by anyone on the team, with who ran it and when. The **Activity** tab lists the deploys run from this computer, with their steps and logs; **Settings → {applet.deploy}** sets how many it keeps (see [Settings](../guide/settings.md#deploy)).

## On Home

[Home](../guide/home.md)'s {applet.deploy} row says how the Project's latest deploy from this computer went, such as **Last deployed to Staging** or **The last deploy to Staging failed**. Once that deploy has gone out, the row says how far its environment is behind its branch instead, such as **Staging is 2 commits behind** or **Staging is up to date**, counting from this computer's copy of the Project. When the last deploy failed or waits for your approval, a notice at the top of Home says so, and its button opens the deploy. Click the row to open {applet.deploy}.
