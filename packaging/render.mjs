// Renders the package-manager manifests for a release (WP 3.4 item 5.3): the Homebrew cask, the winget manifests
// (schema 1.6) and the Scoop manifest, from the templates next to this file, and the AUR package (WP 5.21). Names
// come from brand.json; every URL and hash comes from the inputs. The release workflow runs it after a release is
// published:
//
//   node packaging/render.mjs --version 1.2.0 --sums SHA256SUMS.txt --out manifests [--owner o --repo r]
//     [--aur-package name]
//
// The owner and repo default to SUITE_RELEASE_OWNER / SUITE_RELEASE_REPO, then the root package.json `repository`
// field, then the brand website, as in apps/desktop/electron-builder.config.mjs. The AUR package name defaults to
// SUITE_AUR_PACKAGE, then `<executable>-bin`.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { resolveRepository } from '../apps/desktop/electron-builder.config.mjs';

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
    },
  });
  if (!values.version || !values.sums || !values.out)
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
