import { describe, expect, it } from 'vitest';

import { CODE_SECRET_KEY_PATTERN, CodeValueNodeSchema, type CodeValueNode } from '#contracts/index';

// Run-code design §3.2 "Encodes": the loader's bounded value tree.
const leaves: CodeValueNode[] = [
  { type: 'null' },
  { type: 'bool', value: true },
  { type: 'int', value: '9223372036854775807' },
  { type: 'float', value: 1.5 },
  { type: 'float', value: 'NAN' },
  { type: 'float', value: 'INF' },
  { type: 'float', value: '-INF' },
  { type: 'string', value: 'Ada', length: 3, truncated: false },
  { type: 'date', class: 'Carbon\\Carbon', iso: '2026-10-13T09:00:00+02:00', timezone: 'Europe/Amsterdam' },
  { type: 'enum', class: 'App\\Status', case: 'Active', value: 'active' },
  { type: 'enum', class: 'App\\Pure', case: 'One', value: null },
  { type: 'resource', kind: 'stream' },
  { type: 'closure', file: 'code://users', line: 3 },
  { type: 'closure', file: null, line: null },
  { type: 'truncated', reason: 'recursion', class: 'App\\Models\\User' },
  { type: 'truncated', reason: 'size', class: null },
];

const containers: CodeValueNode[] = [
  {
    type: 'array',
    count: 2,
    list: true,
    items: [
      { key: 0, value: { type: 'null' } },
      { key: 1, value: { type: 'bool', value: false } },
    ],
    truncated: false,
  },
  {
    type: 'object',
    class: 'stdClass',
    id: 7,
    properties: [{ name: 'a', visibility: 'private', value: { type: 'int', value: '1' } }],
    truncated: false,
  },
  {
    type: 'model',
    class: 'App\\Models\\User',
    id: 1,
    key: 42,
    exists: true,
    attributes: [{ key: 'name', value: { type: 'string', value: 'Ada', length: 3, truncated: false } }],
    relations: [],
    truncated: false,
  },
  {
    type: 'collection',
    class: 'Illuminate\\Support\\Collection',
    id: 2,
    count: 0,
    items: [],
    truncated: true,
  },
];

