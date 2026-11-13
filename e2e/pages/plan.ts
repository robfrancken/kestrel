import { expect, type Locator, type Page } from '@playwright/test';

// The query tab's Plan sub-tab (WP 5.9, Visual EXPLAIN): the plan's tree and its highlights, the summary, Run with
// ANALYZE and Export.

export class PlanView {
  readonly root: Locator;
  readonly tree: Locator;
  readonly summary: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('query.plan.root');
    this.tree = page.getByTestId('query.plan.tree');
    this.summary = page.getByTestId('query.plan.summary');
  }

  tab(): Locator {
    return this.page.getByTestId('query.results.tab.plan');
  }

  /** The steps on show. */
  rows(): Locator {
    return this.tree.locator('[data-testid^="query.plan.row."]');
  }

  /** The step whose row reads `text` (what it does in words, UI-15, such as "Read every row of public.orders"). */
  row(text: string | RegExp): Locator {
    return this.rows().filter({ hasText: text });
  }

  /** A highlight pill of a step's row, by kind (`seqScanLarge`, `estimateMiss`, `sortSpill`, `manyLoops`). */
  highlight(row: Locator, kind: string): Locator {
    return row.locator(`[data-testid^="query.plan.highlight."][data-testid$=".${kind}"]`);
  }

  /** Waits for the Plan sub-tab to be on show with a plan. */
  async shown(): Promise<void> {
    await expect(this.tab()).toHaveAttribute('aria-selected', 'true');
    await expect(this.tree).toBeVisible();
  }

  /** Run with ANALYZE: the confirmation opens. */
  async analyze(): Promise<void> {
    await this.page.getByTestId('query.plan.toolbar.analyze').click();
  }

  /** ··· → Export plan as JSON…: the save dialog opens. */
  async exportJson(): Promise<void> {
    await this.page.getByTestId('query.plan.toolbar.more').click();
    await this.page.getByTestId('query.plan.export.json').click();
  }
}
