# The recipe

{brand} works out how to run a site from its files (see [How detection works](./adding.md#how-detection-works)). A **recipe** says it for everyone on the team: the processes and their commands, the PHP and Node versions, the services, and how a branch is set up. It lives in the [project file](../guide/projects.md#the-project-file), `.<command>/project.json`, in its `sites` section, so it's committed with the code.

## The Recipe tab

A site's **Recipe** tab shows the recipe and edits it. Its first line says where it comes from:

- **The recipe in `.<command>/project.json`, shared with everyone who works on this project.**
- **No recipe yet. This one is suggested from the folder's files; nothing is written until you save it.**
- When the section isn't valid, which part and why. The site then runs with what was detected.

<DocsScreenshot name="sites-recipe" alt="shop’s Recipe tab: the recipe from its project.json waiting for approval, its processes web, vite and horizon, and its Runtimes, Services and Run branch, with Write project file" caption="A site’s Recipe tab" light-only />

The form has four parts:

- **Processes:** each detected process, which you can change or turn off (**Don't run** _process_, then **Restore**), and processes of the recipe's own, with **Add a process**. A command uses `{php}` for the site's PHP, `{pm}` for its package manager and `{port}` for its port. **Takes a port** and **Starts with the site** are per process. A recipe holds up to 16 processes.
- **Runtimes:** the PHP and Node versions the project asks for, overriding `composer.json` and `.nvmrc`, and the document root.
- **Services:** the compose file, and which of its services **Start all** starts. See [Services](./services.md).
- **Run branch:** a branch's database, its setup and build commands, and `.env` values for [branch sites](./branches.md). A `.env` key that looks like a secret, such as `MAIL_PASSWORD`, is refused.

**Write project file** writes the project file, keeping anything in it this version of {brand} doesn't know. {brand} never stages or commits it: that's yours to do. In a Project with no project file yet, it asks first: **Write the project file?** **Discard changes** puts the form back.

A command is a list of words, never a shell line: `&&`, pipes and redirections don't work in it.

### Suggested from

With no recipe yet, the suggestion comes from what the project already uses, in this order: your own processes, `composer.json` (its `dev` and `setup` scripts), Herd's `herd.yml`, Lerd's `.lerd.yaml`, Laravel Sail, DDEV's `.ddev/config.yaml`, mise's `mise.toml`, asdf's `.tool-versions`, then detection. {brand} reads these files and runs none of them. **Suggested from** lists each one with what it filled, and what it skipped and why, such as a script that **needs a shell**, one that **downloads a package to run it**, or `php artisan pail`, because **the Laravel log shows already** in the [Logs tab](./running.md#logs).

## Your own processes

A process only you need, such as a queue worker with your own options, goes in the site's **Settings** tab instead: **Add a process**, with its **Name** and **Command**. It runs on this computer only, and isn't saved in the project file.

## Test users

A recipe can list the test users your app seeds, such as an administrator and a customer, so testers can open the site signed in as one in [{applet.review}](../review/review-window.md#sign-in-as-a-test-user). The project file never holds a password: instead, the team commits a command that prints a one-time login URL for a user. It has no form in the Recipe tab yet, so add it to the `sites` section by hand:

```json
"personas": {
  "list": [
    { "id": "admin", "label": "Admin", "detail": "Every permission" },
    { "id": "customer", "label": "Customer" }
  ],
  "login": ["{php}", "artisan", "dev:login", "{persona}"]
}
```

- `list` names up to 20 users. An `id` is lowercase letters, digits and dashes; `label` is what testers see.
- `login` is a command like a process's, with `{persona}` where the user's `id` goes. It runs in the site's folder, with its `.env`, and must print the URL on its first line, on the site's own address, within 30 seconds and 4 KiB.

For Laravel, a command only your local environment registers does it, such as:

```php
// routes/console.php: never registered in production.
if (app()->isLocal()) {
    Artisan::command('dev:login {persona}', function (string $persona) {
        $this->line(URL::temporarySignedRoute('dev.login', now()->addMinute(), ['persona' => $persona]));
    });
}
```

with a `dev.login` route, behind the `signed` middleware and also registered locally only, that signs in the seeded user for that persona and redirects home.

The login URL works like a password for a minute. {brand} hands it only to the review window that opens it: it never shows it, logs it or keeps it.

## Run a program?

Anyone who can change the repository can change the recipe. So before a site runs a command from it, or one of your own processes, {brand} asks: main's **Run a program?** box lists every command and the folder, with **Run** and **Cancel**. It asks at the next **Start** or **Restart**, once for that exact list, and again whenever one command changes. Until then, the **Recipe** tab shows **Approval needed**, with the commands it will ask about.

Commands {brand} built from detection never ask. A branch site runs its main site's recipe, from the main checkout's project file, never from the branch's, under the same approval. The [test users'](#test-users) login command is one of the listed commands, so the approval that starts the site lets testers sign in too.

## Limits

- **The Run a program? box says branch checkouts** even when it asks about the main site's own commands.
