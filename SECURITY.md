# Security policy

{brand} handles database passwords, SSH keys and connections to production databases, so we take security reports seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through GitHub instead:

1. Open this repository's **Security** tab.
2. Click **Report a vulnerability**, or go straight to [the private report form](https://github.com/robfrancken/FreeTable/security/advisories/new).
3. Tell us what you found, how to reproduce it, and the version or commit you tested. Paste the output of **Settings → Privacy and diagnostics → Copy diagnostics** if it helps; secrets are removed from it.

Only the maintainers can see the report.

## What happens next

- We aim to acknowledge your report within **3 working days**.
- We aim to confirm whether it's a vulnerability, and how serious, within **10 working days**, and keep you updated until it's fixed.
- We fix it in private, release the fix, then publish a security advisory. We credit you unless you'd rather stay anonymous.
- Please give us a reasonable chance to release a fix before you talk about it publicly. We'll agree a date with you.

## Supported versions

| Version                        | Security fixes                   |
| ------------------------------ | -------------------------------- |
| The latest release             | Yes                              |
| Older releases                 | No: update to the latest release |
| Development builds from `main` | Best effort                      |

{brand} has no stable release yet. Until 1.0 ships, fixes land on `main` and in the next pre-release.

## What's in scope

Anything that could expose or misuse a user's data or credentials. For example:

- secrets (passwords, passphrases, keys) reaching the interface, logs, error messages or diagnostics;
- SQL running without the safety gate's checks, or a read-only connection writing;
- SSH host-key checks being bypassed;
- the app's window loading remote content, or escaping its sandbox;
- updates installing without their signature being verified.

Bugs in the database servers themselves, or in other software, belong with their own projects.
