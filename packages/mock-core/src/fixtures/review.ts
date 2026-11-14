import type { ReviewSection } from '@suite/contracts';

// The mock's GitHub data (review design §5.2), shared with the fake GitHub (`@suite/fake-github`) through
// `@suite/mock-core/review-fixtures`, so the mock and the core's contract target serve the same repositories, pull
// requests and project files. github.ts says which fixture does what. Data only: Playwright loads this module through
// the fake GitHub, and can't load the runtime (Vite's import.meta.glob).

export const MOCK_HOST = 'github.com';
/** Review Phase 3 plan §6.7: the mock's GitLab, signed in with a token in the `review` scenario. */
export const MOCK_GITLAB_HOST = 'gitlab.com';

/** A GitHub user the mock signs in as, whatever the code or token. */
export const MOCK_LOGIN = { login: 'ana', name: 'Ana Lima' } as const;

/** A commit id from a short hex prefix: sha('3f2a1c0') shows as 3f2a1c0. */
export const sha = (prefix: string): string => prefix.padEnd(40, '0');

export interface MockPull {
  number: number;
  title: string;
  author: { login: string; association: string };
  headRef: string;
  headSha: string;
  baseRef: string;
  fork: boolean;
  draft: boolean;
  ageMinutes: number;
  reviewRequested: boolean;
  body: string;
  commits: number;
  changedFiles: number;
  /** Review Phase 3 plan §3.2.4: the changed file names suggested steps send; none when absent. */
  files?: string[];
  /** The head the pull request moves to once a session starts on it. */
  pushOnStart?: string;
}

/** Review Phase 2 plan §3.1: what GitHub's compare says between two commits, by `<from>...<to>` (full SHAs). */
export interface MockCompare {
  status: 'ahead' | 'behind' | 'diverged' | 'identical';
  aheadBy: number;
  files: string[];
}

/** Phase 2 plan §3.5: a required status check, and whether it is pinned to a GitHub App. */
export interface MockRequiredCheck {
  context: string;
  app: boolean;
}

/**
 * A branch's rules as GitHub shows them to someone who can read the repository: its rulesets (null when none apply),
 * and classic protection's flag and required checks (null when GitHub refuses to say).
 */
export interface MockBranchRules {
  rulesets: { reviewsRequired: number | null; dismissStale: boolean; checks: MockRequiredCheck[] } | null;
  classic: { protected: boolean; checks: MockRequiredCheck[] } | null;
}

/** Phase 2 plan §3.7: a check run (this App's, or another App's) or a commit status on a commit. */
export interface MockRecord {
  sha: string;
  kind: 'checkRun' | 'status';
  name: string;
  conclusion: 'success' | 'failure' | 'neutral';
  /** The base the sign-off recorded (its marker), or null. */
  base: string | null;
  thisApp: boolean;
  ageMinutes: number;
}

/** A pull request review: who, on which commit, with which state. */
export interface MockReview {
  number: number;
  sha: string;
  login: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';
  ageMinutes: number;
}

/** A merged pull request, for the deploy gate: its head at merge and its merge commit. */
export interface MockMergedPull extends MockPull {
  mergeSha: string;
}

export interface MockRepo {
  /** Review Phase 3 plan §6.7: a GitLab project's host and namespace; github.com and acme otherwise. */
  host?: string;
  owner?: string;
  /** GitLab: the project's external status checks, by name, and whether approvals survive new commits. */
  externalChecks?: string[];
  keepsApprovals?: boolean;
  name: string;
  defaultBranch: string;
  canPush: boolean;
  installed: boolean;
  rateLimited: boolean;
  pulls: MockPull[];
  /** Project file `review` sections by ref; refs without one have no project file. */
  sections: Record<string, unknown>;
  // Review Phase 2 (plan §3): data the mock and the fake GitHub serve the same way. All optional.
  admin?: boolean;
  /** Branch heads besides the pull requests' (the default branch's, for the gate's branch lookups). */
  branchHeads?: Record<string, string>;
  rules?: Record<string, MockBranchRules>;
  compares?: Record<string, MockCompare>;
  merged?: MockMergedPull[];
  /** Commits inside a pull request that are neither its head nor its merge: commit → pull request number. */
  commits?: Record<string, number>;
  records?: MockRecord[];
  reviews?: MockReview[];
}

