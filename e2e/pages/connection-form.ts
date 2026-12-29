import { expect, type Locator, type Page } from '@playwright/test';
import type { EngineId } from '@suite/contracts';

import { Editor } from './editor';

// The connection form (WP 1.11), a page of the start page since UI-4a (board NebAdd): engine, identity, driver fields,
// secrets, SSH hops, startup, test and save. The driver's advanced fields, TLS, safe mode, group, colour and startup
// fold under "More", with cloud sign-in and the cloud tunnel until they are opened beside the fields; the port sits
// beside the host since #1003. All but four engines fold under "+N more". The helpers here open them when needed.

export interface HopFields {
  alias?: string;
  host?: string;
  port?: number;
  user?: string;
  auth?: 'auto' | 'password' | 'key' | 'agent' | 'keyboardInteractive';
  keyFile?: string;
}

export class ConnectionForm {
  /** The form's page (it was a dialog before UI-4a; the name stays for the specs). */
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

  /** Opens the "More" fold. */
  async more(): Promise<void> {
    const toggle = this.page.getByTestId('connections.form.more.toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }

  async engine(engine: EngineId): Promise<void> {
    const radio = this.page.getByTestId(`connections.form.engine.${engine}`);
    const more = this.page.getByTestId('connections.form.engine.more');
    if (!(await radio.isVisible()) && (await more.isVisible())) await more.click();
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
      .getByRole('radio')
      .evaluateAll((radios) =>
        radios.map((radio) =>
          (radio.getAttribute('data-testid') ?? '').replace('connections.form.environment.', ''),
        ),
      );
  }

  async environment(environment: string): Promise<void> {
    await this.page.getByTestId(`connections.form.environment.${environment}`).click();
  }

  /** A driver field by its descriptor key: `host`, `port`, `file`, `options.create`… */
  field(key: string): Locator {
    return this.page.getByTestId(`connections.form.field.${key}`);
  }

  async fill(fields: Record<string, string | number>): Promise<void> {
    for (const [key, value] of Object.entries(fields)) {
      if (!(await this.field(key).isVisible())) await this.more();
      await this.field(key).fill(String(value));
    }
  }

  /**
   * Chooses a file as the user does, so the core may use it for what the field is for (ROB-121): with the field's
   * Browse…, or its New… for a SQLite file to create, once the test answered the dialog (stubFileDialogs); waits for
   * the field to show `filePath`. `field` is its test id under the form: `field.file`, `tls.caFile`, `ssh.0.keyFile`.
   */
  async chooseFile(field: string, filePath: string, button: 'browse' | 'new' = 'browse'): Promise<void> {
    await this.page.getByTestId(`connections.form.${field}.${button}`).click();
    await expect(this.page.getByTestId(`connections.form.${field}`)).toHaveValue(filePath);
  }

  /** Shows the advanced driver fields (SQLite's "create the file", MySQL's socket…), under "More". */
  async showAdvanced(): Promise<void> {
    await this.more();
  }

  /** Turns a boolean driver field on or off. */
  async setSwitch(key: string, on: boolean): Promise<void> {
    const control = this.field(key);
    if (!(await control.isVisible())) await this.more();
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

  /**
   * Runs "Test" on a file New… named that nothing has made yet: the test opens nothing, which would make it, and says
   * Save makes it (#962, hunt 5 design call 9).
   */
  async testNewFile(): Promise<void> {
    await expect(await this.test()).toContainText("The file doesn't exist yet. Save creates it.");
  }

  async save(): Promise<void> {
    await this.page.getByTestId('connections.form.save').click();
    await expect(this.dialog).toBeHidden();
  }

  /** The page's main action: saves, then opens the connection in this window. */
  async saveAndOpen(): Promise<void> {
    await this.page.getByTestId('connections.form.saveAndConnect').click();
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
    await this.more();
    await this.page.getByTestId('connections.form.tls.mode').selectOption(mode);
    for (const [key, value] of Object.entries(files))
      await this.page.getByTestId(`connections.form.tls.${key}`).fill(value);
  }

  /** The TLS mode select; call `more()` first, it folds under "More". */
  tlsMode(): Locator {
    return this.page.getByTestId('connections.form.tls.mode');
  }

  async color(color: string): Promise<void> {
    await this.more();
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

  // The Startup section (WP 10.5, database 1.x §7.1): startup SQL (CONN-11) and the pre-connect command (CONN-12).

  /** Expands the Startup section, collapsed by default. */
  async openStartup(): Promise<void> {
    await this.more();
    const sql = this.page.getByTestId('connections.form.startup.sql');
    if (!(await sql.isVisible())) await this.page.getByTestId('connections.form.startup.toggle').click();
    await expect(sql).toBeVisible();
  }

  /** Replaces the startup SQL by typing it into its editor. */
  async startupSql(sql: string): Promise<void> {
    await this.openStartup();
    await new Editor(this.page, this.page.getByTestId('connections.form.startup.sql')).type(sql);
  }

  /** "1 statement, allowed" (or the count) under the startup SQL, shown once it is checked and has no problem. */
  startupAllowed(): Locator {
    return this.page.getByTestId('connections.form.startup.allowed');
  }

  /** The section's one-line summary of what is set ("Startup SQL: 1 statement · Pre-connect: node"). */
  startupSummary(): Locator {
    return this.page.getByTestId('connections.form.startup.summary');
  }

  /**
   * Turns on "Run a command before connecting" and fills it in: the command, one input per argument (appended to any
   * already there) and what its output is used for.
   */
  async preConnect(command: {
    command: string;
    args?: string[];
    output?: 'password' | 'credentials' | 'none';
  }): Promise<void> {
    await this.openStartup();
    const id = (field: string): Locator => this.page.getByTestId(`connections.form.preConnect.${field}`);
    const enabled = id('enabled');
    if ((await enabled.getAttribute('aria-checked')) !== 'true') await enabled.click();
    await id('command').fill(command.command);
    const added = await this.page.getByTestId(/^connections\.form\.preConnect\.args\.\d+$/).count();
    for (const [offset, arg] of (command.args ?? []).entries()) {
      await id('args.add').click();
      await id(`args.${added + offset}`).fill(arg);
    }
    if (command.output !== undefined) {
      const radio = id(`output.${command.output}`);
      if ((await radio.getAttribute('aria-checked')) !== 'true') await radio.click();
      await expect(radio).toHaveAttribute('aria-checked', 'true');
    }
  }
}
