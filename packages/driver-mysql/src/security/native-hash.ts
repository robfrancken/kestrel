import { createHash } from 'node:crypto';

// The hash mysql_native_password stores for a password (WP 5.11 plan §2.6, Q5): `*` and SHA1(SHA1(password)) in
// upper-case hex, what MariaDB's PASSWORD() returns. MariaDB writes account statements to its general and slow logs as
// sent (MDEV-35902), so `IDENTIFIED BY PASSWORD '<hash>'` keeps the password itself off the wire. The hash is still a
// secret (it can be attacked offline), so it is masked and redacted like the password.

const sha1 = (data: Buffer | string): Buffer => createHash('sha1').update(data).digest();

export const nativeHash = (password: string): string =>
  `*${sha1(sha1(Buffer.from(password, 'utf8')))
    .toString('hex')
    .toUpperCase()}`;
