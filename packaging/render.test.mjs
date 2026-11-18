// Run with `node --test packaging/render.test.mjs`. UPDATE_FIXTURES=1 rewrites packaging/fixtures/expected/.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseChecksums, renderLinuxAppData, renderManifests, writeManifests } from './render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const expectedDir = path.join(here, 'fixtures', 'expected');

const brand = {
  name: 'Acme Tools',
  appId: 'dev.acme.tools',
  executableName: 'acme-tools',
  dataFolder: 'acme-tools',
  website: 'https://acme.example',
};
const sums = `${'a'.repeat(64)}  acme-tools-1.2.0-mac-arm64.dmg
${'b'.repeat(64)}  acme-tools-1.2.0-mac-x64.dmg
${'c'.repeat(64)} *acme-tools-1.2.0-win.exe
${'d'.repeat(64)}  acme-tools-1.2.0-linux-x86_64.AppImage
${'e'.repeat(64)}  acme-tools-1.2.0-linux-amd64.deb
${'f'.repeat(64)}  acme-tools-1.2.0-linux-arm64.deb
`;
const licenseText = 'MIT License\n\nCopyright (c) Acme Tools contributors\n';
const release = {
  brand,
  version: '1.2.0',
  owner: 'acme',
  repo: 'tools',
  checksums: parseChecksums(sums),
  licenseText,
};
const manifests = renderManifests(release);

const linuxBrand = {
  ...brand,
  appId: 'dev.acme.Tools',
  applets: {
    database: { name: 'Ledger', descriptor: 'Databases' },
    code: { name: 'Sketch', descriptor: 'Run code' },
    sites: { name: 'Harbor', descriptor: 'Local sites' },
    deploy: { name: 'Launch', descriptor: 'Servers & deploys' },
    review: { name: 'Gate', descriptor: 'Test & approve' },
  },
};
const notes = `## Features

- **sites:** Branch sites get their own address (#12)
- Plans show <every> migration & its risk

## Other changes

- docs: a typo
`;
const linuxRelease = {
  brand: linuxBrand,
  version: '1.2.0',
  date: '2026-11-13',
  owner: 'acme',
  repo: 'tools',
  notes,
};
const linuxAppData = renderLinuxAppData(linuxRelease);
const DESKTOP = 'linux/dev.acme.Tools.desktop';
const METAINFO = 'linux/dev.acme.Tools.metainfo.xml';

const BASE = 'https://github.com/acme/tools/releases/download/v1.2.0';
const WINGET_ID = 'acme.AcmeTools';

describe('parseChecksums', () => {
  it('reads sha256sum output, text and binary mode', () => {
    const checksums = parseChecksums(sums);
    assert.equal(checksums.get('acme-tools-1.2.0-mac-arm64.dmg'), 'a'.repeat(64));
    assert.equal(checksums.get('acme-tools-1.2.0-win.exe'), 'c'.repeat(64));
  });
});

