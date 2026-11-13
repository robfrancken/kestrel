# Users and privileges

**Users & roles** lists a server's accounts and roles, and changes them: their attributes, the roles they belong to, and what they may do on each database, schema and table. Every change waits until you review its SQL and apply it.

## Open it

Choose **Users & roles** in the **Connection** menu, from the connection's right-click menu, or from the command palette. To see who may do what on one table or schema, right-click it in the object tree and choose **Privileges…**.

It works on PostgreSQL, MySQL and MariaDB.

<DocsScreenshot name="users" alt="The Users & roles tab on prod-eu with shop_app selected on its Privileges grid for the shop database and public schema, SELECT on everything in public staged as a grant, and Review changes showing one change" caption="Users & roles" light-only />

## Add or change an account

- **Add an account**, and **Add a role** in the **···** menu, add an account. **From a template…**, in the same menu, starts from a common one, such as **Read-only app user**, **Read/write app user** or **Migration user**.
- Select an account to change it:
  - **Attributes**: **Set password…**, **Rename account…** and **Drop account…**.
  - **Membership**: the roles it belongs to, with **Add role**.
  - **Settings**: its session settings (PostgreSQL only).
  - **Privileges**: a grid of objects and privileges. Click a cell, or press <kbd>Space</kbd>, to grant or revoke. A tick in brackets is granted through a role.

## Review and apply

Each account says what it is in a few words, such as "Account · signs in · superuser". Changes are staged, not run: **Review _n_ changes** appears at the top once there are some. Open it, or press <kbd>⌘S</kbd> / <kbd>Ctrl+S</kbd>, to see every statement, with passwords shown as `<password>`, then **Copy SQL** or **Apply**. Applying goes through the connection's [safe mode](./safety.md). On production, a revoke, a rename, a new password or a drop asks you to type the connection's name.

{brand} refuses a change that would lock you out of your own account, or drop an account that still owns objects, and a read-only connection can't change anything.
