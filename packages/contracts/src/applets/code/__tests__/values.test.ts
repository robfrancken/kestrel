import { describe, expect, it } from 'vitest';

import { CodeValueNodeSchema, type CodeValueNode } from '#contracts/index';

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
