# PHP and Node

{applet.sites} runs each site with a PHP or Node.js already on your computer. It doesn't install one.

## Which PHP runs

When {brand} starts, it looks for PHP on your `PATH`, then where the usual installers put it:

- **macOS:** Laravel Herd, Homebrew (including its `php@8.x` versions), MacPorts, and `/usr/bin/php`.
- **Windows:** Laravel Herd, Scoop, Laragon and XAMPP.
- **Linux:** `/usr/bin/php`, your distribution's versioned names such as `php8.3`, and `/usr/local/bin/php`.

To learn each one's version, it runs it once with `php -r 'echo PHP_VERSION;'`, and nothing else. It looks only once while it runs: restart {brand} to find a PHP you've installed since.

A site's **PHP** is **Automatic** to begin with: the newest PHP found that matches the version the project's `composer.json` asks for in `require.php`, such as `^8.3`. When none matches, the closest one runs, and the **Checks** warn, such as **PHP 8.2.20 doesn't match ^8.3**. The site's header shows which one it uses and where it came from, such as **PHP 8.4.3 (Herd)**.

A `php` script that runs PHP in a container, such as Laravel Sail, Lerd or a Docker wrapper, is listed but can't be chosen: {applet.sites} serves a site from your computer itself. If it's the only PHP you have, the site says **The only PHP found runs in a container, which can't serve here.** With no PHP at all, it says **No PHP that can serve this site was found. Install PHP, or choose a PHP binary in Settings.**

## Choose a PHP binary

To run a site with another PHP, open its **Settings** tab and choose one under **PHP**: each one {brand} found is listed with its version, where it came from and its path. The change applies the next time the site starts or restarts.

For a PHP {brand} didn't find, click **Choose a PHP binary…** and pick the program. The list keeps it, by its path, and the header calls it **Picked**.

### Run a program?

The first time you choose a PHP binary {brand} didn't find itself, it asks before running it: a **Run a program?** box names the program, with **Run** and **Cancel**. **Cancel** is the default, and leaves the site's PHP as it was.

{brand} asks because it's about to run a program you picked, rather than one it found where PHP is installed. **Run** is remembered for that path, so it doesn't ask again for it, even when an upgrade changes the program the path points to. The same approval covers the **PHP binary** in **Settings → {applet.code}**, and the other way round.

After **Run**, {brand} runs the program to read its version. If it doesn't answer as PHP does, the site keeps its PHP, and {brand} says why, such as that the program doesn't run.

## Which Node runs

{brand} looks for Node.js on your `PATH`, then in mise, nvm, fnm and Volta, and in Homebrew on macOS, Program Files, nvm-windows and Scoop on Windows, or `/usr/local/bin` and `/usr/bin` on Linux.

A site uses the newest Node.js that matches the version the project asks for, in `.nvmrc`, `.node-version` or `engines.node` in `package.json`. When none matches, the closest one runs and the **Checks** warn. You can't choose another one for a site yet.

The package manager is the project's own, from its lock file: pnpm, Yarn, Bun or npm. It must be installed; if it isn't, the site doesn't start and says **The package manager wasn't found.**