const SHOP_SECTION: ReviewSection = {
  check: 'QA',
  checklists: [
    {
      id: 'smoke',
      name: 'Smoke test',
      default: true,
      steps: [
        'Sign in as the seeded admin',
        {
          id: 'refunds',
          title: 'Refund two orders at once',
          detail: 'Orders 1001 and 1002 are seeded as paid.',
          paths: ['app/Refunds/**', 'resources/views/refunds/**'],
        },
        'Totals update without a reload',
        "A refunded order shows in the customer's history",
        'The refund email is queued',
        // Review Phase 3 plan §3.2.3: a QA-only step, which a product-mode session leaves out.
        { title: 'Partial refunds keep the order open', roles: ['qa'] },
        "Nothing changes for orders that weren't paid",
      ],
    },
    {
      id: 'design',
      name: 'Design review',
      check: 'Design',
      steps: ['Spacing matches the mock-up', 'Dark mode reads well'],
    },
  ],
};

export function fixtureRepos(): MockRepo[] {
  return [
    {
      name: 'shop',
      defaultBranch: 'main',
      canPush: true,
      installed: true,
      rateLimited: false,
      sections: {
        main: SHOP_SECTION,
        'release/1.x': { checklists: [{ id: 'smoke', name: 'Smoke test', steps: [] }] },
      },
      // Phase 2: the user is an admin, main has no rules (advisory), and release/1.x's are hidden.
      admin: true,
      branchHeads: { main: sha('e1e2e3f') },
      rules: {
        main: { rulesets: null, classic: { protected: false, checks: [] } },
        'release/1.x': { rulesets: null, classic: null },
      },
      // #131 was approved at 5c4d3e2; its two new commits touch the refunds step's paths.
      compares: {
        [`${sha('5c4d3e2')}...${sha('9b8e7d1')}`]: {
          status: 'ahead',
          aheadBy: 2,
          files: ['app/Refunds/Totals.php', 'app/Tax/Vat.php'],
        },
      },
      // The deploy gate's commits: e1e2e3f merges #120 (approved), 7e7e7e0 is inside #120, d0d1d2d is a direct push.
      merged: [
        {
          number: 120,
          title: 'Add order export',
          author: { login: 'bob', association: 'CONTRIBUTOR' },
          headRef: 'feature/export',
          headSha: sha('7e7e7e1'),
          baseRef: 'main',
          fork: false,
          draft: false,
          ageMinutes: 2_880,
          reviewRequested: false,
          body: 'Exports orders as CSV.',
          commits: 2,
          changedFiles: 4,
          mergeSha: sha('e1e2e3f'),
        },
      ],
      commits: { [sha('7e7e7e0')]: 120 },
      records: [
        {
          sha: sha('7e7e7e1'),
          kind: 'checkRun',
          name: 'QA',
          conclusion: 'success',
          base: 'main',
          thisApp: true,
          ageMinutes: 2_900,
        },
        {
          sha: sha('5c4d3e2'),
          kind: 'checkRun',
          name: 'QA',
          conclusion: 'success',
          base: 'main',
          thisApp: true,
          ageMinutes: 1_500,
        },
        // Review focus 5: another App's QA check on #128 counts for nothing.
        {
          sha: sha('3f2a1c0'),
          kind: 'checkRun',
          name: 'QA',
          conclusion: 'success',
          base: 'main',
          thisApp: false,
          ageMinutes: 60,
        },
      ],
      reviews: [
        { number: 120, sha: sha('7e7e7e1'), login: 'ana', state: 'APPROVED', ageMinutes: 2_900 },
        { number: 131, sha: sha('5c4d3e2'), login: 'ana', state: 'APPROVED', ageMinutes: 1_500 },
      ],
      pulls: [
        {
          number: 128,
          title: 'Add bulk refunds',
          author: { login: 'ana-dev', association: 'MEMBER' },
          headRef: 'feature/refunds',
          headSha: sha('3f2a1c0'),
          baseRef: 'main',
          fork: false,
          draft: false,
          ageMinutes: 120,
          reviewRequested: true,
          body: 'Adds **Refund selected** to the orders list.',
          commits: 4,
          changedFiles: 12,
          files: [
            'app/Http/Controllers/RefundController.php',
            'app/Models/Refund.php',
            'resources/js/Pages/Orders/Index.vue',
            'tests/Feature/BulkRefundTest.php',
          ],
        },
        {
          number: 131,
          title: 'Fix VAT rounding',
          author: { login: 'bob', association: 'CONTRIBUTOR' },
          headRef: 'fix/vat-rounding',
          headSha: sha('9b8e7d1'),
          baseRef: 'main',
          fork: true,
          draft: false,
          ageMinutes: 1_440,
          reviewRequested: true,
          body: 'Rounds VAT per line, then sums, as HMRC asks.',
          commits: 3,
          changedFiles: 2,
        },
        {
          number: 132,
          title: 'New invoice PDF',
          author: { login: 'cy', association: 'MEMBER' },
          headRef: 'feature/invoice-pdf',
          headSha: sha('a1b2c3d'),
          baseRef: 'main',
          fork: false,
          draft: true,
          ageMinutes: 4_320,
          reviewRequested: false,
          body: '',
          commits: 7,
          changedFiles: 18,
          pushOnStart: sha('d4c3b2a'),
        },
        {
          number: 134,
          title: 'Show stock on the product page',
          author: { login: 'ana', association: 'OWNER' },
          headRef: 'feature/stock',
          headSha: sha('c0ffee1'),
          baseRef: 'release/1.x',
          fork: false,
          draft: false,
          ageMinutes: 300,
          reviewRequested: false,
          // Review Phase 2 plan §3.6: a PR template's checkboxes, one of them inside its instructions comment.
          body: [
            'Shows "In stock" or "Back soon" under the price.',
            '',
            '<!-- Tick what you checked:',
            '- [ ] Template example',
            '-->',
            '- [ ] Out-of-stock products say Back soon',
            '- [x] The badge reads well on a phone',
          ].join('\n'),
          commits: 1,
          changedFiles: 3,
        },
      ],
    },
    {
      name: 'blog',
      defaultBranch: 'main',
      canPush: false,
      installed: true,
      rateLimited: false,
      sections: {},
      pulls: [],
    },
    {
      name: 'legacy',
      defaultBranch: 'master',
      canPush: true,
      installed: false,
      rateLimited: false,
      sections: {},
      pulls: [],
    },
    {
      name: 'limits',
      defaultBranch: 'main',
      canPush: true,
      installed: true,
      rateLimited: true,
      sections: {},
      pulls: [],
    },
    {
      // Review Phase 2: no write access, a protected main, and #12 retargeted from release to main after ana's Approve.
      name: 'docs',
      defaultBranch: 'main',
      canPush: false,
      installed: true,
      rateLimited: false,
      sections: {},
      pulls: [
        {
          number: 12,
          title: 'Rewrite the install guide',
          author: { login: 'cy', association: 'MEMBER' },
          headRef: 'docs/install',
          headSha: sha('12ab34c'),
          baseRef: 'main',
          fork: false,
          draft: false,
          ageMinutes: 90,
          reviewRequested: true,
          body: 'Covers Herd, lerd and Sail.',
          commits: 3,
          changedFiles: 5,
        },
      ],
      admin: false,
      rules: {
        main: {
          rulesets: { reviewsRequired: 1, dismissStale: true, checks: [{ context: 'QA', app: true }] },
          classic: { protected: true, checks: [{ context: 'QA', app: true }] },
        },
      },
      records: [
        {
          sha: sha('12ab34c'),
          kind: 'checkRun',
          name: 'QA',
          conclusion: 'success',
          base: 'release',
          thisApp: true,
          ageMinutes: 120,
        },
      ],
      reviews: [{ number: 12, sha: sha('12ab34c'), login: 'ana', state: 'APPROVED', ageMinutes: 120 }],
    },
  ];
}

