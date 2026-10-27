import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  X509Certificate,
  type KeyObject,
} from 'node:crypto';

import { brand } from '@suite/brand';
import { suiteError } from '@suite/contracts';
import type { RouterCert } from '@suite/egress';

import type { AppStore, StoredSecret } from '#core/store/types';
import { buildCertificate, nameDer, pemToDer, subjectName } from './x509';

// The local CA (sites Phase 3 plan §3.2.3, Q1, Q6). The root's key is made in memory, signs the intermediate, and is
// gone: nothing keeps it, so the root can sign nothing more. The intermediate's key is stored only as ciphertext
// (`sites_ca`, through main's secrets) and decrypted into memory to sign leaves; leaf keys live only in memory and in
// the router's worker. A leaf goes to the router with the intermediate after it, since browsers trust only the root.
// Nothing here logs, and no error carries a key or its ciphertext.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LEAF_DAYS = 90;
/** A leaf this old is issued again: the core checks daily, well before the 90 days end. */
const RENEW_AFTER_MS = 60 * DAY;
const CA_YEARS = 10;

export const INTERMEDIATE_NAME = `${brand.name} local sites`;
/** A DNS label: letters, digits and hyphens, starting and ending with a letter or digit (a RegExp source). */
export const DNS_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const LABEL = DNS_LABEL;
/** A name a leaf may carry: under `test` or `localhost`, with at most one wildcard label in front. */
const LEAF_NAME = new RegExp(`^(?:\\*\\.)?${LABEL}(?:\\.${LABEL})*\\.(?:test|localhost)$`);
const MAX_NAME_LENGTH = 253;
const SLUG = new RegExp(`^${LABEL}$`);

/** A site's leaf names: its `.test` and `.localhost` names, and one label under each (its branches). */
export const leafNames = (slug: string): string[] => [
  `${slug}.test`,
  `*.${slug}.test`,
  `${slug}.localhost`,
  `*.${slug}.localhost`,
];

export interface CaMaterial {
  rootPem: string;
  intermediatePem: string;
  intermediateKey: KeyObject;
  /** The root's SHA-256, lowercase hex: what previews and records show. */
  fingerprint: string;
}

const p256 = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });

function yearsAfter(from: Date, years: number): Date {
  const to = new Date(from);
  to.setUTCFullYear(to.getUTCFullYear() + years);
  return to;
}

/** A new root and intermediate, valid for ten years from an hour ago. The root's key is dropped here. */
export function createCa(now: Date, subject: string): CaMaterial {
  const root = p256();
  const intermediate = p256();
  const notBefore = new Date(now.getTime() - HOUR);
  const notAfter = yearsAfter(now, CA_YEARS);
  const rootName = nameDer(subject);
  const rootPem = buildCertificate({
    profile: 'root',
    subject,
    issuer: rootName,
    notBefore,
    notAfter,
    publicKey: root.publicKey,
    issuerPublicKey: null,
    signingKey: root.privateKey,
  });
  const intermediatePem = buildCertificate({
    profile: 'intermediate',
    subject: INTERMEDIATE_NAME,
    issuer: rootName,
    notBefore,
    notAfter,
    publicKey: intermediate.publicKey,
    issuerPublicKey: root.publicKey,
    signingKey: root.privateKey,
  });
  return {
    rootPem,
    intermediatePem,
    intermediateKey: intermediate.privateKey,
    fingerprint: createHash('sha256').update(pemToDer(rootPem)).digest('hex'),
  };
}

/**
 * A leaf for `names`, valid for 90 days from an hour ago: `cert` is the leaf then the intermediate (the chain a client
 * needs), `key` the leaf's private key. Throws on a name outside `test` and `localhost`.
 */
