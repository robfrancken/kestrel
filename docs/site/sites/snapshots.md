# A branch site's snapshots

A [branch site](./branches.md) with its own database keeps snapshots of it, such as one after each seeding and one before a migration. Use them to put the branch's data back as it was, without seeding it again.

## Open the Snapshots tab

On the branch site's page, click **Logs, requests and details**, then the **Snapshots** tab. It lists the snapshots of the branch's database, newest first, each with where it came from (**Taken by you**, **After seeding**, **Before migrating** or **For a review step**), when, and its size.

<DocsScreenshot name="sites-snapshots" alt="The site page of feature-x, shop's branch site, on its Snapshots tab: two snapshots of its database, After seeding and Before the refunds migration, each with Restore… and Remove…" caption="A branch site's Snapshots tab" light-only />

Only branch sites have the tab, and only a branch with a database of its own has snapshots in it.

## Restore or remove one

- **Restore…** puts the snapshot back. It replaces the whole database, so stop the site first. The plan shows each step, and you type the snapshot's name to confirm.
- **Remove…** deletes the snapshot, also after you confirm.

[Reset database…](./branches.md#reset) uses the snapshot taken after seeding, while the migrations haven't changed since. [Snapshots](../database/snapshots.md) explains what a snapshot keeps, where, for how long, and what a restore replaces.
