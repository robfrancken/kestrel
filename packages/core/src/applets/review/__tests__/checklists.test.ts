import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { harness, shop } from './fakes';

// Review design §3.3 (RV4): checklists come from the pull request's base branch's project file, read through the
// contents API at the base ref; a missing file gives none (the built-in one is used), an invalid one says why.

const file = (review: unknown) =>
  JSON.stringify({ version: 1, environments: [{ key: 'local', name: 'Local', tag: 'local' }], review });

describe('review.checklists.list', () => {
  it("reads the base ref's project file and normalises its checklists", async () => {
    const h = harness();
    const listed = await h.service.checklists(shop, 'main', h.signal);
    expect(h.github.calls).toContain(`file:.${brand.executableName}/project.json@main`);
    expect(listed.source).toEqual({ ref: 'main', sha: 'blob-main' });
    expect(listed.problem).toBeNull();
    expect(listed.check).toBe('QA');
    expect(listed.checklists.map((c) => [c.id, c.check, c.default])).toEqual([
      ['smoke', 'QA', true],
      ['design', 'Design', false],
    ]);
    expect(listed.checklists[0]?.steps.map((s) => s.id)).toEqual(['sign-in-as-the-seeded-admin', 'refunds']);
  });

  it('gives no checklists and no problem when the base ref has no project file', async () => {
    const h = harness();
    expect(await h.service.checklists(shop, 'no-such-branch', h.signal)).toEqual({
      checklists: [],
      check: 'QA',
      source: null,
      problem: null,
    });
  });

  it("takes the section's check name for every checklist that names none", async () => {
    const h = harness();
    h.github.files.set(
      'qa',
      file({ check: 'Acceptance', checklists: [{ id: 'a', name: 'A', steps: ['One'] }] }),
    );
    const listed = await h.service.checklists(shop, 'qa', h.signal);
    expect(listed.check).toBe('Acceptance');
    expect(listed.checklists[0]?.check).toBe('Acceptance');
  });

  it('takes the values as the schema reads them, trimmed', async () => {
    const h = harness();
    h.github.files.set(
      'padded',
      file({
        check: ' UAT ',
        checklists: [{ id: 'a', name: ' Smoke ', steps: ['  Loads  ', { title: ' Pays ' }] }],
      }),
    );
    const listed = await h.service.checklists(shop, 'padded', h.signal);
    expect(listed.check).toBe('UAT');
    expect(listed.checklists[0]).toMatchObject({
      name: 'Smoke',
      check: 'UAT',
      steps: [
        { id: 'loads', title: 'Loads' },
        { id: 'pays', title: 'Pays' },
      ],
    });
  });

  it('gives no checklists for a valid file without a review section', async () => {
    const h = harness();
    h.github.files.set('bare', file(undefined));
    expect(await h.service.checklists(shop, 'bare', h.signal)).toEqual({
      checklists: [],
      check: 'QA',
      source: { ref: 'bare', sha: 'blob-bare' },
      problem: null,
    });
  });

  it('names the line of a JSON syntax error', async () => {
    const h = harness();
    h.github.files.set('broken', '{\n  "version": 1,\n  "review": {,\n}\n');
    const listed = await h.service.checklists(shop, 'broken', h.signal);
    expect(listed.checklists).toEqual([]);
    expect(listed.problem).toEqual({ message: 'The project file is not valid JSON', line: 3 });
    expect(listed.source).toEqual({ ref: 'broken', sha: 'blob-broken' });
  });

  it('explains a file that is not a project file, and an invalid review section, without quoting values', async () => {
    const h = harness();
    h.github.files.set('old', JSON.stringify({ version: 2 }));
    expect((await h.service.checklists(shop, 'old', h.signal)).problem?.message).toMatch(/^version: /);

    h.github.files.set('empty', file({ checklists: [{ id: 'smoke', name: 'Smoke test', steps: [] }] }));
    const empty = await h.service.checklists(shop, 'empty', h.signal);
    expect(empty.checklists).toEqual([]);
    expect(empty.problem?.message).toBe(
      'Checklist 1 (smoke) has no steps. (review.checklists.0.steps: Too small: expected array to have >=1 items)',
    );

    h.github.files.set('secret', file({ checklists: [], token: 'ghp_secret' }));
    const secret = await h.service.checklists(shop, 'secret', h.signal);
    expect(secret.problem?.message).not.toContain('ghp_secret');
  });

  // Hunt 6, design call 15: which checklist and step, and what's wrong, in plain words, then zod's text.
  it.each([
    [
      { id: 'smoke', name: 'Smoke test', steps: ['Sign in', { detail: 'No title' }] },
      'Checklist 1 (smoke), step 2: its title is missing. (review.checklists.0.steps.1.title: ',
    ],
    [{ id: 'smoke', name: 'Smoke test', steps: ['Sign in', ''] }, 'Checklist 1 (smoke), step 2 is empty. ('],
    [{ id: 'smoke', steps: ['Sign in'] }, 'Checklist 1 (smoke): its name is missing. ('],
    // An id that doesn't fit is never quoted.
    [
      { id: 'Smoke Test', name: 'Smoke test', steps: ['Sign in'] },
      'Checklist 1: its id isn’t in the right form. (',
    ],
  ])('names the checklist and step of a problem in plain words: %j', async (checklist, start) => {
    const h = harness();
    h.github.files.set('bad', file({ checklists: [checklist] }));
    const listed = await h.service.checklists(shop, 'bad', h.signal);
    expect(listed.checklists).toEqual([]);
    expect(listed.problem?.message.startsWith(start), listed.problem?.message).toBe(true);
  });
});
