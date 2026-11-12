// Renders the package-manager manifests for a release (WP 3.4 item 5.3): the Homebrew cask, the winget manifests
// (schema 1.6) and the Scoop manifest, from the templates next to this file, and the AUR package (WP 5.21). Names
// come from brand.json; every URL and hash comes from the inputs. The release workflow runs it after a release is
// published:
//
//   node packaging/render.mjs --version 1.2.0 --sums SHA256SUMS.txt --out manifests [--owner o --repo r]
//     [--aur-package name]
//
// With --linux-appdata it renders the Linux desktop entry and AppStream metainfo instead (WP 5.21), which a Flatpak
// manifest installs; packaging/linux/README.md says what else a Flatpak needs:
//
//   node packaging/render.mjs --linux-appdata <dir> --version 1.2.0 [--date YYYY-MM-DD] [--notes notes.md]
//     [--owner o --repo r]
//
// The owner and repo default to SUITE_RELEASE_OWNER / SUITE_RELEASE_REPO, then the root package.json `repository`
// field, then the brand website, as in apps/desktop/electron-builder.config.mjs. The AUR package name defaults to
// SUITE_AUR_PACKAGE, then `<executable>-bin`.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { builderConfig, resolveRepository } from '../apps/desktop/electron-builder.config.mjs';
import { whatsNewExcerpt } from './release-notes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const template = (file) => readFileSync(path.join(here, file), 'utf8');

/** `sha256sum` output (`<hash>  <file>` or `<hash> *<file>`) as file name → lowercase hash. */
export function parseChecksums(text) {
  const checksums = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (match) checksums.set(match[2], match[1].toLowerCase());
  }
  return checksums;
}

/**
 * `value`, when it matches `pattern`. For what goes into the PKGBUILD, which makepkg runs as bash on users' machines:
 * nothing may leave its quotes.
 */
function pkgbuildValue(value, pattern, what) {
  if (!pattern.test(value)) throw new Error(`${what} can't go into the PKGBUILD: ${JSON.stringify(value)}`);
  return value;
}

function fill(text, values) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`Template placeholder {{${key}}} has no value`);
    return values[key];
  });
}

/**
 * @param {{ brand: { name: string, appId: string, executableName: string, dataFolder: string },
 *   version: string, owner: string, repo: string, checksums: Map<string, string>, licenseText: string,
 *   aurPackage?: string }} release
 * @returns {Record<string, string>} manifest path (relative to the output directory) → content
 */
export function renderManifests({ brand, version, owner, repo, checksums, licenseText, aurPackage }) {
  const exe = brand.executableName;
  const hashOf = (file) => {
    const hash = checksums.get(file);
    if (!hash) throw new Error(`No SHA-256 for ${file} in the release checksums`);
    return hash;
  };
  const repositoryUrl = `https://github.com/${owner}/${repo}`;
  const releaseBase = `${repositoryUrl}/releases/download`;
  const windowsInstaller = `${exe}-${version}-win.exe`;
  const values = {
    token: exe.toLowerCase(),
    version,
    name: brand.name,
    appId: brand.appId,
    executableName: exe,
    dataFolder: brand.dataFolder,
    homepage: repositoryUrl,
    repositoryUrl,
    releaseBase,
    sha256MacArm64: hashOf(`${exe}-${version}-mac-arm64.dmg`),
    sha256MacX64: hashOf(`${exe}-${version}-mac-x64.dmg`),
    windowsInstallerUrl: `${releaseBase}/v${version}/${windowsInstaller}`,
    sha256Windows: hashOf(windowsInstaller).toUpperCase(),
    sha256WindowsLower: hashOf(windowsInstaller),
    wingetId: `${owner}.${brand.name.replace(/[^A-Za-z0-9-]/g, '')}`,
  };
  const wingetDir = `winget/manifests/${values.wingetId[0].toLowerCase()}/${values.wingetId.replace('.', '/')}/${version}`;
  const scoop = fill(template('scoop/manifest.json.tmpl'), values);
  JSON.parse(scoop); // fails here, not in Scoop, if a value ever breaks the JSON
  const debAmd64 = `${exe}-${version}-linux-amd64.deb`;
  const debArm64 = `${exe}-${version}-linux-arm64.deb`;
  const pkgbuild = fill(template('aur/PKGBUILD.tmpl'), {
    aurPackage: pkgbuildValue(
      aurPackage ?? `${values.token}-bin`,
      /^[a-z0-9][a-z0-9@._+-]*$/,
      'The AUR package name',
    ),
    version: pkgbuildValue(
      version,
      /^\d+\.\d+\.\d+$/,
      'The version (stable releases only: pkgver has no hyphen)',
    ),
    repositoryUrl: `https://github.com/${pkgbuildValue(`${owner}/${repo}`, /^[\w.-]+\/[\w.-]+$/, 'The GitHub repository')}`,
    executableName: pkgbuildValue(exe, /^[\w.-]+$/, 'The executable name'),
    // electron-builder's deb installs into /opt/<product name>.
    installDir: `/opt/${pkgbuildValue(brand.name, /^[\w .-]+$/, 'The product name')}`,
    debAmd64,
    debArm64,
    debAmd64Url: `${releaseBase}/v${version}/${debAmd64}`,
    debArm64Url: `${releaseBase}/v${version}/${debArm64}`,
    sha256DebAmd64: hashOf(debAmd64),
    sha256DebArm64: hashOf(debArm64),
    sha256License: createHash('sha256').update(licenseText).digest('hex'),
  });
  return {
    'aur/PKGBUILD': pkgbuild,
    'aur/LICENSE': licenseText,
    [`homebrew/Casks/${values.token}.rb`]: fill(template('homebrew/cask.rb.tmpl'), values),
    [`${wingetDir}/${values.wingetId}.yaml`]: fill(template('winget/version.yaml.tmpl'), values),
    [`${wingetDir}/${values.wingetId}.installer.yaml`]: fill(template('winget/installer.yaml.tmpl'), values),
    [`${wingetDir}/${values.wingetId}.locale.en-US.yaml`]: fill(template('winget/locale.yaml.tmpl'), values),
    [`scoop/bucket/${exe}.json`]: scoop,
  };
}

