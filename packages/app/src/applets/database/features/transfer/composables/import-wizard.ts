import {
  toSuiteError,
  type CsvImportOptions,
  type CsvPreview,
  type EngineId,
  type SuiteError,
  type ImportTarget,
  type ObjectRef,
  type TableDefinition,
} from '@suite/contracts';
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { submitConfirmed } from './confirm';
import { importStatements } from './import-sql';

// The CSV import wizard's state (WP 2.5 item 6): file → preview → target → mapping → options → confirm. The core
// previews and imports; the wizard keeps the user's choices and turns them into `transfer.importCsv` params. Before
// anything runs, the review shows the statements the import sends (SAFE-5, WP 3.1).

export const IMPORT_STEPS = ['file', 'preview', 'target', 'mapping', 'options'] as const;
export type ImportStep = (typeof IMPORT_STEPS)[number];

export interface NewColumn {
  name: string;
  dataType: string;
  nullable: boolean;
}

export interface PreviewChoices {
  encoding: CsvImportOptions['encoding'];
  delimiter: string;
  header: 'auto' | 'yes' | 'no';
}

export interface ImportChoices {
  batchRows: number;
  useTransaction: boolean;
  onError: 'abort' | 'skip';
  nullText: string;
  emptyAsNull: boolean;
  trim: boolean;
}

export interface WizardTarget {
  connectionId: string;
  engine: EngineId;
  database: string | null;
  schema: string | null;
  initialRef: ObjectRef | null;
}

/** "people.csv" → "people", made safe as an unquoted identifier. */
export function tableNameFromPath(path: string): string {
  const file = path.split(/[\\/]/).pop() ?? '';
  const stem = file.replace(/\.[^.]*$/, '');
  const name = stem
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return /^[a-z_]/.test(name) ? name : `t_${name || 'import'}`;
}

/** Each CSV column → the target column with the same name (case-insensitive), or '' (skipped). */
export function matchColumns(csvColumns: readonly string[], targetColumns: readonly string[]): string[] {
  return csvColumns.map(
    (column) => targetColumns.find((t) => t.toLowerCase() === column.trim().toLowerCase()) ?? '',
  );
}

export function tableDefinition(
  target: Pick<WizardTarget, 'database' | 'schema'>,
  name: string,
  columns: readonly NewColumn[],
): TableDefinition {
  return {
    database: target.database,
    schema: target.schema,
    name,
    columns: columns.map((c) => ({
      name: c.name,
      dataType: c.dataType,
      nullable: c.nullable,
      default: { kind: 'none' },
      autoIncrement: false,
      comment: null,
      collation: null,
    })),
    primaryKey: null,
    indexes: [],
    foreignKeys: [],
    checks: [],
    uniques: [],
    comment: null,
    options: {},
  };
}

/** What keeps the wizard from going on (a `transfer.import.blocked.*` key), for the footer's reason. */
export type ImportBlock =
  'busy' | 'file' | 'preview' | 'table' | 'newName' | 'newColumns' | 'mapping' | 'batchRows';

export interface ImportWizard {
  step: ShallowRef<ImportStep>;
  busy: ShallowRef<boolean>;
  error: ShallowRef<SuiteError | null>;
  filePath: ShallowRef<string>;
  previewChoices: ShallowRef<PreviewChoices>;
  preview: ShallowRef<CsvPreview | null>;
  targetKind: ShallowRef<'existing' | 'new'>;
  tables: ShallowRef<ObjectRef[]>;
  existingName: ShallowRef<string>;
  existingColumns: ShallowRef<string[]>;
  newName: ShallowRef<string>;
  newColumns: ShallowRef<NewColumn[]>;
  /** Per CSV column: the target column name, '' to skip. */
  mapping: ShallowRef<string[]>;
  choices: ShallowRef<ImportChoices>;
  targetColumnNames: ComputedRef<string[]>;
  /** Why Next or Import is disabled, or null when it isn't. */
  blocked: ComputedRef<ImportBlock | null>;
  canContinue: ComputedRef<boolean>;
  next(): Promise<void>;
  back(): void;
  refreshPreview(): Promise<void>;
  /** The statements to review before the import starts; null while the review is closed. */
  review: ShallowRef<string[] | null>;
  /** Opens the review; false (with `error`) when the statements couldn't be built. */
  openReview(): Promise<boolean>;
  closeReview(): void;
  /** Runs the import through the safety gate; resolves true once a job started. */
  start(): Promise<boolean>;
}

