import { describe, expect, it } from 'vitest';

import {
  BUILT_IN_CHECKLIST,
  DEFAULT_CHECK_NAME,
  REVIEW_ID_PATTERN,
  ReviewChecklistSchema,
  ReviewSectionSchema,
  reviewChecklists,
  slugifyStepTitle,
} from '../index';

// Review design §3.3: the project file's `review` section, as written and normalised.

const SPEC_EXAMPLE = {
  repository: 'github.com/acme/shop',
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
      ],
    },
    {
      id: 'design',
      name: 'Design review',
      check: 'Design',
      steps: ['Spacing matches the mock-up', 'Dark mode reads well'],
    },
  ],
  gates: { production: 'required' },
};

const parse = (section: unknown) => ReviewSectionSchema.safeParse(section);
const withSteps = (steps: unknown[]) => ({ checklists: [{ id: 'c', name: 'C', steps }] });

describe('the review section (review design §3.3)', () => {
  it("accepts the spec's example and an empty section, keeping keys it doesn't know", () => {
    expect(parse(SPEC_EXAMPLE).success).toBe(true);
    expect(parse({}).success).toBe(true);
    expect(ReviewSectionSchema.parse({ later: { x: 1 } })).toEqual({ later: { x: 1 } });
  });

  it('normalises steps: string titles get slug ids, de-duplicated with -2, never clashing with given ids', () => {
    const section = ReviewSectionSchema.parse(
      withSteps(['Pay by card', 'Pay by card', { id: 'pay-by-card-3', title: 'Explicit' }, 'Pay by card']),
    );
    expect(reviewChecklists(section)[0]!.steps.map((step) => step.id)).toEqual([
      'pay-by-card',
      'pay-by-card-2',
      'pay-by-card-3',
      'pay-by-card-4',
    ]);
  });

  it("resolves each checklist's check name: its own, else the section's, else QA", () => {
    const [smoke, design] = reviewChecklists(ReviewSectionSchema.parse(SPEC_EXAMPLE));
    expect(smoke).toEqual({
      id: 'smoke',
      name: 'Smoke test',
      default: true,
      check: 'QA',
      steps: [
        {
          id: 'sign-in-as-the-seeded-admin',
          title: 'Sign in as the seeded admin',
          detail: null,
          paths: [],
          roles: [],
        },
        {
          id: 'refunds',
          title: 'Refund two orders at once',
          detail: 'Orders 1001 and 1002 are seeded as paid.',
          paths: ['app/Refunds/**', 'resources/views/refunds/**'],
          roles: [],
        },
      ],
    });
    expect(design!.check).toBe('Design');
    expect(design!.default).toBe(false);
    expect(reviewChecklists(ReviewSectionSchema.parse(withSteps(['x'])))[0]!.check).toBe(DEFAULT_CHECK_NAME);
    for (const checklist of reviewChecklists(ReviewSectionSchema.parse(SPEC_EXAMPLE)))
      expect(ReviewChecklistSchema.safeParse(checklist).success).toBe(true);
  });

  it('slugifies any title to a valid id', () => {
    expect(slugifyStepTitle('  Ünïcode — and *symbols*!  ')).toBe('unicode-and-symbols');
    expect(slugifyStepTitle('🎉🎉')).toBe('step');
    expect(slugifyStepTitle('x'.repeat(300))).toHaveLength(60);
    for (const title of ['-lead', 'A'.repeat(70) + '-', '日本語'])
      expect(slugifyStepTitle(title)).toMatch(REVIEW_ID_PATTERN);
  });

  it('enforces the limits', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `Step ${i}`);
    expect(parse(withSteps(many(100))).success).toBe(true);
    expect(parse(withSteps(many(101))).success).toBe(false);
    expect(parse(withSteps([])).success).toBe(false);
    expect(parse(withSteps(['x'.repeat(201)])).success).toBe(false);
    expect(parse(withSteps([{ title: 't', detail: 'x'.repeat(2001) }])).success).toBe(false);
    expect(parse(withSteps([{ title: 't', paths: many(51) }])).success).toBe(false);
    expect(parse(withSteps(['two\nlines'])).success).toBe(false);
    const checklists = Array.from({ length: 21 }, (_, i) => ({ id: `c${i}`, name: 'C', steps: ['x'] }));
    expect(parse({ checklists }).success).toBe(false);
    expect(parse({ checklists: [{ id: 'c', name: 'x'.repeat(81), steps: ['x'] }] }).success).toBe(false);
    for (const id of ['Upper', '-x', 'a'.repeat(65), 'a_b'])
      expect(parse({ checklists: [{ id, name: 'C', steps: ['x'] }] }).success, id).toBe(false);
  });

  it('allows at most one default checklist, and unique checklist and step ids', () => {
    const c = (id: string, extra = {}) => ({ id, name: 'C', steps: ['x'], ...extra });
    expect(parse({ checklists: [c('a', { default: true }), c('b', { default: true })] }).success).toBe(false);
    expect(parse({ checklists: [c('a'), c('a')] }).success).toBe(false);
    expect(
      parse(
        withSteps([
          { id: 's', title: 'A' },
          { id: 's', title: 'B' },
        ]),
      ).success,
    ).toBe(false);
  });

  it('refuses personal or secret keys at any depth', () => {
    expect(parse({ token: 'x' }).success).toBe(false);
    expect(parse(withSteps([{ title: 't', extra: { Password: 'x' } }])).success).toBe(false);
    expect(parse({ checklists: [{ id: 'c', name: 'C', steps: ['x'], user: 'ana' }] }).success).toBe(false);
  });

  it('takes host/owner/name for the repository and off, advisory or required for gates', () => {
    for (const repository of ['acme/shop', 'https://github.com/acme/shop', 'github.com/acme'])
      expect(parse({ repository }).success, repository).toBe(false);
    expect(parse({ repository: 'github.acme.internal/acme/shop' }).success).toBe(true);
    expect(parse({ gates: { production: 'advisory', staging: 'off' } }).success).toBe(true);
    expect(parse({ gates: { production: 'block' } }).success).toBe(false);
    expect(parse({ gates: { Production: 'off' } }).success).toBe(false);
  });

  it('ships a valid built-in smoke checklist named after the default check', () => {
    expect(ReviewChecklistSchema.parse(BUILT_IN_CHECKLIST)).toEqual(BUILT_IN_CHECKLIST);
    expect(BUILT_IN_CHECKLIST.check).toBe('QA');
    expect(new Set(BUILT_IN_CHECKLIST.steps.map((step) => step.id)).size).toBe(
      BUILT_IN_CHECKLIST.steps.length,
    );
  });
});