const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const xml = (value) => String(value).replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);

/** A desktop entry's string value: one line, with `\` escaped as the Desktop Entry spec asks. */
function desktopValue(value, what) {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(value))
    throw new Error(`${what} can't go into the desktop entry: ${JSON.stringify(value)}`);
  return value.replaceAll('\\', '\\\\');
}

/** One screenshot per part of the app, from the docs' light-theme shots in the tagged repository. */
const SCREENSHOTS = [
  { file: 'home', caption: (brand) => `${brand.name}: every tool, one click away` },
  ...[
    ['database', 'query-results'],
    ['code', 'code-run'],
    ['sites', 'sites-overview'],
    ['deploy', 'deploy-plan'],
    ['review', 'review-session'],
  ].map(([id, file]) => ({
    file,
    caption: (brand) => `${brand.applets[id].name}: ${brand.applets[id].descriptor}`,
  })),
];

/**
 * The Linux desktop entry and AppStream metainfo, named after brand.json's appId (the Flatpak id). The MIME types
 * are the ones electron-builder registers (its fileAssociations and protocols), so the two never drift apart.
 *
 * @param {{ brand: { name: string, appId: string, executableName: string, website: string,
 *   applets: Record<string, { name: string, descriptor: string }> }, version: string, date: string, owner: string,
 *   repo: string, notes?: string }} release
 * @returns {Record<string, string>} file path (relative to the output directory) → content
 */
