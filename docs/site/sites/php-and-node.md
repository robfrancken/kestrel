# PHP and Node

{applet.sites} runs each site with a PHP or Node.js already on your computer, or with one {brand} downloads when you ask: see [Managed runtimes](#managed-runtimes). It never changes the ones you installed.

## Which PHP runs

When {brand} starts, it looks for PHP on your `PATH`, then where the usual installers put it:

- **macOS:** Laravel Herd, Homebrew (including its `php@8.x` versions), MacPorts, and `/usr/bin/php`.
- **Windows:** Laravel Herd, Scoop, Laragon and XAMPP.
- **Linux:** `/usr/bin/php`, your distribution's versioned names such as `php8.3`, and `/usr/local/bin/php`.

To learn each one's version, it runs it once with `php -r 'echo PHP_VERSION;'`, and nothing else. It looks only once while it runs: restart {brand} to find a PHP you've installed since.

A site's **PHP** is **Automatic** to begin with: the newest PHP found that matches the version the project's `composer.json` asks for in `require.php`, such as `^8.3`. When none matches, the closest one runs, and the **Checks** warn, such as **PHP 8.2.20 doesn't match ^8.3**. The line at the bottom of the site's page shows which one it uses and where it came from, such as **PHP 8.4.3 (Herd)**.

A `php` script that runs PHP in a container, such as Laravel Sail, Lerd or a Docker wrapper, is listed but can't be chosen: {applet.sites} serves a site from your computer itself. If it's the only PHP you have, the site says **The only PHP found runs in a container, which can't serve here.** With no PHP at all, it says **No PHP that can serve this site was found. Install PHP, or choose a PHP binary in Settings.**

## Choose a PHP binary

To run a site with another PHP, open its **Settings** tab and choose one under **PHP**: each one {brand} found is listed with its version, where it came from and its path. The change applies the next time the site starts or restarts.

For a PHP {brand} didn't find, click **Choose a PHP binary…** and pick the program. **Get PHP…**, beside it, opens [Runtimes](#managed-runtimes). The list keeps it, by its path, and the header calls it **Picked**.

### Run a program?

The first time you choose a PHP binary {brand} didn't find itself, it asks before running it: a **Run a program?** box names the program, with **Run** and **Cancel**. **Cancel** is the default, and leaves the site's PHP as it was.

{brand} asks because it's about to run a program you picked, rather than one it found where PHP is installed. **Run** is remembered for that path, so it doesn't ask again for it, even when an upgrade changes the program the path points to. The same approval covers the **PHP binary** in **Settings → {applet.code}**, and the other way round.

After **Run**, {brand} runs the program to read its version. If it doesn't answer as PHP does, the site keeps its PHP, and {brand} says why, such as that the program doesn't run.

## Which Node runs

{brand} looks for Node.js on your `PATH`, then in mise, nvm, fnm and Volta, and in Homebrew on macOS, Program Files, nvm-windows and Scoop on Windows, or `/usr/local/bin` and `/usr/bin` on Linux.

A site uses the newest Node.js that matches the version the project asks for, in `.nvmrc`, `.node-version` or `engines.node` in `package.json`. When none matches, the closest one runs and the **Checks** warn. You can't choose another one for a site yet.

The package manager is the project's own, from its lock file: pnpm, Yarn, Bun or npm. It must be installed; if it isn't, the site doesn't start and says **The package manager wasn't found.**

## Managed runtimes

When no PHP or Node.js on your computer suits a project, {brand} can download one for it. **Runtimes**, a button at the top of the sidebar, lists the builds it can install on this computer: PHP 8.2 to 8.5, Node.js 22 and 24, the runtimes of the [native services](./services.md#native-services), and `cloudflared` for [sharing](./sharing.md).

<DocsScreenshot name="sites-runtimes" alt="The Runtimes panel: PHP 8.4.23 installed, PHP 8.5.8 with its size, host and licence and Install, and Node.js 24.11.0 downloading" caption="Runtimes" light-only />

- **Install** first asks **Download** _name_**?**, with its size, the host it comes from and its licence. Nothing downloads before **Download**.
- {brand} checks each download against the exact size and SHA-256 it ships with, before anything is unpacked, and on Windows that Node.js and `cloudflared` are signed by their publishers. A download that doesn't match is deleted, and nothing is installed.
- It then tries the program once, as it does a PHP it finds. One that doesn't run on this computer is removed again, and the row says why, such as **It needs a library this computer doesn't have**.
- A runtime goes in {brand}'s own data folder, never in a system folder, and changes nothing else on your computer.
- **Update to** _version_ appears when a newer {brand} brings a newer build of the same line, such as 8.4.23 to 8.4.24. Sites on **Automatic** take it at their next start.
- **Delete download…** deletes it from this computer, after asking: sites set to that build can't start until you install it again. It's refused while a running site, service or code run uses it: the runtime says **In use**, and by what, such as **Used by shop**.

A downloaded PHP is listed first, as from **{brand}**, such as **PHP 8.4.23 ({brand})**, and a site on **Automatic** picks it the same way: when one you installed has the same version, the downloaded one wins, as {brand} checked it. A downloaded Node.js is listed after the ones you installed, and when one of yours has the same version, yours wins. {applet.code} can run scratchpads with a downloaded PHP too.

**From a site's checks.** When the site's PHP is **Automatic** and nothing on the computer suits `composer.json`, the PHP check offers **Get PHP** with the version it would install, such as **Get PHP 8.4.23**. The Node.js check does the same, **Get Node**. Each opens the same confirmation, for exactly that build.

PHP comes from [static-php-cli](https://static-php.dev)'s builds, and Node.js from [nodejs.org](https://nodejs.org). The hosts and sizes are part of {brand} itself: it never looks up a newest version on the internet.

### Limits {#managed-limits}

- **Windows PHP builds trail** the macOS and Linux ones by a few patch releases.
- **At most two downloads** run at once.
- **Free disk space** for the download and its unpacked size is needed first.
- **A download that stalls** for 60 seconds stops: try again.