const HEADER: Record<PreviewChoices['header'], boolean | 'auto'> = { auto: 'auto', yes: true, no: false };
/** The encodings the core reads a CSV file in. */
export const CSV_ENCODINGS: readonly Exclude<CsvImportOptions['encoding'], 'auto'>[] = [
  'utf8',
  'utf16le',
  'latin1',
];

export function createImportWizard(ctx: FeatureContext, target: WizardTarget): ImportWizard {
  const step = shallowRef<ImportStep>('file');
  const busy = shallowRef(false);
  const error = shallowRef<SuiteError | null>(null);
  const filePath = shallowRef('');
  const previewChoices = shallowRef<PreviewChoices>({ encoding: 'auto', delimiter: 'auto', header: 'auto' });
  const preview = shallowRef<CsvPreview | null>(null);
  const targetKind = shallowRef<'existing' | 'new'>(target.initialRef ? 'existing' : 'new');
  const tables = shallowRef<ObjectRef[]>(target.initialRef ? [target.initialRef] : []);
  const existingName = shallowRef(target.initialRef?.name ?? '');
  const existingColumns = shallowRef<string[]>([]);
  const newName = shallowRef('');
  const newColumns = shallowRef<NewColumn[]>([]);
  const mapping = shallowRef<string[]>([]);
  const choices = shallowRef<ImportChoices>({
    batchRows: 1000,
    useTransaction: true,
    onError: 'abort',
    nullText: '',
    emptyAsNull: false,
    trim: false,
  });

  const review = shallowRef<string[] | null>(null);
  const existingRef = computed(() => tables.value.find((t) => t.name === existingName.value) ?? null);
  const targetColumnNames = computed(() =>
    targetKind.value === 'existing' ? existingColumns.value : newColumns.value.map((c) => c.name),
  );

  const blocked = computed((): ImportBlock | null => {
    if (busy.value) return 'busy';
    switch (step.value) {
      case 'file':
        return filePath.value.trim() !== '' ? null : 'file';
      case 'preview':
        return preview.value !== null ? null : 'preview';
      case 'target':
        if (targetKind.value === 'existing') return existingRef.value !== null ? null : 'table';
        if (newName.value.trim() === '') return 'newName';
        return newColumns.value.every((c) => c.name.trim() && c.dataType.trim()) ? null : 'newColumns';
      case 'mapping':
        return mapping.value.some((m) => m !== '') ? null : 'mapping';
      case 'options':
        return choices.value.batchRows >= 1 ? null : 'batchRows';
    }
  });
  const canContinue = computed(() => blocked.value === null);

  async function guarded(work: () => Promise<void>): Promise<boolean> {
    busy.value = true;
    error.value = null;
    try {
      await work();
      return true;
    } catch (e) {
      error.value = toSuiteError(e);
      return false;
    } finally {
      busy.value = false;
    }
  }

  function previewOptions(): Partial<CsvImportOptions> {
    const c = previewChoices.value;
    return { encoding: c.encoding, delimiter: c.delimiter, header: HEADER[c.header] };
  }

  async function loadPreview(): Promise<void> {
    const result = await ctx.core.transfer.csvPreview({
      filePath: filePath.value.trim(),
      options: previewOptions(),
      targetEngine: target.engine,
    });
    preview.value = result;
    newColumns.value = result.inferred.map((c) => ({ name: c.name, dataType: c.dataType, nullable: true }));
    if (!newName.value) newName.value = tableNameFromPath(filePath.value);
  }

  async function loadTables(): Promise<void> {
    const nodes = await ctx.core.schema.objects({
      connectionId: target.connectionId,
      database: target.database,
      schema: target.schema,
      kinds: ['table'],
    });
    const refs = nodes.map((n) => n.ref);
    const initial = target.initialRef;
    tables.value = initial && !refs.some((r) => r.name === initial.name) ? [initial, ...refs] : refs;
    if (!existingName.value) existingName.value = refs[0]?.name ?? '';
  }

  async function prepareMapping(): Promise<void> {
    const csv = preview.value?.columns ?? [];
    if (targetKind.value === 'existing') {
      const ref = existingRef.value;
      if (!ref) return;
      const structure = await ctx.core.schema.table({ ref });
      existingColumns.value = structure.columns.map((c) => c.name);
      mapping.value = matchColumns(csv, existingColumns.value);
    } else {
      // A new table's columns follow the CSV's, in order.
      mapping.value = csv.map((_, i) => newColumns.value[i]?.name ?? '');
    }
  }

  async function next(): Promise<void> {
    if (!canContinue.value) return;
    const index = IMPORT_STEPS.indexOf(step.value);
    const following = IMPORT_STEPS[index + 1];
    if (!following) return;
    const ok = await guarded(async () => {
      if (step.value === 'file') await loadPreview();
      if (step.value === 'preview') await loadTables();
      if (step.value === 'target') await prepareMapping();
    });
    if (ok) step.value = following;
  }

  function back(): void {
    const index = IMPORT_STEPS.indexOf(step.value);
    const previous = IMPORT_STEPS[index - 1];
    if (previous) {
      error.value = null;
      step.value = previous;
    }
  }

  async function refreshPreview(): Promise<void> {
    await guarded(loadPreview);
  }

  function importTarget(): ImportTarget {
    if (targetKind.value === 'existing') {
      const ref = existingRef.value;
      if (!ref) throw new Error('No table was chosen');
      return { kind: 'existing', ref };
    }
    // Columns the user skipped are left out of the new table.
    const kept = newColumns.value.filter((c) => mapping.value.includes(c.name));
    return { kind: 'new', table: tableDefinition(target, newName.value.trim(), kept) };
  }

  function options(): CsvImportOptions {
    const p = preview.value;
    const c = choices.value;
    return {
      // What the preview read the file as: it reads one that isn't UTF-8 past its sample as Latin-1 (hunt 8 F5).
      encoding:
        previewChoices.value.encoding === 'auto'
          ? (CSV_ENCODINGS.find((e) => e === p?.encoding) ?? 'auto')
          : previewChoices.value.encoding,
      delimiter:
        previewChoices.value.delimiter === 'auto' ? (p?.delimiter ?? 'auto') : previewChoices.value.delimiter,
      quote: '"',
      header:
        previewChoices.value.header === 'auto' ? (p?.header ?? 'auto') : HEADER[previewChoices.value.header],
      nullText: c.nullText === '' ? null : c.nullText,
      emptyAsNull: c.emptyAsNull,
      trim: c.trim,
      useTransaction: c.useTransaction,
      onError: c.onError,
      batchRows: c.batchRows,
    };
  }

  const importMapping = (): { source: number; target: string }[] =>
    mapping.value.flatMap((name, source) => (name ? [{ source, target: name }] : []));

  async function openReview(): Promise<boolean> {
    return guarded(async () => {
      const columns = importMapping().map((m) => m.target);
      review.value = await importStatements(ctx, target.engine, target.connectionId, importTarget(), columns);
    });
  }

  async function start(): Promise<boolean> {
    let started = false;
    await guarded(async () => {
      const params = {
        filePath: filePath.value.trim(),
        target: importTarget(),
        mapping: importMapping(),
        options: options(),
      };
      const jobId = await submitConfirmed(ctx, 'import', (confirmationToken) =>
        ctx.core.transfer.importCsv({ ...params, ...(confirmationToken ? { confirmationToken } : {}) }),
      );
      started = jobId !== null;
    });
    return started;
  }

  return {
    step,
    busy,
    error,
    filePath,
    previewChoices,
    preview,
    targetKind,
    tables,
    existingName,
    existingColumns,
    newName,
    newColumns,
    mapping,
    choices,
    targetColumnNames,
    blocked,
    canContinue,
    next,
    back,
    refreshPreview,
    review,
    openReview,
    closeReview: () => {
      review.value = null;
    },
    start,
  };
}
