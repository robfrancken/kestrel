import { expect, type Locator, type Page } from '@playwright/test';
import type { EngineId } from '@suite/contracts';

// The connection form (WP 1.11): engine, identity, driver fields, secrets, SSH hops, test and save.

export interface HopFields {
  alias?: string;
  host?: string;
  port?: number;
  user?: string;
  auth?: 'auto' | 'password' | 'key' | 'agent' | 'keyboardInteractive';
  keyFile?: string;
}

export class ConnectionForm {
  readonly dialog: Locator;
  readonly body: Locator;
  readonly testResult: Locator;
  readonly testError: Locator;

  constructor(readonly page: Page) {
    this.dialog = page.getByTestId('connections.form');
    this.body = page.getByTestId('connections.form.body');
    this.testResult = page.getByTestId('connections.test.result');
    this.testError = page.getByTestId('connections.test.error');
  }

  async engine(engine: EngineId): Promise<void> {
    const radio = this.page.getByTestId(`connections.form.engine.${engine}`);
    await radio.click();
    await expect(radio).toHaveAttribute('aria-checked', 'true');
  }

  async name(name: string): Promise<void> {
    await this.page.getByTestId('connections.form.name').fill(name);
  }

  /** The environment tags the form offers. */
  async environments(): Promise<string[]> {
    return this.page
      .getByTestId('connections.form.environment')
      .getByRole('option')
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  }

  async environment(environment: string): Promise<void> {
    await this.page.getByTestId('connections.form.environment').selectOption(environment);
  }

  /** A driver field by its descriptor key: `host`, `port`, `file`, `options.create`… */
  field(key: string): Locator {
    return this.page.getByTestId(`connections.form.field.${key}`);
  }

  async fill(fields: Record<string, string | number>): Promise<void> {
    for (const [key, value] of Object.entries(fields)) await this.field(key).fill(String(value));
  }

  /** Shows the advanced driver fields (SQLite's "create the file", MySQL's socket…). */
  async showAdvanced(): Promise<void> {
    const toggle = this.page.getByTestId('connections.form.advanced');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  }

  /** Turns a boolean driver field on or off. */
  async setSwitch(key: string, on: boolean): Promise<void> {
    const control = this.field(key);
    if (((await control.getAttribute('aria-checked')) === 'true') !== on) await control.click();
  }

  async password(value: string, policy?: 'store' | 'ask'): Promise<void> {
    await this.page.getByTestId('connections.form.secret.dbPassword').fill(value);
    if (policy) await this.page.getByTestId('connections.form.secret.dbPassword.policy').selectOption(policy);
  }

  /** Turns SSH on and fills the hops; the first hop exists once SSH is on. */
  async ssh(hops: HopFields[]): Promise<void> {
    const enabled = this.page.getByTestId('connections.form.ssh.enabled');
    if ((await enabled.getAttribute('aria-checked')) !== 'true') await enabled.click();
    for (const [index, hop] of hops.entries()) {
      if (index > 0) await this.page.getByTestId('connections.form.ssh.add').click();
      const id = (field: string): Locator => this.page.getByTestId(`connections.form.ssh.${index}.${field}`);
      if (hop.alias !== undefined) await id('alias').fill(hop.alias);
      if (hop.host !== undefined) await id('host').fill(hop.host);
      if (hop.port !== undefined) await id('port').fill(String(hop.port));
      if (hop.user !== undefined) await id('user').fill(hop.user);
      if (hop.auth !== undefined) await id('auth').selectOption(hop.auth);
      if (hop.keyFile !== undefined) await id('keyFile').fill(hop.keyFile);
    }
  }

  /** Clicks "Test" without waiting: an SSH test asks for host keys first. */
  async startTest(): Promise<void> {
    await this.page.getByTestId('connections.form.test').click();
  }

  /** The test's outcome, once shown: its steps or its error. */
  testOutcome(): Locator {
    return this.testResult.or(this.testError).first();
  }

  /** Runs "Test" and waits for its outcome; returns the result panel. */
  async test(): Promise<Locator> {
    await this.page.getByTestId('connections.form.test').click();
    await expect(this.testResult.or(this.testError).first()).toBeVisible();
    return this.testResult;
  }

  async save(): Promise<void> {
    await this.page.getByTestId('connections.form.save').click();
    await expect(this.dialog).toBeHidden();
  }

  async cancel(): Promise<void> {
    await this.page.getByTestId('connections.form.cancel').click();
    await expect(this.dialog).toBeHidden();
  }

  /** Pastes a connection URL (or a file path) into "Paste a URL" and applies it. */
  async pasteUrl(url: string): Promise<void> {
    const input = this.page.getByTestId('connections.form.importUrl.input');
    if (!(await input.isVisible())) await this.page.getByTestId('connections.form.importUrl').click();
    await input.fill(url);
    await this.page.getByTestId('connections.form.importUrl.apply').click();
    await expect(input).toBeHidden();
  }

  /** The engine radio that is checked. */
  selectedEngine(): Locator {
    return this.dialog.locator('[data-testid^="connections.form.engine."][aria-checked="true"]');
  }

  async tls(
    mode: string,
    files: { caFile?: string; certFile?: string; keyFile?: string } = {},
  ): Promise<void> {
    await this.page.getByTestId('connections.form.tls.mode').selectOption(mode);
    for (const [key, value] of Object.entries(files))
      await this.page.getByTestId(`connections.form.tls.${key}`).fill(value);
  }

  tlsMode(): Locator {
    return this.page.getByTestId('connections.form.tls.mode');
  }

  async color(color: string): Promise<void> {
    await this.page.getByTestId(`connections.form.color.${color}`).click();
  }

  /** The test result's steps, in order. */
  testSteps(): Locator {
    return this.testResult.locator('[data-testid^="connections.test.step."]');
  }

  /** The "saved" marker of a stored secret, shown instead of its value. */
  secretSaved(key = 'dbPassword'): Locator {
    return this.page.getByTestId(`connections.form.secret.${key}.saved`);
  }

  secret(key = 'dbPassword'): Locator {
    return this.page.getByTestId(`connections.form.secret.${key}`);
  }

  /** The warning shown when the OS has no proper secret store (Linux `basic_text`). */
  weakSecretsWarning(): Locator {
    return this.page.getByTestId('connections.form.weakSecrets');
  }
}
