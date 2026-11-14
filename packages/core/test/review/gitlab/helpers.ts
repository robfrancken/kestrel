import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { createGitHubApi } from '#core/applets/review/github/client';
import { createGitLabApi } from '#core/applets/review/gitlab/client';
import { createReviewService, type ReviewService } from '#core/applets/review/service';
import { silentLogger } from '#core/server/logger';
import { createTimelineService } from '#core/timeline/service';
import { harness, type Harness } from '../../accounts/helpers';

// Review Phase 3 PR 4's tests: the review service on the real GitLab client, the accounts service and the fake GitLab
// (test/fake-gitlab), signed in with a personal access token: ana's (a Developer) unless another user's is given.

export interface GitLabReview {
  h: Harness;
  accountId: string;
  review: ReviewService;
  signal: AbortSignal;
}

export const storefront = { host: 'gitlab.com', owner: 'acme/web', name: 'storefront' };
export const shop = { host: 'gitlab.com', owner: 'acme', name: 'shop' };
export const sha = (c: string): string => c.repeat(40);

export async function gitlabReview(token = 'glpat-ana'): Promise<GitLabReview> {
  const h = await harness();
  const account = await h.service.addToken({ kind: 'gitlab', token });
  const events = { broadcast() {}, toOrigin() {} };
  const now = () => new Date();
  const clients = { github: createGitHubApi(h.service), gitlab: createGitLabApi(h.service) };
  let ids = 0;
  const review = createReviewService({
    store: h.store,
    events,
    logger: silentLogger,
    timeline: createTimelineService({ store: h.store, events, logger: silentLogger, now }),
    notifications: {
      post: (input) => ({ ...input, id: `ntf-${++ids}`, at: now().toISOString(), read: false }),
    },
    accounts: h.service,
    hosting: (kind) => clients[kind],
    os: 'macOS 26',
    now,
    newId: () => `id-${++ids}`,
    evidenceDir: path.join(mkdtempSync(path.join(tmpdir(), 'suite-gitlab-review-')), 'evidence'),
    // GitLab's review never asks AI for steps here.
    suggester: {
      preview: () => {
        throw suiteError('UNSUPPORTED', 'AI steps are not asked for in these tests');
      },
    },
  });
  return { h, accountId: account.id, review, signal: AbortSignal.timeout(10_000) };
}

/** Another user's own call to the fake GitLab: their approval, note or status. */
export const as = (
  h: Harness,
  user: string,
  method: string,
  apiPath: string,
  body?: unknown,
): Promise<Response> =>
  fetch(`${h.gitlab.url}/api/v4${apiPath}`, {
    method,
    headers: {
      authorization: user.startsWith('glbot-') ? `Bearer ${user}` : `Bearer glpat-${user}`,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** The POSTs and PUTs the core sent, in order, as `METHOD path`. */
export const writes = (h: Harness): string[] =>
  h.gitlab.requests
    .filter((r) => r.method !== 'GET' && r.auth !== 'none')
    .map((r) => `${r.method} ${r.path}`);
