import { SITE_CHECK_IDS, SITE_PROBLEMS, type SiteCheck } from '@suite/contracts';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import { checkText } from '../composables/health';
import catalog from '../locales/en.json';

// Local sites design §10.4: every check the core or the mock can send has its sentence, so the Overview never shows
// a raw key, the health ladder's rungs (2.28.0) included, and every problem has its own.

describe('the checks’ text', () => {
  it('has a sentence for every check in every state it shows, and for every problem', () => {
    const checks: Record<string, Record<string, string>> = catalog.sites.check;
    for (const id of SITE_CHECK_IDS)
      for (const state of ['ok', 'warning', 'problem'])
        expect(checks[id]?.[state], `sites.check.${id}.${state}`).toBeTruthy();
    const problems: Record<string, string> = catalog.sites.problem;
    for (const problem of SITE_PROBLEMS) expect(problems[problem], `sites.problem.${problem}`).toBeTruthy();
  });

  it('says the trustProxies warning with the values the core sends: the line to add, no blank', () => {
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
    // The row exactly as the core's trustProxiesRow (checks.ts) and the mock build it.
    const row: SiteCheck = {
      id: 'trustProxies',
      process: null,
      state: 'warning',
      problem: 'proxiesNotTrusted',
      values: { snippet: "->trustProxies(at: '127.0.0.1')" },
      action: null,
    };
    const text = checkText((key, values) => i18n.global.t(key, values), row);
    expect(text).toContain("->trustProxies(at: '127.0.0.1')");
    expect(text).toContain('bootstrap/app.php');
    expect(text).not.toMatch(/[{}]|\s[.,]/);
  });
});
