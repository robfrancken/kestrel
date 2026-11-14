import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SAFETY_LADDER,
  SuiteErrorException,
  SETTING_KEYS,
  SettingsSchema,
  defaultSettings,
  NON_PORTABLE_SETTINGS,
  parseSettingValue,
  SYNC_SETTING_KEYS,
} from '../index';

describe('settings (spec 02 §11)', () => {
  it('defaults every key as the spec table says', () => {
    expect(defaultSettings()).toEqual({
      'appearance.theme': 'system',
      'appearance.lightTheme': 'graphite-light',
      'appearance.darkTheme': 'graphite',
      'appearance.density': 'compact',
      'appearance.uiFontSize': 14,
      'appearance.shape': 'crisp',
      'appearance.reducedMotion': false,
      'startup.restoreTabs': true,
      'updates.autoCheck': true,
      'updates.channel': 'stable',
      'editor.fontFamily': '',
      'editor.fontSize': 13,
      'editor.tabSize': 2,
      'editor.lineNumbers': true,
      'editor.wordWrap': false,
      'editor.autocomplete': true,
      'editor.keyBindings': 'default',
      'editor.formatKeywordCase': 'upper',
      'grid.fontFamily': '',
      'grid.fontSize': 12,
      'grid.nullText': 'NULL',
      'grid.pageSize': 1000,
      'grid.rowNumbers': true,
      'grid.alternateRows': true,
      'query.maxResultRows': 1_000_000,
      'query.stopOnError': true,
      'query.statementTimeoutSeconds': 0,
      'query.confirmCloseWithTransaction': true,
      'history.maxEntries': 100_000,
      'history.retentionDays': 180,
      'connections.connectTimeoutSeconds': 15,
      'connections.sshKeepaliveSeconds': 15,
      'connections.maxSessions': 8,
      'safety.defaultLevels': {
        local: 'confirmDestructive',
        development: 'confirmDestructive',
        testing: 'confirmDestructive',
        staging: 'confirmWrites',
        production: 'confirmWrites',
      },
      'safety.typedConfirmationForProduction': true,
      'transfer.toolPaths': {},
      'keymap.overrides': {},
      'privacy.logLevel': 'info',
      'protection.confirmTags': ['production'],
      'labs.projects': true,
      'code.timeoutSeconds': 30,
      'code.phpBinary': '',
      'code.lens.slowQueryMs': 100,
      'code.history.maxRuns': 50,
      'code.history.keepOutput': 'unprotected',
      'safety.ladder': DEFAULT_SAFETY_LADDER,
      'timeline.retention': { days: 90, maxEntries: 5000 },
      'notifications.os': true,
      'shell.editorCommand': '',
      'explain.layout': 'tree',
      'explain.widthBy': 'time',
      'explain.estimateMissFactor': 10,
      'sites.basePort': 8200,
      'sites.stopOnQuit': true,
      'sites.autoRestart': true,
      'sites.routerPort': 8180,
      'sites.worktreesFolder': '',
      'sites.containerRuntime': 'auto',
      'sites.dnsPort': 15353,
      'sites.httpsPort': 8443,
      'sites.simpleMode': false,
      'sites.idleMinutes': 0,
      'query.parameterStyles': ['colonName', 'dollarNumber', 'questionMark', 'dollarBrace'],
      'connections.ssmPluginPath': '',
      'connections.awsCliPath': '',
      'connections.kubectlPath': '',
      'connections.azCliPath': '',
      'connections.cloudSqlProxyPath': '',
      'general.language': 'system',
      'review.refreshMinutes': 5,
      'review.evidence.retentionDays': 90,
      'review.mode': 'qa',
      'deploy.historyLimit': 200,
      'monitor.focusedSeconds': 60,
      'monitor.backgroundMinutes': 5,
      'monitor.concurrency': 4,
      'monitor.maxSessions': 16,
      'monitor.logs.retentionDays': 7,
      'monitor.logs.maxMiB': 200,
      'monitor.logs.accessLines': 'errors',
      'monitor.notifications.perServerPerHour': 6,
      'monitor.rules': {
        securityUpdates: { enabled: true, days: 3, reminderDays: 7 },
        kernel: { enabled: true, reminderDays: 7 },
        serviceDown: { enabled: true },
        unreachable: { enabled: true },
        errorSpike: { enabled: true, minCount: 20, factor: 3 },
        newErrorGroup: { enabled: true, allSources: false },
        disk: { enabled: true, pct: 90 },
        memory: { enabled: true, availablePct: 10, samples: 3 },
        newLoginAddress: { enabled: true, days: 30 },
        vulnerability: { enabled: true },
        certificate: { enabled: true, days: 14, criticalDays: 3 },
        endOfLife: { enabled: true },
        hardening: { enabled: true },
        rebootFailed: { enabled: true },
        siteDown: { enabled: true },
        siteSlow: { enabled: true, p95Ms: 2000, minutes: 15 },
        diskForecast: { enabled: true, days: 14, warnDays: 7 },
      },
      'monitor.vulnerabilityData': false,
      'monitor.endOfLifeData': false,
      'monitor.vulns.source': 'api',
      'monitor.vulns.osFixableOnly': true,
      'monitor.vulns.alertDev': false,
      'capture.retentionHours': 24,
      'capture.siteMiB': 256,
      'capture.bodyKiB': 64,
      'snapshots.maxGiB': 10,
      'snapshots.autoKeep': 3,
      'snippets.library': [],
      'mcp.maxRows': 500,
      'mcp.timeoutSeconds': 30,
      'mcp.writeRowsMax': 1000,
      'mcp.monitor': false,
      'ai.maxContextTokens': 8000,
      'ai.maxOutputTokens': 2048,
      'plugins.registryUrl': '',
    });
    expect(SETTING_KEYS).toHaveLength(100);
  });

  it("bounds the monitor applet's settings, fills a rule a saved value lacks, and syncs them all (monitor §4.13)", () => {
    expect(() => parseSettingValue('monitor.focusedSeconds', 14)).toThrow();
    expect(parseSettingValue('monitor.focusedSeconds', 15)).toBe(15);
    expect(() => parseSettingValue('monitor.logs.maxMiB', 4097)).toThrow();
    expect(() => parseSettingValue('monitor.logs.accessLines', '5xx')).toThrow();
    const rules = parseSettingValue('monitor.rules', { disk: { enabled: false, pct: 80 } });
    expect(rules.disk).toEqual({ enabled: false, pct: 80 });
    expect(rules.serviceDown).toEqual({ enabled: true });
    expect(() => parseSettingValue('monitor.rules', { disk: { enabled: true, pct: 100 } })).toThrow();
    expect(() => parseSettingValue('monitor.rules', { hostKeyChanged: { enabled: false } })).toThrow();
    const monitor = SETTING_KEYS.filter((key) => key.startsWith('monitor.'));
    expect(monitor).toHaveLength(14);
    // Phase 2 (2.59.0): each computer turns on its own network use, and picks how much it downloads (§4.13).
    const perComputer = ['monitor.vulnerabilityData', 'monitor.endOfLifeData', 'monitor.vulns.source'];
    for (const key of monitor)
      expect(perComputer.includes(key) ? NON_PORTABLE_SETTINGS : SYNC_SETTING_KEYS, key).toContain(key);
    for (const key of perComputer) expect(SYNC_SETTING_KEYS, key).not.toContain(key);
  });

  it('keeps the Phase 2 data feeds off until asked, and bounds the certificate rule (monitor §4.13, MON-20)', () => {
    expect(defaultSettings()['monitor.vulnerabilityData']).toBe(false);
    expect(defaultSettings()['monitor.endOfLifeData']).toBe(false);
    expect(() => parseSettingValue('monitor.vulns.source', 'mirror')).toThrow();
    expect(parseSettingValue('monitor.vulns.source', 'offline')).toBe('offline');
    // A rule saved before Phase 2 still parses, with Phase 2's rules at their defaults.
    const old = parseSettingValue('monitor.rules', { disk: { enabled: true, pct: 90 } });
    expect(old.certificate).toEqual({ enabled: true, days: 14, criticalDays: 3 });
    expect(() =>
      parseSettingValue('monitor.rules', { certificate: { enabled: true, days: 3, criticalDays: 7 } }),
    ).toThrow();
  });

  it('names the settings an import or sync never carries, all of them real keys (WP 4.1)', () => {
    for (const key of [
      'connections.ssmPluginPath',
      'connections.awsCliPath',
      'connections.kubectlPath',
      'connections.azCliPath',
      'connections.cloudSqlProxyPath',
    ] as const)
      expect(NON_PORTABLE_SETTINGS).toContain(key);
    for (const key of NON_PORTABLE_SETTINGS) expect(SETTING_KEYS, key).toContain(key);
  });

  it('returns a fresh object every time', () => {
    const first = defaultSettings();
    first['safety.defaultLevels'].production = 'off';
    first['transfer.toolPaths']['pg_dump'] = '/x';
    expect(defaultSettings()['safety.defaultLevels'].production).toBe('confirmWrites');
    expect(defaultSettings()['transfer.toolPaths']).toEqual({});
  });

  it('validates one setting at a time', () => {
    expect(parseSettingValue('editor.fontSize', 18)).toBe(18);
    expect(
      parseSettingValue('keymap.overrides', { 'query.run': { mac: 'Mod+Enter' }, 'app.newWindow': null }),
    ).toEqual({
      'query.run': { mac: 'Mod+Enter' },
      'app.newWindow': null,
    });
    expect(() => parseSettingValue('editor.fontSize', 30)).toThrow(SuiteErrorException);
    expect(() => parseSettingValue('appearance.theme', 'sepia')).toThrow(/appearance\.theme/);
  });

  // Spec 02 §11 types both as a plain `number`; every other "unlimited / none" key allows 0, so the schema must
  // not be what forbids a privacy-conscious 0 (WP 1.7 decides what 0 means for pruning).
  it('allows 0 ("unlimited"/"forever") for the history keys', () => {
    expect(parseSettingValue('history.maxEntries', 0)).toBe(0);
    expect(parseSettingValue('history.retentionDays', 0)).toBe(0);
    expect(() => parseSettingValue('history.maxEntries', -1)).toThrow(SuiteErrorException);
    expect(() => parseSettingValue('history.retentionDays', -1)).toThrow(SuiteErrorException);
  });

  it('loads settings saved before the Projects keys existed, with their defaults', () => {
    const saved = { 'appearance.theme': 'dark', 'grid.nullText': '∅' };
    const settings = SettingsSchema.parse(saved);
    expect(settings['protection.confirmTags']).toEqual(['production']);
    expect(settings['labs.projects']).toBe(true);
    expect(parseSettingValue('protection.confirmTags', ['staging', 'production'])).toEqual([
      'staging',
      'production',
    ]);
    expect(() => parseSettingValue('protection.confirmTags', ['prod'])).toThrow(SuiteErrorException);
  });

  // Code C1b (suite integration design, maintainer amendment 2026-10-15): the Projects UI is on by default, and a saved
  // `false` keeps it off.
  it('turns the Projects UI on by default and keeps it off when saved off', () => {
    expect(SettingsSchema.parse({})['labs.projects']).toBe(true);
    expect(SettingsSchema.parse({ 'labs.projects': false })['labs.projects']).toBe(false);
    expect(parseSettingValue('labs.projects', false)).toBe(false);
  });

  it('loads settings saved before the code keys existed, with their defaults (run-code design §5)', () => {
    const settings = SettingsSchema.parse({ 'appearance.theme': 'dark', 'labs.projects': true });
    expect(settings['code.timeoutSeconds']).toBe(30);
    expect(settings['code.phpBinary']).toBe('');
  });

  it('bounds the code timeout to 1–3600 seconds', () => {
    expect(parseSettingValue('code.timeoutSeconds', 1)).toBe(1);
    expect(parseSettingValue('code.timeoutSeconds', 3600)).toBe(3600);
    for (const value of [0, 3601, 1.5])
      expect(() => parseSettingValue('code.timeoutSeconds', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    expect(parseSettingValue('code.phpBinary', '/opt/homebrew/bin/php')).toBe('/opt/homebrew/bin/php');
  });

  it('loads settings saved before the query-lens keys existed, with their defaults (query-lens design §7)', () => {
    const settings = SettingsSchema.parse({ 'code.timeoutSeconds': 60, 'code.phpBinary': '/usr/bin/php' });
    expect(settings['code.lens.slowQueryMs']).toBe(100);
    expect(settings['code.history.maxRuns']).toBe(50);
    expect(settings['code.history.keepOutput']).toBe('unprotected');
  });

  it('bounds the slow-query threshold to 1–600 000 ms and the kept runs to 0–500', () => {
    for (const value of [1, 600_000]) expect(parseSettingValue('code.lens.slowQueryMs', value)).toBe(value);
    for (const value of [0, 600_001, 1.5])
      expect(() => parseSettingValue('code.lens.slowQueryMs', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    for (const value of [0, 500]) expect(parseSettingValue('code.history.maxRuns', value)).toBe(value);
    for (const value of [-1, 501, 2.5])
      expect(() => parseSettingValue('code.history.maxRuns', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });

  it('keeps the values of all runs, unprotected ones or none', () => {
    for (const value of ['all', 'unprotected', 'none'])
      expect(parseSettingValue('code.history.keepOutput', value)).toBe(value);
    for (const value of ['some', 'All', null])
      expect(() => parseSettingValue('code.history.keepOutput', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });

  it('offers default or Vim key bindings, default for settings saved before the key existed (database 1.x §5.2)', () => {
    expect(SettingsSchema.parse({ 'editor.fontSize': 14 })['editor.keyBindings']).toBe('default');
    expect(parseSettingValue('editor.keyBindings', 'vim')).toBe('vim');
    expect(parseSettingValue('editor.keyBindings', 'default')).toBe('default');
    for (const value of ['emacs', 'Vim', null])
      expect(() => parseSettingValue('editor.keyBindings', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });

  it('fills defaults for missing theme keys (theming design §3)', () => {
    const settings = SettingsSchema.parse({ 'appearance.theme': 'dark' });
    expect(settings['appearance.lightTheme']).toBe('graphite-light');
    expect(settings['appearance.darkTheme']).toBe('graphite');
  });

  // Design-language design DL1, DL3, DL4 and §2.4; the D1 plan's Review Focus 1.
  it('loads settings saved before the design language', () => {
    const before = SettingsSchema.parse({
      'appearance.theme': 'dark',
      'appearance.lightTheme': 'light',
      'appearance.darkTheme': 'dark',
    });
    expect(before['appearance.lightTheme']).toBe('graphite-light');
    expect(before['appearance.darkTheme']).toBe('graphite');
    expect(before['appearance.shape']).toBe('crisp');
    expect(before['appearance.reducedMotion']).toBe(false);
    const empty = SettingsSchema.parse({});
    expect(empty['appearance.lightTheme']).toBe('graphite-light');
    expect(empty['appearance.darkTheme']).toBe('graphite');
    expect(parseSettingValue('appearance.darkTheme', 'dark')).toBe('graphite');
    expect(parseSettingValue('appearance.shape', 'soft')).toBe('soft');
    expect(parseSettingValue('appearance.reducedMotion', true)).toBe(true);
    for (const [key, value] of [
      ['appearance.shape', 'round'],
      ['appearance.reducedMotion', 'yes'],
    ] as const)
      expect(() => parseSettingValue(key, value)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('keeps the appearance keys together, shape and reduced motion after the font size', () => {
    expect(SETTING_KEYS.slice(0, 7)).toEqual([
      'appearance.theme',
      'appearance.lightTheme',
      'appearance.darkTheme',
      'appearance.density',
      'appearance.uiFontSize',
      'appearance.shape',
      'appearance.reducedMotion',
    ]);
  });

  it('validates theme ids', () => {
    expect(parseSettingValue('appearance.darkTheme', 'nord')).toBe('nord');
    expect(parseSettingValue('appearance.lightTheme', 'custom:Midnight')).toBe('custom:Midnight');
    for (const value of ['custom:../x', 'purple', 'custom:a/b'])
      expect(() => parseSettingValue('appearance.darkTheme', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });

  it('loads a 2.11 settings file, with the EXPLAIN keys at their defaults (WP 4.1)', () => {
    const settings = SettingsSchema.parse({
      'appearance.theme': 'dark',
      'shell.editorCommand': 'code -g {path}',
    });
    expect(settings['explain.layout']).toBe('tree');
    expect(settings['explain.widthBy']).toBe('time');
    expect(settings['explain.estimateMissFactor']).toBe(10);
    expect(parseSettingValue('explain.layout', 'flame')).toBe('flame');
    for (const factor of [1, 1001, 2.5])
      expect(() => parseSettingValue('explain.estimateMissFactor', factor), String(factor)).toThrow();
    // Query lens C8b: nothing remembers ANALYZE.
    expect(SETTING_KEYS.filter((key) => /analy[sz]e/i.test(key))).toEqual([]);
  });

  it('loads settings saved before the suite principles keys existed, with their defaults (§4.2, §6, §7, §5.3)', () => {
    const settings = SettingsSchema.parse({
      'appearance.theme': 'dark',
      'protection.confirmTags': ['staging'],
    });
    expect(settings['safety.ladder']).toEqual({
      local: {
        write: 'allow',
        destructive: 'confirm',
        execute: 'allow',
        deploy: 'allow',
        provision: 'confirm',
        readOnlyByDefault: false,
      },
      development: {
        write: 'allow',
        destructive: 'confirm',
        execute: 'allow',
        deploy: 'allow',
        provision: 'confirm',
        readOnlyByDefault: false,
      },
      testing: {
        write: 'allow',
        destructive: 'confirm',
        execute: 'allow',
        deploy: 'allow',
        provision: 'confirm',
        readOnlyByDefault: false,
      },
      staging: {
        write: 'confirm',
        destructive: 'typed',
        execute: 'confirm',
        deploy: 'confirm',
        provision: 'confirm',
        readOnlyByDefault: false,
      },
      production: {
        write: 'preview',
        destructive: 'typed',
        execute: 'confirm',
        deploy: 'typed',
        provision: 'typed',
        readOnlyByDefault: true,
      },
    });
    expect(settings['timeline.retention']).toEqual({ days: 90, maxEntries: 5000 });
    expect(settings['notifications.os']).toBe(true);
    expect(settings['shell.editorCommand']).toBe('');
    expect(settings['protection.confirmTags']).toEqual(['staging']);
  });

  it('returns a fresh, unfrozen ladder every time', () => {
    const first = defaultSettings();
    first['safety.ladder'].production.write = 'block';
    expect(defaultSettings()['safety.ladder'].production.write).toBe('preview');
    expect(DEFAULT_SAFETY_LADDER.production.write).toBe('preview');
  });

  it('validates the ladder: every tag, every class, only rungs', () => {
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER);
    ladder.staging.execute = 'typed';
    expect(parseSettingValue('safety.ladder', ladder).staging.execute).toBe('typed');
    const missingTag: Record<string, unknown> = structuredClone(DEFAULT_SAFETY_LADDER);
    delete missingTag['testing'];
    const missingClass = structuredClone(DEFAULT_SAFETY_LADDER) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    delete missingClass['production']?.['provision'];
    const sometimes = {
      ...structuredClone(DEFAULT_SAFETY_LADDER),
      local: { ...DEFAULT_SAFETY_LADDER.local, write: 'sometimes' },
    };
    for (const value of [missingTag, missingClass, sometimes])
      expect(() => parseSettingValue('safety.ladder', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });

  it('bounds the timeline retention and the editor command', () => {
    expect(parseSettingValue('timeline.retention', { days: 30, maxEntries: 100 })).toEqual({
      days: 30,
      maxEntries: 100,
    });
    expect(() => parseSettingValue('timeline.retention', { days: 0, maxEntries: 5000 })).toThrow(
      SuiteErrorException,
    );
    expect(() => parseSettingValue('timeline.retention', { days: 90, maxEntries: 100_001 })).toThrow(
      SuiteErrorException,
    );
    expect(parseSettingValue('shell.editorCommand', 'code --goto {path}:{line}:{column}')).toBe(
      'code --goto {path}:{line}:{column}',
    );
    expect(parseSettingValue('shell.editorCommand', 'x'.repeat(1000))).toHaveLength(1000);
    expect(() => parseSettingValue('shell.editorCommand', 'x'.repeat(1001))).toThrow(SuiteErrorException);
    expect(() => parseSettingValue('notifications.os', 'yes')).toThrow(SuiteErrorException);
  });

  it('mcp.writeRowsMax defaults to 1,000 and refuses 0 and 100,001 (#448, 2.42.0)', () => {
    expect(defaultSettings()['mcp.writeRowsMax']).toBe(1000);
    expect(() => parseSettingValue('mcp.writeRowsMax', 0)).toThrow(SuiteErrorException);
    expect(() => parseSettingValue('mcp.writeRowsMax', 100_001)).toThrow(SuiteErrorException);
  });

  it('bounds capture and snapshots as the capture and snapshot design says (§5, §11), and the MCP and AI caps (WPs 5.18, 5.16)', () => {
    const bounds = {
      'capture.retentionHours': [1, 168],
      'capture.siteMiB': [16, 4096],
      'capture.bodyKiB': [0, 1024],
      'snapshots.maxGiB': [1, 200],
      'snapshots.autoKeep': [1, 20],
      // WP 5.18 plan Q16: rows an agent's query returns at most, and seconds it may run.
      'mcp.maxRows': [1, 5000],
      'mcp.timeoutSeconds': [1, 300],
      // #448 (2.42.0): the most rows one agent write may change; past it the write is rolled back.
      'mcp.writeRowsMax': [1, 100_000],
      // WP 5.16 plan Q16 (2.42.0): the context's estimated tokens, and the answer's.
      'ai.maxContextTokens': [1000, 200_000],
      'ai.maxOutputTokens': [256, 32_000],
    } as const;
    for (const [key, [min, max]] of Object.entries(bounds) as [
      keyof typeof bounds,
      readonly [number, number],
    ][]) {
      expect(parseSettingValue(key, min), key).toBe(min);
      expect(parseSettingValue(key, max), key).toBe(max);
      expect(() => parseSettingValue(key, min - 1), key).toThrow(SuiteErrorException);
      expect(() => parseSettingValue(key, max + 1), key).toThrow(SuiteErrorException);
      expect(() => parseSettingValue(key, min + 0.5), key).toThrow(SuiteErrorException);
    }
  });

  it('takes an https registry mirror, or http to this computer, and nothing else (WP 5.2)', () => {
    for (const value of [
      '',
      'https://mirror.example.com/registry.json',
      'http://127.0.0.1:9/x',
      'http://localhost:8/r',
    ])
      expect(parseSettingValue('plugins.registryUrl', value), value).toBe(value);
    for (const value of [
      'http://example.com/x',
      'file:///x',
      'ftp://example.com/x',
      'not a url',
      // Review of #498: no credentials in the URL.
      'https://user:pass@mirror.example.com/registry.json',
      'https://user@mirror.example.com/registry.json',
    ])
      expect(() => parseSettingValue('plugins.registryUrl', value), value).toThrow();
    expect(NON_PORTABLE_SETTINGS).toContain('plugins.registryUrl');
  });
});