describe('renderManifests', () => {
  it('writes a cask, three winget files, a Scoop manifest and the AUR package, named from the brand', () => {
    assert.deepEqual(Object.keys(manifests).sort(), [
      'aur/LICENSE',
      'aur/PKGBUILD',
      'homebrew/Casks/acme-tools.rb',
      'scoop/bucket/acme-tools.json',
      `winget/manifests/a/acme/AcmeTools/1.2.0/${WINGET_ID}.installer.yaml`,
      `winget/manifests/a/acme/AcmeTools/1.2.0/${WINGET_ID}.locale.en-US.yaml`,
      `winget/manifests/a/acme/AcmeTools/1.2.0/${WINGET_ID}.yaml`,
    ]);
  });

  describe('Homebrew cask', () => {
    const cask = manifests['homebrew/Casks/acme-tools.rb'];

    it('has arm64 and intel hashes and the DMG URL for each', () => {
      assert.match(cask, /^cask "acme-tools" do$/m);
      assert.match(cask, /arch arm: "arm64", intel: "x64"/);
      assert.match(cask, new RegExp(`sha256 arm:\\s+"${'a'.repeat(64)}",\\s+intel: "${'b'.repeat(64)}"`));
      assert.match(cask, /version "1\.2\.0"/);
      assert.match(
        cask,
        /url "https:\/\/github\.com\/acme\/tools\/releases\/download\/v#\{version\}\/acme-tools-#\{version\}-mac-#\{arch\}\.dmg"/,
      );
      assert.match(cask, /app "Acme Tools\.app"/);
    });

    it('has livecheck and zap stanzas for the data folder', () => {
      assert.match(cask, /livecheck do\n\s+url :url\n\s+strategy :github_latest\n\s+end/);
      assert.match(cask, /zap trash: \[/);
      assert.match(cask, /"~\/Library\/Application Support\/acme-tools"/);
      assert.match(cask, /"~\/Library\/Preferences\/dev\.acme\.tools\.plist"/);
    });
  });

  describe('winget', () => {
    const dir = 'winget/manifests/a/acme/AcmeTools/1.2.0';
    const version = manifests[`${dir}/${WINGET_ID}.yaml`];
    const installer = manifests[`${dir}/${WINGET_ID}.installer.yaml`];
    const locale = manifests[`${dir}/${WINGET_ID}.locale.en-US.yaml`];

    it('cross-references one identifier, version and schema in all three files', () => {
      for (const file of [version, installer, locale]) {
        assert.match(file, new RegExp(`^PackageIdentifier: ${WINGET_ID}$`, 'm'));
        assert.match(file, /^PackageVersion: 1\.2\.0$/m);
        assert.match(file, /^ManifestVersion: 1\.6\.0$/m);
        assert.match(
          file,
          /# yaml-language-server: \$schema=https:\/\/aka\.ms\/winget-manifest\.\w+(\.\w+-\w+)?\.1\.6\.0\.schema\.json/,
        );
      }
      assert.match(version, /^ManifestType: version$/m);
      assert.match(version, /^DefaultLocale: en-US$/m);
      assert.match(installer, /^ManifestType: installer$/m);
      assert.match(locale, /^ManifestType: defaultLocale$/m);
    });

    it('installs the one NSIS installer, per user, on x64 and arm64', () => {
      assert.match(installer, /^InstallerType: nullsoft$/m);
      assert.match(installer, /^Scope: user$/m);
      for (const arch of ['x64', 'arm64']) {
        assert.match(
          installer,
          new RegExp(
            `- Architecture: ${arch}\\n\\s+InstallerUrl: ${BASE}/acme-tools-1\\.2\\.0-win\\.exe\\n\\s+InstallerSha256: ${'C'.repeat(64)}`,
          ),
        );
      }
      assert.match(installer, /FileExtensions:\n(\s+- (db|db3|sqlite|sqlite3)\n){4}/);
    });

    it('names the package and links the release notes in the locale file', () => {
      assert.match(locale, /^PackageName: Acme Tools$/m);
      assert.match(locale, /^Publisher: Acme Tools contributors$/m);
      assert.match(locale, /^License: MIT$/m);
      assert.match(locale, /^ReleaseNotesUrl: https:\/\/github\.com\/acme\/tools\/releases\/tag\/v1\.2\.0$/m);
    });
  });

  describe('Scoop', () => {
    const scoop = JSON.parse(manifests['scoop/bucket/acme-tools.json']);

    it('has both architectures with URLs and hashes from the release', () => {
      assert.equal(scoop.version, '1.2.0');
      assert.equal(scoop.license, 'MIT');
      assert.deepEqual(scoop.architecture['64bit'].url, `${BASE}/acme-tools-1.2.0-win.exe#/dl.7z`);
      assert.deepEqual(scoop.architecture['64bit'].hash, 'c'.repeat(64));
      assert.deepEqual(scoop.architecture.arm64.url, `${BASE}/acme-tools-1.2.0-win.exe#/dl.7z`);
      assert.match(scoop.architecture['64bit'].installer.script.join('\n'), /app-64\.7z/);
      assert.match(scoop.architecture.arm64.installer.script.join('\n'), /app-arm64\.7z/);
      assert.deepEqual(scoop.shortcuts, [['acme-tools.exe', 'Acme Tools']]);
    });

    it('has checkver and autoupdate against the GitHub releases', () => {
      assert.deepEqual(scoop.checkver, { github: 'https://github.com/acme/tools' });
      assert.equal(
        scoop.autoupdate.architecture['64bit'].url,
        'https://github.com/acme/tools/releases/download/v$version/acme-tools-$version-win.exe#/dl.7z',
      );
      assert.deepEqual(scoop.autoupdate.hash, { url: '$baseurl/SHA256SUMS.txt' });
    });
  });

  describe('AUR', () => {
    const pkgbuild = manifests['aur/PKGBUILD'];
    const renderPkgbuild = (overrides) => renderManifests({ ...release, ...overrides })['aur/PKGBUILD'];

    it('names the package from the brand, or from aurPackage', () => {
      assert.match(pkgbuild, /^pkgname='acme-tools-bin'$/m);
      assert.match(
        renderPkgbuild({ aurPackage: 'acme-tools-desktop-bin' }),
        /^pkgname='acme-tools-desktop-bin'$/m,
      );
    });

    it('repackages the release deb for each architecture, with its SHA-256', () => {
      assert.match(pkgbuild, /^pkgver='1\.2\.0'$/m);
      assert.match(pkgbuild, /^pkgrel=1$/m);
      assert.match(pkgbuild, /^arch=\('x86_64' 'aarch64'\)$/m);
      assert.match(pkgbuild, /^license=\('MIT'\)$/m);
      assert.ok(
        pkgbuild.includes(
          `source_x86_64=('acme-tools-1.2.0-linux-amd64.deb::${BASE}/acme-tools-1.2.0-linux-amd64.deb')`,
        ),
      );
      assert.ok(
        pkgbuild.includes(
          `source_aarch64=('acme-tools-1.2.0-linux-arm64.deb::${BASE}/acme-tools-1.2.0-linux-arm64.deb')`,
        ),
      );
      assert.ok(pkgbuild.includes(`sha256sums_x86_64=('${'e'.repeat(64)}')`));
      assert.ok(pkgbuild.includes(`sha256sums_aarch64=('${'f'.repeat(64)}')`));
    });

    it('ships the licence, with its SHA-256', () => {
      assert.equal(manifests['aur/LICENSE'], licenseText);
      assert.match(pkgbuild, /^source=\('LICENSE'\)$/m);
      const hash = createHash('sha256').update(licenseText).digest('hex');
      assert.ok(pkgbuild.includes(`sha256sums=('${hash}')`));
      assert.match(pkgbuild, /install -Dm644 LICENSE "\$pkgdir\/usr\/share\/licenses\/\$pkgname\/LICENSE"/);
    });

    it('marks the install as pacman’s, so the app never checks for updates, and puts the command on the PATH', () => {
      // electron-builder's deb installs into /opt/<product name>.
      assert.ok(pkgbuild.includes(`local app="$pkgdir"'/opt/Acme Tools'`));
      assert.ok(pkgbuild.includes(`printf 'pacman\\n' >"$app/resources/package-type"`));
      assert.ok(pkgbuild.includes(`ln -s '/opt/Acme Tools/acme-tools' "$pkgdir/usr/bin/acme-tools"`));
      assert.match(pkgbuild, /^conflicts=\('acme-tools'\)$/m);
    });

    it('refuses a prerelease: pacman’s pkgver can’t hold a hyphen', () => {
      const beta = '1.2.0-beta.1';
      assert.throws(
        () =>
          renderManifests({
            ...release,
            version: beta,
            checksums: parseChecksums(sums.replaceAll('1.2.0', beta)),
          }),
        /stable releases only.*1\.2\.0-beta\.1/,
      );
    });

    it('refuses a deb without a SHA-256', () => {
      const partial = new Map(release.checksums);
      partial.delete('acme-tools-1.2.0-linux-arm64.deb');
      assert.throws(
        () => renderManifests({ ...release, checksums: partial }),
        /acme-tools-1\.2\.0-linux-arm64\.deb/,
      );
    });

    it('refuses a value that would break out of the PKGBUILD’s quotes', () => {
      for (const aurPackage of ['Acme-tools-bin', 'acme tools-bin', "acme'-bin", '-acme-bin'])
        assert.throws(() => renderPkgbuild({ aurPackage }), /AUR package name/, aurPackage);
      assert.throws(() => renderPkgbuild({ owner: "acme'; rm -rf ~" }), /GitHub repository/);
      assert.throws(() => renderPkgbuild({ brand: { ...brand, name: "Acme's Tools" } }), /product name/);
      assert.throws(
        () =>
          renderPkgbuild({
            brand: { ...brand, executableName: 'acme$tools' },
            aurPackage: 'acme-tools-bin',
            checksums: parseChecksums(sums.replaceAll('acme-tools-', 'acme$tools-')),
          }),
        /executable name/,
      );
    });
  });

  it('fails naming the artifact when a checksum is missing', () => {
    const partial = new Map(release.checksums);
    partial.delete('acme-tools-1.2.0-mac-x64.dmg');
    assert.throws(
      () => renderManifests({ ...release, checksums: partial }),
      /acme-tools-1\.2\.0-mac-x64\.dmg/,
    );
  });

  it('matches the reviewed fixtures, with the Linux desktop entry and metainfo', () => {
    const rendered = { ...manifests, ...linuxAppData };
    if (process.env.UPDATE_FIXTURES === '1') {
      rmSync(expectedDir, { recursive: true, force: true });
      writeManifests(rendered, expectedDir);
    }
    for (const [file, content] of Object.entries(rendered))
      assert.equal(content, readFileSync(path.join(expectedDir, file), 'utf8'), file);
  });

  it('writes every manifest under the output directory', () => {
    const out = mkdtempSync(path.join(tmpdir(), 'suite-manifests-'));
    try {
      writeManifests(manifests, out);
      assert.equal(
        readFileSync(path.join(out, 'homebrew/Casks/acme-tools.rb'), 'utf8'),
        manifests['homebrew/Casks/acme-tools.rb'],
      );
      assert.equal(readdirSync(path.join(out, 'winget/manifests/a/acme/AcmeTools/1.2.0')).length, 3);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe('renderLinuxAppData', () => {
  const desktop = linuxAppData[DESKTOP];
  const metainfo = linuxAppData[METAINFO];
  const entry = (key) =>
    desktop
      .split('\n')
      .find((line) => line.startsWith(`${key}=`))
      ?.slice(key.length + 1);

  it('names both files after the app id', () => {
    assert.deepEqual(Object.keys(linuxAppData).sort(), [DESKTOP, METAINFO]);
  });

  it('starts the app from its desktop entry, under its own icon and window class', () => {
    assert.equal(entry('Name'), 'Acme Tools');
    assert.equal(entry('Exec'), 'acme-tools %U');
    assert.equal(entry('Icon'), 'dev.acme.Tools');
    assert.equal(entry('StartupWMClass'), 'acme-tools');
    assert.equal(entry('Categories'), 'Development;Database;');
  });

  it('opens the files and links electron-builder registers', () => {
    assert.equal(entry('MimeType'), 'application/vnd.sqlite3;x-scheme-handler/acme-tools;');
  });

  it('describes the app for software centres', () => {
    assert.match(metainfo, /<id>dev\.acme\.Tools<\/id>/);
    assert.match(metainfo, /<launchable type="desktop-id">dev\.acme\.Tools\.desktop<\/launchable>/);
    assert.match(metainfo, /<metadata_license>CC0-1\.0<\/metadata_license>/);
    assert.match(metainfo, /<project_license>MIT<\/project_license>/);
    assert.match(metainfo, /<developer id="io\.github\.acme">/);
    assert.match(metainfo, /<url type="homepage">https:\/\/acme\.example<\/url>/);
    assert.match(metainfo, /<url type="bugtracker">https:\/\/github\.com\/acme\/tools\/issues<\/url>/);
    assert.match(metainfo, /<url type="vcs-browser">https:\/\/github\.com\/acme\/tools<\/url>/);
    assert.match(metainfo, /<content_rating type="oars-1\.1"\/>/);
    assert.match(metainfo, /<li>Harbor: Local sites<\/li>/);
  });

  it('shows screenshots from the tagged repository, by absolute URL', () => {
    const images = [...metainfo.matchAll(/<image>([^<]+)<\/image>/g)].map((match) => match[1]);
    assert.equal(images.length, 6);
    for (const image of images)
      assert.match(
        image,
        /^https:\/\/raw\.githubusercontent\.com\/acme\/tools\/v1\.2\.0\/docs\/site\/public\/screenshots\/[a-z-]+-light\.png$/,
      );
    assert.match(metainfo, /<screenshot type="default">/);
  });

  it('lists the release with its features and fixes, escaped', () => {
    assert.match(metainfo, /<release version="1\.2\.0" date="2026-11-13">/);
    assert.match(metainfo, /<li>Branch sites get their own address<\/li>/);
    assert.match(metainfo, /<li>Plans show &lt;every&gt; migration &amp; its risk<\/li>/);
    assert.doesNotMatch(metainfo, /a typo/);
    assert.doesNotMatch(
      renderLinuxAppData({ ...linuxRelease, notes: undefined })[METAINFO],
      /<description>\s*<ul>\s*<li>Branch/,
    );
  });

  it('escapes every brand value in the XML', () => {
    const odd = renderLinuxAppData({ ...linuxRelease, brand: { ...linuxBrand, name: 'A & <B>' } })[METAINFO];
    assert.match(odd, /<name>A &amp; &lt;B&gt;<\/name>/);
    assert.doesNotMatch(odd, /<B>/);
  });

  it('refuses values that would break either file', () => {
    assert.throws(() =>
      renderLinuxAppData({ ...linuxRelease, brand: { ...linuxBrand, name: 'A\nExec=evil' } }),
    );
    assert.throws(() => renderLinuxAppData({ ...linuxRelease, version: '1.2.0"/>' }));
    assert.throws(() => renderLinuxAppData({ ...linuxRelease, date: 'today' }));
    assert.throws(() => renderLinuxAppData({ ...linuxRelease, owner: 'a/b' }));
    assert.throws(() =>
      renderLinuxAppData({ ...linuxRelease, brand: { ...linuxBrand, appId: 'not an id' } }),
    );
  });
});
