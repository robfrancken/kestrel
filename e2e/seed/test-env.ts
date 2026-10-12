// `@suite/test-env` is an ES module that uses `import.meta`, while Playwright loads e2e/ as CommonJS (see
// e2e/package.json). A dynamic import keeps it an ES module.

type TestEnv = typeof import('@suite/test-env');

let loaded: Promise<TestEnv> | null = null;

export function testEnv(): Promise<TestEnv> {
  loaded ??= import('@suite/test-env');
  return loaded;
}
