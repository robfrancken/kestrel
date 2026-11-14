# Security

A server's **Security** tab shows what's known to be vulnerable on it, how it's set up, what's past its end of life and when its certificates expire. It reads; it never changes the server.

The four tiles at the top count the **Vulnerabilities** (critical, high, and how many can be fixed now), the **Hardening findings**, what's **Past end of life**, and the **Soonest certificate expiry**. Below them come the [hardening checks](./hardening.md), [end of life](./end-of-life.md) and the [certificates](./certificates.md).

## Turning it on

Vulnerabilities come from OSV.dev, and end-of-life dates from endoflife.date. Both are off until you turn them on. Until then, the tab's first card names both hosts and exactly what each would receive, with **Turn on vulnerability checks**. [Vulnerability and end-of-life data](./data.md) explains what is sent.

Hardening and certificates need nothing from outside: they work from the start.

## Scans

A scan reads what's installed on the server and checks it against the vulnerability data. It runs once a day, when a new release goes live, and when you press **Scan now**. The line under the tiles says when the last scan ran, how many packages it read, and how many of those are private.

A scan reads:

- **Server:** the operating system's packages, from dpkg or rpm.
- **Backend:** the live release's `vendor/composer/installed.json` (or else its `composer.lock`), and its Python, Ruby, Go and Rust lockfiles.
- **Front-end:** the live release's `package-lock.json`, `pnpm-lock.yaml` and `yarn.lock`.

It never reads `.env`, `.npmrc` or `auth.json`: they can hold tokens.

A **private** package is listed as **Not checked (private)** and never sent anywhere. Private packages are:

- a Composer package that doesn't come from packagist.org;
- an npm package from a registry other than npm's own;
- an OS package whose installed version doesn't come from the distribution's own archives (Ubuntu Pro and ESM count as Ubuntu's), such as one from a PPA or a company's apt repository;
- any name that matches the project file's `monitor.privatePackages`, such as `acme/*` or `@acme/*`.

## Vulnerabilities

The list shows the most severe first. **Show findings from** narrows it to **Server**, **Backend**, **Front-end** or **Project**. Click a finding for its details, the versions, where it was found and its references.

**How severity is decided**, the first that applies:

1. For an OS package, the distro's own rating. Ubuntu and Debian know what their backports fixed.
2. A CVSS 4.0 or 3.x score, worked out from the vector.
3. GitHub's rating.

When the distro and CVSS disagree, both show, for example "Ubuntu: medium · CVSS 9.8". A finding with no rating shows **Not rated** and never alerts. Several records about the same CVE are one finding.

### What the fix says

| The finding says                 | What it means                                                                          | What to do                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **fix … available**              | An update waiting on the server installs the fix.                                      | **See updates** opens the [Updates](./updates.md) tab. **Copy command** copies the line that installs it.       |
| **not fixed in the archive yet** | The distro hasn't shipped a fix.                                                       | Wait: it comes with the distro's next update.                                                                   |
| **Ubuntu Pro only**              | The fix ships only through Ubuntu Pro.                                                 | Attach Ubuntu Pro, or move to a newer release.                                                                  |
| **fixed in your Project**        | Your Project's lockfile already has a fixed version. The server runs an older release. | **Deploy…** opens {applet.deploy}'s deploy with the environment set. Nothing starts until you confirm it there. |
| **fixed in …**                   | A fixed version exists.                                                                | Update the package to that version or later in your Project, then deploy.                                       |
| **no fix yet**                   | No fixed version is known.                                                             | Keep an eye on it, or ignore it with a reason if it doesn't affect you.                                         |

A finding that goes away moves to **Fixed in the last 90 days**.

## Ignoring a finding

**Ignore…** asks **Why**, and optionally **Until** a date. An ignored finding leaves the counts and the alerts, and is listed under **Ignored** with its reason. **Stop ignoring** brings it back, and so does its end date.

- **Just for you:** kept on this computer.
- **For the team, in the project file:** when the server is linked to a Project, the ignore is written to the [project file](../guide/projects.md#the-project-file)'s `monitor` key, so it travels with the code:

```json
{
  "monitor": {
    "ignore": [
      {
        "id": "CVE-2026-1234",
        "package": "guzzlehttp/guzzle",
        "reason": "We never follow redirects",
        "until": "2027-03-31"
      }
    ],
    "privatePackages": ["acme/*", "@acme/*"]
  }
}
```

## Alerts

**Settings → {applet.monitor}** sets which findings alert. **OS packages: only when a fix can be installed** is on by default. **Alert on dev dependencies** is off.
