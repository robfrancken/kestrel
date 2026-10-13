import { readFile } from 'node:fs/promises';

import { suiteError } from '@suite/contracts';

import type { OpenSshKnownHost } from '../types';

const MARKERS = new Set(['@revoked', '@cert-authority']);

/** One known_hosts line (sshd(8) SSH_KNOWN_HOSTS FILE FORMAT), or null for comments, blanks and malformed lines. */
export function parseKnownHostsLine(line: string): OpenSshKnownHost | null {
  const fields = line.trim().split(/\s+/);
  if (fields[0] === undefined || fields[0] === '' || fields[0].startsWith('#')) return null;
  let marker: OpenSshKnownHost['marker'] = null;
  if (fields[0].startsWith('@')) {
    if (!MARKERS.has(fields[0])) return null;
    marker = fields.shift() as OpenSshKnownHost['marker'];
  }
  const [hostField, keyType, keyBase64] = fields;
  if (hostField === undefined || keyType === undefined || keyBase64 === undefined) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(keyBase64)) return null;
  const hashed = hostField.startsWith('|1|');
  return { hosts: hashed ? [hostField] : hostField.split(','), hashed, keyType, keyBase64, marker };
}

export function parseKnownHosts(text: string): OpenSshKnownHost[] {
  return text.split(/\r?\n/).flatMap((line) => parseKnownHostsLine(line) ?? []);
}

/** Entries of an OpenSSH known_hosts file; a missing file has none. The file is never written. */
export async function readKnownHostsFile(file: string): Promise<OpenSshKnownHost[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return [];
    throw suiteError('IO_ERROR', `Could not read ${file}: ${(error as Error).message}`);
  }
  return parseKnownHosts(text);
}