export function renderLinuxAppData({ brand, version, date, owner, repo, notes }) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version))
    throw new Error(`Not a version: ${JSON.stringify(version)}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Not a date: ${JSON.stringify(date)}`);
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) throw new Error('Not a GitHub repository');
  if (!/^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)+$/.test(brand.appId))
    throw new Error('Not an app id: brand.json appId');
  const config = builderConfig(brand);
  const mimeTypes = [
    ...new Set([
      ...config.fileAssociations.flatMap((association) => association.mimeType ?? []),
      ...config.protocols.flatMap((protocol) =>
        protocol.schemes.map((scheme) => `x-scheme-handler/${scheme}`),
      ),
    ]),
  ];
  const summary = 'Free desktop developer tools';
  const desktop = fill(template('linux/desktop.tmpl'), {
    name: desktopValue(brand.name, 'The product name'),
    genericName: 'Developer Tools',
    summary,
    executableName: desktopValue(brand.executableName, 'The executable name'),
    appId: brand.appId,
    mimeTypes: `${mimeTypes.map((type) => desktopValue(type, 'A MIME type')).join(';')};`,
  });
  const repositoryUrl = `https://github.com/${owner}/${repo}`;
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/v${version}/docs/site/public/screenshots`;
  const screenshots = SCREENSHOTS.map(
    ({ file, caption }, index) =>
      `    <screenshot${index === 0 ? ' type="default"' : ''}>\n` +
      `      <image>${xml(`${raw}/${file}-light.png`)}</image>\n` +
      `      <caption>${xml(caption(brand))}</caption>\n` +
      '    </screenshot>',
  ).join('\n');
  const appletItems = Object.values(brand.applets)
    .map((applet) => `      <li>${xml(`${applet.name}: ${applet.descriptor}`)}</li>`)
    .join('\n');
  const excerpt = notes ? whatsNewExcerpt(notes) : null;
  const releaseDescription = excerpt
    ? [
        '      <description>',
        '        <ul>',
        ...excerpt
          .trim()
          .split('\n')
          .map((line) => `          <li>${xml(line.replace(/^- /, ''))}</li>`),
        '        </ul>',
        '      </description>',
      ].join('\n')
    : '';
  const metainfo = fill(template('linux/metainfo.xml.tmpl'), {
    appId: xml(brand.appId),
    name: xml(brand.name),
    summary: xml(summary),
    developerId: xml(`io.github.${owner.toLowerCase()}`),
    owner: xml(owner),
    appletItems,
    homepage: xml(brand.website),
    repositoryUrl: xml(repositoryUrl),
    executableName: xml(brand.executableName),
    screenshots,
    version: xml(version),
    date: xml(date),
    releaseUrl: xml(`${repositoryUrl}/releases/tag/v${version}`),
    releaseDescription,
  }).replace(/\n\n(\s*<\/release>)/, '\n$1');
  return {
    [`linux/${brand.appId}.desktop`]: desktop,
    [`linux/${brand.appId}.metainfo.xml`]: metainfo,
  };
}

export function writeManifests(manifests, outDir) {
  for (const [file, content] of Object.entries(manifests)) {
    mkdirSync(path.dirname(path.join(outDir, file)), { recursive: true });
    writeFileSync(path.join(outDir, file), content);
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      sums: { type: 'string' },
      out: { type: 'string' },
      owner: { type: 'string' },
      repo: { type: 'string' },
      'aur-package': { type: 'string' },
      'linux-appdata': { type: 'string' },
      date: { type: 'string' },
      notes: { type: 'string' },
    },
  });
  if (values['linux-appdata']) {
    if (!values.version)
      throw new Error(
        'Usage: render.mjs --linux-appdata <dir> --version <x.y.z> [--date YYYY-MM-DD] [--notes notes.md] [--owner o --repo r]',
      );
  } else if (!values.version || !values.sums || !values.out)
    throw new Error(
      'Usage: render.mjs --version <x.y.z> --sums <SHA256SUMS.txt> --out <dir> [--owner o --repo r] [--aur-package name]',
    );
  const root = path.join(here, '..');
  const brand = JSON.parse(readFileSync(path.join(root, 'packages/brand/brand.json'), 'utf8'));
  const repository = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).repository;
  const fromEnv =
    process.env.SUITE_RELEASE_OWNER && process.env.SUITE_RELEASE_REPO
      ? { owner: process.env.SUITE_RELEASE_OWNER, repo: process.env.SUITE_RELEASE_REPO }
      : null;
  const fromFlags = values.owner && values.repo ? { owner: values.owner, repo: values.repo } : null;
  const target = fromFlags ?? fromEnv ?? resolveRepository(repository) ?? resolveRepository(brand.website);
  if (!target) throw new Error('No GitHub repository: pass --owner and --repo');
  if (values['linux-appdata']) {
    const files = renderLinuxAppData({
      brand,
      version: values.version.replace(/^v/, ''),
      date: values.date ?? new Date().toISOString().slice(0, 10),
      ...target,
      notes: values.notes ? readFileSync(values.notes, 'utf8') : undefined,
    });
    writeManifests(files, values['linux-appdata']);
    for (const file of Object.keys(files)) console.log(path.join(values['linux-appdata'], file));
    return;
  }
  const manifests = renderManifests({
    brand,
    version: values.version.replace(/^v/, ''),
    ...target,
    checksums: parseChecksums(readFileSync(values.sums, 'utf8')),
    licenseText: readFileSync(path.join(root, 'LICENSE'), 'utf8'),
    aurPackage: values['aur-package'] || process.env.SUITE_AUR_PACKAGE || undefined,
  });
  writeManifests(manifests, values.out);
  for (const file of Object.keys(manifests)) console.log(path.join(values.out, file));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
