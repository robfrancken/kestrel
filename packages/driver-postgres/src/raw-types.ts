import type pg from 'pg';

/** Every type is parsed as its raw text, per client and per cursor; values.ts maps the text (WP 1.1 item 2). */
export const RAW_TYPES = { getTypeParser: () => (value: string) => value } as unknown as pg.CustomTypesConfig;
