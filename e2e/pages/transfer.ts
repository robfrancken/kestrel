import { expect, type Locator, type Page } from '@playwright/test';

import { Shell } from './shell';

// Import, export, backup and restore (WP 2.5): their dialogs, and the jobs they start. File paths are typed into the
// dialogs' path fields; the browse buttons open native dialogs.

export class Transfer {
  constructor(readonly page: Page) {}

  private id(testId: string): Locator {
    return this.page.getByTestId(testId);
  }

  // Export (XFER-1).

  readonly exportDialog = (): Locator => this.id('transfer.export.dialog');

  /** Fills the open export dialog and starts it. */
  async exportTo(format: 'csv' | 'tsv' | 'json' | 'ndjson' | 'sql', filePath: string): Promise<void> {
    await expect(this.exportDialog()).toBeVisible();
    await this.id('transfer.export.format').selectOption(format);
    await this.id('transfer.export.path').fill(filePath);
    await this.id('transfer.export.start').click();
    await expect(this.exportDialog()).toBeHidden();
  }

  exportSource(): Locator {
    return this.id('transfer.export.source');
  }

  // CSV import (XFER-2).

  readonly importDialog = (): Locator => this.id('transfer.import.dialog');

  /** Picks the file and moves to the preview. */
  async importFile(filePath: string): Promise<void> {
    await expect(this.importDialog()).toBeVisible();
    await this.id('transfer.import.file').fill(filePath);
    await this.next();
    await expect(this.id('transfer.import.preview')).toBeVisible();
  }

  async next(): Promise<void> {
    await this.id('transfer.import.next').click();
  }

  sampleRows(): Locator {
    return this.id('transfer.import.sample.row');
  }

  /** The import step on screen: `preview`, `target`, `mapping`, `options`. */
  step(name: 'preview' | 'target' | 'mapping' | 'options'): Locator {
    return this.id(`transfer.import.${name}`);
  }

  async importInto(target: 'existing' | 'new', table?: string): Promise<void> {
    await this.id(`transfer.import.target.${target}`).click();
    if (target === 'existing' && table)
      await this.id('transfer.import.target.table').selectOption({ label: table });
    if (target === 'new' && table) await this.id('transfer.import.new.name').fill(table);
  }

  /** A new table's inferred column: `name` or `type`. */
  newColumn(index: number, part: 'name' | 'type'): Locator {
    return this.id(`transfer.import.new.column.${index}.${part}`);
  }

  mapping(index: number): Locator {
    return this.id(`transfer.import.mapping.${index}`);
  }

  /** The options step's controls: `transaction`, `onError`, `header`… */
  option(name: string): Locator {
    return this.id(`transfer.import.${name}`);
  }

  async startImport(): Promise<void> {
    await this.id('transfer.import.start').click();
  }

  // SQL files (XFER-3).

  readonly sqlFileDialog = (): Locator => this.id('transfer.sqlFile.dialog');

  async runSqlFile(filePath: string, stopOnError: boolean): Promise<void> {
    await expect(this.sqlFileDialog()).toBeVisible();
    await this.id('transfer.sqlFile.path').fill(filePath);
    const toggle = this.id('transfer.sqlFile.stopOnError');
    if (((await toggle.getAttribute('aria-checked')) === 'true') !== stopOnError) await toggle.click();
    await this.id('transfer.sqlFile.start').click();
  }

  // Backup and restore (XFER-4).

  readonly backupDialog = (): Locator => this.id('transfer.backup.dialog');
  readonly restoreDialog = (): Locator => this.id('transfer.restore.dialog');

  /** A tool's status line in the backup or restore dialog (`pg_dump`, `mysqldump`…). */
  tool(name: string): Locator {
    return this.id(`transfer.tools.${name}`);
  }

  async backupTo(filePath: string, format?: string): Promise<void> {
    await expect(this.backupDialog()).toBeVisible();
    if (format) await this.id('transfer.backup.format').selectOption(format);
    await this.id('transfer.backup.path').fill(filePath);
    await this.id('transfer.backup.start').click();
    await expect(this.backupDialog()).toBeHidden();
  }

  /** Restores from a file; for SQLite, `sqlite` chooses between opening the backup and replacing the database. */
  async restoreFrom(filePath: string, sqlite?: 'open' | 'replace'): Promise<void> {
    await expect(this.restoreDialog()).toBeVisible();
    await this.id('transfer.restore.path').fill(filePath);
    if (sqlite) await this.id(`transfer.restore.sqlite.${sqlite}`).click();
    await this.id('transfer.restore.start').click();
  }

  // Jobs.

  /** Opens the jobs bottom panel (panel id `jobs`). */
  async openJobs(): Promise<Locator> {
    await new Shell(this.page).openPanel('bottom', 'jobs');
    const panel = this.id('transfer.jobs.panel');
    await expect(panel).toBeVisible();
    return panel;
  }

  /** The status cells of every job in the panel. */
  jobStatuses(): Locator {
    return this.page.locator('[data-testid^="transfer.jobs.row."][data-testid$=".status"]');
  }

  /** Cancels the running job that's listed first. */
  async cancelFirstJob(): Promise<void> {
    await this.page.locator('[data-testid^="transfer.jobs.row."][data-testid$=".cancel"]').first().click();
  }
}
