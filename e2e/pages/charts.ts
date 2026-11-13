import { expect, type Locator, type Page } from '@playwright/test';

// The Chart sub-tab of a query tab (WP 5.15): opened from a result's toolbar, its settings, the plot and its cursor,
// the notices, the data table, Export and Save chart.

export class Charts {
  readonly view: Locator;
  readonly plot: Locator;
  readonly tooltip: Locator;
  readonly table: Locator;

  constructor(readonly page: Page) {
    this.view = page.getByTestId('charts.view').filter({ visible: true });
    this.plot = page.getByTestId('charts.plot').filter({ visible: true });
    this.tooltip = page.getByTestId('charts.plot.tooltip');
    this.table = page.getByTestId('charts.table');
  }

  tab(): Locator {
    return this.page.getByTestId('query.results.tab.chart');
  }

  /** "Chart" on the shown result's toolbar, waiting for the drawn chart. */
  async open(timeout = 30_000): Promise<void> {
    await this.page.locator('[data-testid$=".action.charts.show"]').filter({ visible: true }).first().click();
    await expect(this.tab()).toHaveAttribute('aria-selected', 'true');
    await this.ready(timeout);
  }

  async ready(timeout = 30_000): Promise<void> {
    await expect(this.view).toHaveAttribute('data-status', 'ready', { timeout });
  }

  /** Sets the chart's x axis (a column, or '' for the row number), aggregation and type. */
  async configure(options: {
    x?: string;
    aggregate?: 'none' | 'sum' | 'avg' | 'count';
    type?: string;
  }): Promise<void> {
    if (options.x !== undefined) await this.page.getByTestId('charts.config.x').selectOption(options.x);
    if (options.aggregate)
      await this.page.getByTestId('charts.config.aggregate').selectOption(options.aggregate);
    if (options.type) {
      await this.page.getByTestId(`charts.config.type.${options.type}`).click();
      await expect(this.plot).toHaveAttribute('data-type', options.type);
    }
    await this.ready();
  }

  notice(kind: string): Locator {
    return this.page.getByTestId(`charts.notice.${kind}`);
  }

  /** The chart's data as a table. */
  async showData(): Promise<void> {
    await this.page.getByTestId('charts.toolbar.mode.data').click();
    await expect(this.table).toBeVisible();
  }

  /** ···, then Save as SVG or as an image: the save dialog (stubbed in the spec) picks the file. */
  async export(format: 'svg' | 'png'): Promise<void> {
    await this.page.getByTestId('charts.toolbar.more').click();
    await this.page.getByTestId(`charts.export.${format}`).click();
  }

  async save(): Promise<void> {
    await this.page.getByTestId('charts.toolbar.more').click();
    await this.page.getByTestId('charts.toolbar.save').click();
    await this.page.getByTestId('charts.toolbar.more').click();
    await expect(this.page.getByTestId('charts.toolbar.save')).toHaveCount(0);
    await this.page.keyboard.press('Escape');
  }
}