/**
 * Review Phase 3 plan §6.7: acme/web/storefront on gitlab.com, a project in a subgroup. !12 asks for the user's review
 * and the project has an external status check named QA; !14 is the user's own; !15 comes from a fork. Approvals
 * survive new commits here, so preflight warns approvalsKept.
 */
export function gitlabFixtureRepos(): MockRepo[] {
  const mr = (number: number, patch: Partial<MockPull>): MockPull => ({
    number,
    title: `Merge request ${number}`,
    author: { login: 'bob', association: 'NONE' },
    headRef: `feature/${number}`,
    headSha: sha(`${number}aa`),
    baseRef: 'main',
    fork: false,
    draft: false,
    ageMinutes: 90,
    reviewRequested: false,
    body: '',
    commits: 2,
    changedFiles: 3,
    ...patch,
  });
  return [
    {
      host: MOCK_GITLAB_HOST,
      owner: 'acme/web',
      name: 'storefront',
      defaultBranch: 'main',
      canPush: true,
      installed: true,
      rateLimited: false,
      externalChecks: ['QA'],
      keepsApprovals: true,
      sections: { main: { check: 'QA' } },
      pulls: [
        mr(12, {
          title: 'Show stock levels on product pages',
          headRef: 'feature/stock',
          reviewRequested: true,
          body: '- [ ] Out-of-stock products say Back soon',
        }),
        mr(14, { title: 'Tidy the basket', author: { login: 'ana', association: 'NONE' } }),
        mr(15, { title: 'Translate the footer', fork: true, author: { login: 'cy', association: 'NONE' } }),
      ],
    },
  ];
}
