import { expect, type Locator, type Page } from '@playwright/test';

// The Project overview's Timeline tab (suite principles §6, F4): filters, entries newest first, Export….

export class Timeline {
  readonly root: Locator;
  readonly environmentFilter: Locator;
  readonly exportButton: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId('projects.timeline');
    this.environmentFilter = page.getByTestId('projects.timeline.filter.environment');
    this.exportButton = page.getByTestId('projects.timeline.export');
  }

  entry(id: string): Locator {
    return this.page.getByTestId(`projects.timeline.entry.${id}`);
  }

  entries(): Locator {
    return this.page.getByTestId('projects.timeline.list').locator('> li');
  }

  /** Export…; the test answers the save dialog first (stubFileDialogs). */
  async export(): Promise<void> {
    await expect(this.root).toBeVisible();
    await this.exportButton.click();
  }
}
