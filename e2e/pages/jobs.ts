import { type Locator, type Page } from '@playwright/test';

import { Shell } from './shell';

// The jobs bottom panel (WP 2.5, panel id `jobs`): running and finished exports, imports, backups and restores.

export class JobsPanel {
  readonly shell: Shell;
  readonly body: Locator;

  constructor(readonly page: Page) {
    this.shell = new Shell(page);
    this.body = page.getByTestId('shell.panel.bottom.jobs');
  }

  async open(): Promise<Locator> {
    return this.shell.openPanel('bottom', 'jobs');
  }

  /** A job's entry, by text it shows (its title or file name). */
  job(text: string | RegExp): Locator {
    return this.body.getByRole('listitem').filter({ hasText: text });
  }

  /** Cancels a running job with its entry's Stop job button (by test id: the label has changed before). */
  cancel(text: string | RegExp): Promise<void> {
    return this.job(text)
      .getByTestId(/^transfer\.jobs\.row\..+\.cancel$/)
      .click();
  }
}
