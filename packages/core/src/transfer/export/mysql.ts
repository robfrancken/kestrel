// The session set-up around a MySQL or MariaDB SQL export (ROB-107), as mysqldump writes it. SHOW CREATE writes the
// strings in generated columns and CHECK constraints with backslash escapes whatever the sql_mode, so the file's DDL
// reads as it was written only without NO_BACKSLASH_ESCAPES, and its backticks and quotes keep their meaning only
// without ANSI_QUOTES. The file sets mysqldump's SQL_MODE (NO_AUTO_VALUE_ON_ZERO, which also keeps a zero in an
// AUTO_INCREMENT column) and the client character set to utf8mb4, the file's encoding, and puts both back at the end.
//
// These are plain SET statements, not mysqldump's `/*!40101 … */` executable comments: every supported server runs
// them, and a reader that takes `/*!…*/` for a comment (an older server, another client, our own Startup SQL rule
// refuses them) would skip the set-up and leave the DDL to the session's NO_BACKSLASH_ESCAPES.

const HEADER = [
  'SET @OLD_CHARACTER_SET_CLIENT = @@CHARACTER_SET_CLIENT;',
  'SET @OLD_CHARACTER_SET_RESULTS = @@CHARACTER_SET_RESULTS;',
  'SET @OLD_COLLATION_CONNECTION = @@COLLATION_CONNECTION;',
  'SET NAMES utf8mb4;',
  'SET @OLD_SQL_MODE = @@SQL_MODE;',
  "SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';",
];

const FOOTER = [
  'SET SQL_MODE = @OLD_SQL_MODE;',
  'SET CHARACTER_SET_CLIENT = @OLD_CHARACTER_SET_CLIENT;',
  'SET CHARACTER_SET_RESULTS = @OLD_CHARACTER_SET_RESULTS;',
  'SET COLLATION_CONNECTION = @OLD_COLLATION_CONNECTION;',
];

/** What a MySQL or MariaDB SQL export starts and ends with, in lines ending `nl`. */
export function mysqlScriptFrame(nl: string): { header: string; footer: string } {
  return { header: `${HEADER.join(nl)}${nl}${nl}`, footer: `${nl}${FOOTER.join(nl)}${nl}` };
}
