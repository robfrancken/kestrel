import { mariadb } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as mysql } from './mysql';

export const rules: DialectRules = {
  ...mysql,
  dialect: 'mariadb',
  mariadbExecutableComments: true,
  formatter: mariadb,
};
