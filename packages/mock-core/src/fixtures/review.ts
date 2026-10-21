import type { ReviewSection } from '@suite/contracts';

// The mock's GitHub data (review design §5.2), shared with the fake GitHub (`@suite/fake-github`) through
// `@suite/mock-core/review-fixtures`, so the mock and the core's contract target serve the same repositories, pull
// requests and project files. github.ts says which fixture does what. Data only: Playwright loads this module through
// the fake GitHub, and can't load the runtime (Vite's import.meta.glob).

export const MOCK_HOST = 'github.com';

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
  /** The head the pull request moves to once a session starts on it. */
  pushOnStart?: string;
}

export interface MockRepo {
  name: string;
  defaultBranch: string;
  canPush: boolean;
  installed: boolean;
  rateLimited: boolean;
  pulls: MockPull[];
  /** Project file `review` sections by ref; refs without one have no project file. */
  sections: Record<string, unknown>;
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
        'Partial refunds keep the order open',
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
          body: 'Adds **Refund selected** to the orders list.\n\n- [ ] Refunds two orders at once\n- [ ] Sends one email per order',
          commits: 4,
          changedFiles: 12,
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
          body: 'Shows "In stock" or "Back soon" under the price.',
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
  ];
}