describe('CodeValueNodeSchema', () => {
  it.each([...leaves, ...containers].map((node) => [node.type, node] as const))(
    'round-trips a %s node',
    (_type, node) => expect(CodeValueNodeSchema.parse(node)).toEqual(node),
  );

  it('parses a 7-level tree mixing every container, keeping every field', () => {
    const tree: CodeValueNode = {
      type: 'model',
      class: 'App\\Models\\User',
      id: 1,
      key: 'u-1',
      exists: true,
      attributes: [],
      relations: [
        {
          key: 'posts',
          value: {
            type: 'collection',
            class: 'Illuminate\\Database\\Eloquent\\Collection',
            id: 2,
            count: 1,
            truncated: false,
            items: [
              {
                key: 0,
                value: {
                  type: 'array',
                  count: 1,
                  list: false,
                  truncated: false,
                  items: [
                    {
                      key: 'meta',
                      value: {
                        type: 'object',
                        class: 'stdClass',
                        id: 3,
                        truncated: false,
                        properties: [
                          {
                            name: 'inner',
                            visibility: 'public',
                            value: {
                              type: 'array',
                              count: 1,
                              list: true,
                              truncated: false,
                              items: [
                                {
                                  key: 0,
                                  value: {
                                    type: 'model',
                                    class: 'App\\Models\\Tag',
                                    id: 4,
                                    key: null,
                                    exists: false,
                                    attributes: [],
                                    truncated: true,
                                    relations: [
                                      {
                                        key: 'owner',
                                        value: {
                                          type: 'truncated',
                                          reason: 'depth',
                                          class: 'App\\Models\\User',
                                        },
                                      },
                                    ],
                                  },
                                },
                              ],
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
      truncated: false,
    };
    expect(CodeValueNodeSchema.parse(tree)).toEqual(tree);
  });

  it('rejects an unknown type, a model without attributes and an int given as a number', () => {
    expect(CodeValueNodeSchema.safeParse({ type: 'bigint', value: '1' }).success).toBe(false);
    const model = { ...containers[2] } as Record<string, unknown>;
    delete model.attributes;
    expect(CodeValueNodeSchema.safeParse(model).success).toBe(false);
    expect(CodeValueNodeSchema.safeParse({ type: 'int', value: 1 }).success).toBe(false);
  });

  it('rejects a bad node deep in a tree', () => {
    const array = {
      type: 'array',
      count: 1,
      list: true,
      truncated: false,
      items: [{ key: 0, value: { type: 'float', value: 'nan' } }],
    };
    expect(CodeValueNodeSchema.safeParse(array).success).toBe(false);
  });
});

// Query-lens design §6.1: hidden attributes and redaction in stored runs and exports.
describe('hidden attributes and redacted values', () => {
  it('round-trips a redacted node for each reason, and rejects an unknown reason', () => {
    for (const reason of ['key', 'hidden', 'pattern'] as const)
      expect(CodeValueNodeSchema.parse({ type: 'redacted', reason })).toEqual({ type: 'redacted', reason });
    expect(CodeValueNodeSchema.safeParse({ type: 'redacted', reason: 'secret' }).success).toBe(false);
    expect(CodeValueNodeSchema.safeParse({ type: 'redacted' }).success).toBe(false);
  });

  it('still parses a model without hidden, and rejects a hidden list that is not strings', () => {
    expect(CodeValueNodeSchema.parse(containers[2])).toEqual(containers[2]);
    expect(CodeValueNodeSchema.safeParse({ ...containers[2], hidden: [1] }).success).toBe(false);
  });

  it('parses a 7-level tree mixing a model with hidden attributes, a collection and a redacted node', () => {
    const redacted: CodeValueNode = { type: 'redacted', reason: 'hidden' };
    let tree: CodeValueNode = {
      type: 'model',
      class: 'App\\Models\\User',
      id: 9,
      key: 1,
      exists: true,
      hidden: ['email', 'password'],
      attributes: [
        { key: 'email', value: redacted },
        { key: 'password', value: { type: 'redacted', reason: 'key' } },
        { key: 'bio', value: { type: 'redacted', reason: 'pattern' } },
      ],
      relations: [],
      truncated: false,
    };
    // Six more levels: a collection, then lists, around the model.
    tree = {
      type: 'collection',
      class: 'Illuminate\\Database\\Eloquent\\Collection',
      id: 8,
      count: 1,
      items: [{ key: 0, value: tree }],
      truncated: false,
    };
    for (let depth = 0; depth < 5; depth++)
      tree = { type: 'array', count: 1, list: true, items: [{ key: 0, value: tree }], truncated: false };
    expect(CodeValueNodeSchema.parse(tree)).toEqual(tree);
  });
});

describe('CODE_SECRET_KEY_PATTERN', () => {
  it('matches the keys whose values history and exports redact', () => {
    for (const key of [
      'password',
      'DB_PASSWD',
      'client_secret',
      'remember_token',
      'API_KEY',
      'x-api-key',
      'apikey',
      'private_key',
      'credentials',
      'Authorization',
      'cookie',
      'session_id',
    ])
      expect(CODE_SECRET_KEY_PATTERN.test(key), key).toBe(true);
  });

  it('leaves ordinary keys alone', () => {
    for (const key of ['author', 'email', 'name', 'id', 'created_at'])
      expect(CODE_SECRET_KEY_PATTERN.test(key), key).toBe(false);
  });

  it('matches anywhere in a key, so tokenizer_mode is redacted too (best effort, as intended)', () => {
    expect(CODE_SECRET_KEY_PATTERN.test('tokenizer_mode')).toBe(true);
  });

  it('is stateless, so testing many keys in a row never skips one', () => {
    expect(CODE_SECRET_KEY_PATTERN.global).toBe(false);
    expect(CODE_SECRET_KEY_PATTERN.sticky).toBe(false);
  });
});
