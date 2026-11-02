import type {
  AiRequest,
  CellValue,
  ColumnDef,
  ColumnMeta,
  ConnectionConfig,
  ExplainNode,
  ExplainPlanWithoutRaw,
  ResultInfo,
  TableStructure,
} from '@suite/contracts';
import { beforeEach, vi } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { connectionConfig } from '../runtime/fakes';
import { useAiCore, type AiCore } from './harness';

// Fixtures for the AI context's tests (WP 5.16 PR 3): tables as the schema service describes them, plans, requests,
// and a core with AI on, one Anthropic provider with a key, and saved connections whose tables and results come from
// the test, so comments, enum values and rows are whatever a case needs.

export function column(name: string, overrides: Partial<ColumnDef> = {}): ColumnDef {
  return {
    name,
    ordinal: 0,
    dataType: 'text',
    baseType: 'text',
    length: null,
    precision: null,
    scale: null,
    nullable: true,
    default: null,
    autoIncrement: false,
    identity: null,
    generated: null,
    comment: null,
    collation: null,
    enumValues: null,
    isPrimaryKey: false,
    foreignKey: null,
    ...overrides,
  };
}

export function table(
  name: string,
  columns: ColumnDef[] = [column('id')],
  overrides: Partial<TableStructure> = {},
): TableStructure {
  return {
    ref: { connectionId: '', database: 'app', schema: 'public', name, kind: 'table' },
    columns,
    primaryKey: null,
    indexes: [],
    foreignKeys: [],
    referencedBy: [],
    checks: [],
    uniques: [],
    triggers: [],
    comment: null,
    info: {},
    definition: null,
    ...overrides,
  };
}

export function node(id: string, children: ExplainNode[] = [], relation: string | null = null): ExplainNode {
  return {
    id,
    type: 'Seq Scan',
    relation:
      relation === null
        ? null
        : { connectionId: '', database: 'app', schema: 'public', name: relation, kind: 'table' },
    detail: null,
    estimatedRows: 10,
    actualRows: null,
    loops: null,
    startupCost: 0,
    totalCost: 1,
    actualTimeMs: null,
    buffers: null,
    spilled: null,
    fullScan: null,
    extra: {},
    children,
  };
}

export const plan = (root: ExplainNode): ExplainPlanWithoutRaw => ({
  engine: 'postgres',
  analyzed: false,
  root,
  planningMs: null,
  executionMs: null,
  highlights: [],
  truncated: false,
});

export function request(overrides: Partial<AiRequest> = {}): AiRequest {
  return {
    providerId: null,
    task: 'generate',
    prompt: 'Count the orders',
    connectionId: 'conn-1',
    database: 'app',
    schema: 'public',
    sql: null,
    error: null,
    plan: null,
    rows: null,
    ...overrides,
  };
}

export interface ContextCore extends AiCore {
  providerId: string;
  /** What the schema service answers for every connection. */
  tables: TableStructure[];
  /** Saves a connection straight to the store; `optIn` also opts it in (typed for a protected one). */
  connection(overrides?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>, optIn?: boolean): Promise<string>;
  /** A result of `connectionId` that the results store answers for `resultId`. */
  result(resultId: string, connectionId: string, columns: string[], rows: CellValue[][]): void;
}

/** A core with AI on and an Anthropic provider with a key at `baseUrl`. */
export function useContextCore(baseUrl = 'https://api.anthropic.com'): ContextCore {
  const f = useAiCore() as ContextCore;
  beforeEach(async () => {
    f.tables = [table('orders'), table('customers')];
    await f.app.ai.setEnabled({ enabled: true });
    const provider = await f.app.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Anthropic', baseUrl, model: 'claude-sonnet-x' },
    });
    await f.app.ai.providers.setKey({ id: provider.id, key: 'sk-ant-fixture-key-0000' });
    f.providerId = provider.id;
    const { schema } = runtimeInternals(f.core.services);
    vi.spyOn(schema, 'tables').mockImplementation(() =>
      Promise.resolve({ items: f.tables, truncated: false }),
    );
    const results = new Map<string, { connectionId: string; columns: string[]; rows: CellValue[][] }>();
    const store = f.core.services.results;
    vi.spyOn(store, 'sourceOf').mockImplementation((id) => {
      const found = results.get(id);
      return found ? { connectionId: found.connectionId, engine: 'postgres', savedAt: '' } : null;
    });
    vi.spyOn(store, 'info').mockImplementation((id) => {
      const found = results.get(id);
      if (!found) throw new Error(`no result ${id}`);
      const columns: ColumnMeta[] = found.columns.map((name) => ({
        name,
        typeName: 'text',
        kind: 'text',
        nullable: true,
        source: null,
      }));
      return { columns } as unknown as ResultInfo;
    });
    vi.spyOn(store, 'rows').mockImplementation(
      (id, offset, limit) => results.get(id)?.rows.slice(offset, offset + limit) ?? [],
    );
    f.result = (resultId, connectionId, columns, rows) =>
      results.set(resultId, { connectionId, columns, rows });
  });
  f.connection = async (overrides = {}, optIn = true) => {
    const config = connectionConfig({ engine: 'postgres', name: 'App', ...overrides });
    f.core.services.store.connections.save(config);
    if (optIn)
      await f.app.ai.access.set({ connectionId: config.id, enabled: true, confirmName: config.name });
    return config.id;
  };
  return f;
}

/** main's sealing in the harness, for a password stored as main would store it. */
export const sealedAsHarness = (plaintext: string): string =>
  `sealed:${[...Buffer.from(plaintext).toString('base64')].reverse().join('')}`;