export function issueLeaf(
  ca: Pick<CaMaterial, 'intermediatePem' | 'intermediateKey'>,
  names: readonly string[],
  now: Date,
): { cert: string; key: string } {
  if (names.length === 0 || names.some((name) => name.length > MAX_NAME_LENGTH || !LEAF_NAME.test(name)))
    throw new Error('A leaf names only .test and .localhost names');
  const leaf = p256();
  const pem = buildCertificate({
    profile: 'leaf',
    subject: null,
    issuer: subjectName(ca.intermediatePem),
    notBefore: new Date(now.getTime() - HOUR),
    notAfter: new Date(now.getTime() + LEAF_DAYS * DAY),
    publicKey: leaf.publicKey,
    issuerPublicKey: new X509Certificate(ca.intermediatePem).publicKey,
    signingKey: ca.intermediateKey,
    names,
  });
  const intermediate = ca.intermediatePem.endsWith('\n') ? ca.intermediatePem : `${ca.intermediatePem}\n`;
  return {
    cert: `${pem}${intermediate}`,
    key: leaf.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export interface SiteCaDeps {
  store: Pick<AppStore, 'siteCa'>;
  /** main's secrets: the intermediate key goes into the store only as this ciphertext. */
  encrypt(plaintext: string): Promise<StoredSecret>;
  decrypt(stored: StoredSecret): Promise<string>;
  now(): Date;
  /** The root's common name: `<brand> local sites CA (<user>@<host>)`. */
  subject(): string;
}

export interface CaInfo {
  fingerprint: string;
  rootPem: string;
  createdAt: string;
}

export interface CaRuntime extends CaInfo {
  intermediatePem: string;
  intermediateKey: KeyObject;
}

export interface SiteCa {
  /**
   * The stored CA, made first if there is none (when HTTPS is first previewed, so the preview shows its fingerprint).
   * A stored CA is never made again: one made before its certificates named serverAuth keeps working, since a new root
   * would need trusting again.
   */
  ensure(): Promise<CaInfo>;
  /** The stored CA with its intermediate key decrypted, or null without one. */
  current(): Promise<CaRuntime | null>;
  /** Deletes the CA: its intermediate key is gone, and HTTPS needs a new CA (Undo of the trust). */
  destroy(): Promise<void>;
}

const unreadable = () => suiteError('INTERNAL', 'The local CA’s key couldn’t be read');

export function siteCa(deps: SiteCaDeps): SiteCa {
  let making: Promise<CaInfo> | null = null;
  /** The stored CA's decrypted key, kept for the session. */
  let decrypted: CaRuntime | null = null;

  const infoOf = (row: CaInfo): CaInfo => ({
    fingerprint: row.fingerprint,
    rootPem: row.rootPem,
    createdAt: row.createdAt,
  });

  async function make(): Promise<CaInfo> {
    const made = createCa(deps.now(), deps.subject());
    const sealed = await deps.encrypt(
      made.intermediateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    );
    const row = {
      rootPem: made.rootPem,
      intermediatePem: made.intermediatePem,
      intermediateKey: sealed,
      fingerprint: made.fingerprint,
      createdAt: deps.now().toISOString(),
    };
    deps.store.siteCa.set(row);
    decrypted = {
      ...infoOf(row),
      intermediatePem: row.intermediatePem,
      intermediateKey: made.intermediateKey,
    };
    return infoOf(row);
  }

  return {
    ensure() {
      const row = deps.store.siteCa.get();
      if (row) return Promise.resolve(infoOf(row));
      making ??= make().finally(() => {
        making = null;
      });
      return making;
    },

    async current() {
      const row = deps.store.siteCa.get();
      if (!row) {
        decrypted = null;
        return null;
      }
      if (decrypted?.fingerprint === row.fingerprint) return decrypted;
      let key: KeyObject;
      try {
        key = createPrivateKey(await deps.decrypt(row.intermediateKey));
      } catch {
        throw unreadable();
      }
      decrypted = { ...infoOf(row), intermediatePem: row.intermediatePem, intermediateKey: key };
      return decrypted;
    },

    async destroy() {
      await making?.catch(() => undefined);
      deps.store.siteCa.remove();
      decrypted = null;
    },
  };
}

/**
 * The router's leaves (plan §3.2.3): one per site slug, cached by slug for the CA that issued it, and issued again
 * once 60 days old or when the CA changed. None without a CA; a slug no leaf can name is left out.
 */
export function siteLeaves(
  ca: Pick<SiteCa, 'current'>,
  now: () => Date = () => new Date(),
): { certs(slugs: readonly string[]): Promise<RouterCert[]> } {
  const issued = new Map<string, { fingerprint: string; at: number; cert: RouterCert }>();
  return {
    async certs(slugs) {
      const runtime = await ca.current();
      if (runtime === null) {
        issued.clear();
        return [];
      }
      const at = now();
      const wanted = [...new Set(slugs)].filter((slug) => SLUG.test(slug)).sort();
      for (const slug of issued.keys()) if (!wanted.includes(slug)) issued.delete(slug);
      return wanted.map((slug) => {
        const known = issued.get(slug);
        if (known?.fingerprint === runtime.fingerprint && at.getTime() - known.at < RENEW_AFTER_MS)
          return known.cert;
        const names = leafNames(slug);
        const cert = { names, ...issueLeaf(runtime, names, at) };
        issued.set(slug, { fingerprint: runtime.fingerprint, at: at.getTime(), cert });
        return cert;
      });
    },
  };
}
