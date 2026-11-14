# Dependencies

A Project's **Dependencies** page shows what its lockfiles install, and which of those packages have known vulnerabilities. It checks them on your computer, before anything is deployed. Open it with **Show the Project's dependencies** in the command palette, with the Project open.

It reads the same files as a server's backend and front-end, from the Project's folder:

- Composer's `vendor/composer/installed.json` or `composer.lock`;
- `package-lock.json`, `pnpm-lock.yaml` and `yarn.lock`;
- the Python, Ruby, Go and Rust lockfiles.

It never reads `.env`, `.npmrc` or `auth.json`.

- **The findings:** the same severities, fixes and **Ignore…** as a server's [Security](./security.md) tab. A fix here is always an update in your Project: change the version, test it, then deploy.
- **Installed packages:** every package, searchable with **Find a package**. Each says **No known vulnerabilities**, **Not checked (private)**, or **Not checked** while vulnerability data is off.
- **Scan now** reads the lockfiles again.

When your Project already has the fixed version but a server still runs an older release, that server's finding says **fixed in your Project**, with **Deploy…**.

Checking dependencies needs vulnerability data turned on: see [Vulnerability and end-of-life data](./data.md).
