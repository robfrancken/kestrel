import { readFileSync } from 'node:fs';

// The pre-connect command of the CONN-12 end-to-end test (database 1.x §7.6): prints the first line of the file named
// by its argument, as `aws rds generate-db-auth-token` prints a token, and nothing else.

const [first = ''] = readFileSync(process.argv[2] ?? '', 'utf8').split(/\r?\n/);
process.stdout.write(`${first}\n`);
