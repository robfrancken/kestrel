import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Throwaway TLS material for the router's HTTPS tests (sites Phase 3 plan §3.2.3): a CA and leaves made per test run
// with the system's openssl, in a temp folder that is removed afterwards. Nothing secret is committed. In the app the
// core issues the leaves from its own CA (WP 13.16b); here openssl stands in for it.

export interface Leaf {
  names: string[];
  cert: string;
  key: string;
}

export interface TestCa {
  cert: string;
  leaf(names: string[]): Leaf;
  cleanup(): void;
}

/** Whether this machine has an openssl the tests can use. */
export function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];

export function makeTestCa(): TestCa {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-router-tls-'));
  const file = (name: string) => path.join(dir, name);
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  openssl(
    'req',
    '-x509',
    ...EC,
    '-keyout',
    file('ca.key'),
    '-out',
    file('ca.pem'),
    '-days',
    '2',
    '-subj',
    '/CN=Router test CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  );
  let serial = 1;
  return {
    cert: readFileSync(file('ca.pem'), 'utf8'),
    leaf(names) {
      serial += 1;
      const base = `leaf-${serial}`;
      writeFileSync(
        file(`${base}.ext`),
        `subjectAltName=${names.map((name) => `DNS:${name}`).join(',')}\n` +
          'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n',
      );
      openssl(
        'req',
        '-new',
        ...EC,
        '-keyout',
        file(`${base}.key`),
        '-out',
        file(`${base}.csr`),
        '-subj',
        `/CN=${names[0]}`,
      );
      openssl(
        'x509',
        '-req',
        '-in',
        file(`${base}.csr`),
        '-CA',
        file('ca.pem'),
        '-CAkey',
        file('ca.key'),
        '-set_serial',
        String(serial),
        '-days',
        '2',
        '-extfile',
        file(`${base}.ext`),
        '-out',
        file(`${base}.pem`),
      );
      return {
        names,
        cert: readFileSync(file(`${base}.pem`), 'utf8'),
        key: readFileSync(file(`${base}.key`), 'utf8'),
      };
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
