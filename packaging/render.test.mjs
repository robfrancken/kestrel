// Run with `node --test packaging/render.test.mjs`. UPDATE_FIXTURES=1 rewrites packaging/fixtures/expected/.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseChecksums, renderManifests, writeManifests } from './render.mjs';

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
`;
const release = { brand, version: '1.2.0', owner: 'acme', repo: 'tools', checksums: parseChecksums(sums) };
const manifests = renderManifests(release);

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
  it('writes a cask, three winget files and a Scoop manifest, named from the brand', () => {
    assert.deepEqual(Object.keys(manifests).sort(), [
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

  it('fails naming the artifact when a checksum is missing', () => {
    const partial = new Map(release.checksums);
    partial.delete('acme-tools-1.2.0-mac-x64.dmg');
    assert.throws(
      () => renderManifests({ ...release, checksums: partial }),
      /acme-tools-1\.2\.0-mac-x64\.dmg/,
    );
  });

  it('matches the reviewed fixtures', () => {
    if (process.env.UPDATE_FIXTURES === '1') {
      rmSync(expectedDir, { recursive: true, force: true });
      writeManifests(manifests, expectedDir);
    }
    for (const [file, content] of Object.entries(manifests))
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
