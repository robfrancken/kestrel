import { splitLines } from '#core/util/lines';
import type { FoundPackage } from './types';

// Monitor applet design §4.6 steps 1 and 2 (WP 16.10): go.mod's required modules, ecosystem `Go`, versions without
// their `v` as OSV writes them. A `replace` by another module is what builds, so it stands in; one by a folder is the
// project's own code, private. go.mod doesn't say which modules are test-only. A module's path starts with its host,
// so only one on a public code host goes to OSV: any other (`git.corp.acme.internal/…`) is private, as no host name
// may leave the computer (§4.15; security review).

/** Hosts whose modules are public: the code hosts, and the vanity hosts of widely used open-source modules. */
const PUBLIC_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'golang.org',
  'google.golang.org',
  'cloud.google.com',
  'gopkg.in',
  'go.uber.org',
  'go.opentelemetry.io',
  'go.etcd.io',
  'go.mongodb.org',
  'k8s.io',
  'sigs.k8s.io',
  'gorm.io',
  'gocloud.dev',
  'honnef.co',
  'mvdan.cc',
  'filippo.io',
  'modernc.org',
  'rsc.io',
  'gotest.tools',
  'gonum.org',
  'go.yaml.in',
]);

const publicModule = (name: string): boolean => PUBLIC_HOSTS.has(name.split('/')[0] ?? '');

const MODULE = /^[A-Za-z0-9][A-Za-z0-9._~/-]{0,213}$/;
const VERSION = /^v(\d[A-Za-z0-9.+-]{0,126})$/;

const strip = (line: string): string => {
  const at = line.indexOf('//');
  return (at < 0 ? line : line.slice(0, at)).trim();
};

/** go.mod's modules, or null when it has no `module` line. */
export function parseGoMod(text: string): FoundPackage[] | null {
  if (!/^module\s/m.test(text)) return null;
  const required: { name: string; version: string }[] = [];
  const replaced = new Map<string, { name: string; version: string } | 'local'>();
  let block: 'require' | 'replace' | null = null;
  for (const raw of splitLines(text)) {
    const line = strip(raw);
    if (block !== null && line === ')') {
      block = null;
      continue;
    }
    const opened = /^(require|replace)\s*\($/.exec(line);
    if (opened) {
      block = opened[1] as 'require' | 'replace';
      continue;
    }
    const single = /^(require|replace)\s+(.+)$/.exec(line);
    const kind = single ? single[1] : block;
    const body = single ? (single[2] ?? '') : line;
    if (kind === 'require') {
      const [name = '', version = ''] = body.split(/\s+/);
      const v = VERSION.exec(version)?.[1];
      if (MODULE.test(name) && v !== undefined) required.push({ name, version: v });
    } else if (kind === 'replace') {
      const [from = '', to = ''] = body.split('=>').map((side) => side.trim());
      const [name = ''] = from.split(/\s+/);
      const [target = '', version = ''] = to.split(/\s+/);
      const v = VERSION.exec(version)?.[1];
      if (/^(?:\.{1,2}\/|\/)/.test(target)) replaced.set(name, 'local');
      else if (MODULE.test(target) && v !== undefined) replaced.set(name, { name: target, version: v });
    }
  }
  return required.map(({ name, version }) => {
    const replacement = replaced.get(name);
    if (replacement === 'local') return { ecosystem: 'Go', name, version, dev: false, privateSource: true };
    const used = replacement ?? { name, version };
    return { ecosystem: 'Go', ...used, dev: false, privateSource: !publicModule(used.name) };
  });
}
