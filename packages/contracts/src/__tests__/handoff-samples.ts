// A valid payload for every hand-off catalogue entry (suite principles §5.3), shared by the hand-off and link tests.
const table = { connectionId: 'c1', database: 'shop', schema: 'public', name: 'orders', kind: 'table' };

export const HANDOFF_SAMPLES: Record<string, unknown> = {
  'database.openSqlWithPlan': { sql: 'select * from orders where id = ?', bindings: [1], mode: 'plan' },
  'database.openSqlAtError': {
    sql: 'select * fro orders',
    bindings: ['a', 2, true, null],
    position: { offset: 9, line: 1, column: 10 },
  },
  'code.explainInDatabase': { runId: 'r1', queryIndex: 0 },
  'code.openFailingSql': { runId: 'r1' },
  'code.newScratchpad': { code: 'User::find(1);', level: 'dryRun', name: 'Fix order 7' },
  'database.inspectRowAsModel': { table, key: { id: 7 } },
  'database.fixThroughApp': { table, where: 'id = 7', changes: { status: 'paid' } },
  'sites.openProject': { rootPath: '/Users/me/code/shop' },
  'database.createConnectionFromEnv': {},
  'sites.openRequest': { requestId: 'q1' },
  'review.testPullRequest': { pr: 'https://github.com/acme/shop/pull/42' },
  'sites.runBranch': {
    branch: 'pr-42',
    remoteRef: 'refs/pull/42/head',
    pullRequest: { number: 42, author: 'bob', fork: true },
  },
  'sites.openSite': {},
  'sites.resetBranchDatabase': { siteId: 's1' },
  'review.openFinding': { findingId: 'f1' },
  'deploy.previewMigrations': { siteId: 's1' },
  'database.openSqlReview': { sql: 'drop table orders', flags: [{ statement: 0, reason: 'drop' }] },
  'database.compareSchemas': { environments: ['staging', 'production'] },
  'deploy.openFailedDeploy': { deployId: 'd1' },
  'database.openConnection': {},
  'deploy.runSmokeChecks': { deployId: 'd1' },
  'review.approvalFor': { branch: 'main' },
  'database.cloneTables': { fromEnv: 'staging', toEnv: 'local', tables: ['orders'] },
  'sites.compareEnvironment': {},
  'shell.openInEditor': { path: 'app/Models/User.php', line: 12, column: 3, remoteRoot: '/var/www/shop' },
  'shell.openTimeline': { filter: { environmentKey: 'production', kind: 'deploy' } },
};
