import { describe, expect, it } from 'vitest';

import { CORE_EVENTS } from '#contracts/index';
import { handoffSpec } from '#contracts/handoffs';
import { ImagePlanRequestSchema, ImagePlanSchema } from '../image-runs';
import { SiteImageDigestSchema, SiteImageReferenceSchema } from '#contracts/oci-image';
import { SITES_METHODS } from '../methods';
import { SitesProjectSectionSchema } from '../recipe';
import { SITES_REASONS, SiteSchema } from '../sites';

// Image sites (review Phase 3 plan §3.5; brief 2026-11-14, B5; 2.73.0): a pull request's image, run by digest only,
// from a registry host the runtime can't mistake for Docker Hub, untrusted: its plan names the digest, the runtime, the
// port and every env value that goes in, and no secret does.

const digest = `sha256:${'ab'.repeat(32)}`;
const reference = 'ghcr.io/acme/shop';

describe('an image reference', () => {
  it('names a registry host and a path, never a tag or a digest', () => {
    for (const ok of [
      'ghcr.io/acme/shop',
      'registry.gitlab.com/acme/shop/web',
      'registry.example.com:5000/team/app',
      'localhost:5000/app',
      'ghcr.io/acme/my_app-2.web',
    ])
      expect(SiteImageReferenceSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      'acme/shop', // Docker Hub's namespace, by default
      'shop',
      'ghcr.io/acme/shop:latest',
      `ghcr.io/acme/shop@${digest}`,
      'GHCR.io/acme/shop',
      'https://ghcr.io/acme/shop',
      'ghcr.io/../shop',
      'ghcr.io/acme shop',
      'ghcr.io/',
      '-ghcr.io/acme',
    ])
      expect(SiteImageReferenceSchema.safeParse(bad).success, bad).toBe(false);
  });

  it('is pulled by a sha256 digest only', () => {
    expect(SiteImageDigestSchema.safeParse(digest).success).toBe(true);
    for (const bad of [
      'latest',
      `sha256:${'a'.repeat(63)}`,
      `sha256:${'A'.repeat(64)}`,
      `sha512:${'a'.repeat(128)}`,
    ])
      expect(SiteImageDigestSchema.safeParse(bad).success, bad).toBe(false);
  });
});

describe('the image plan', () => {
  const plan = {
    planId: 'c'.repeat(64),
    site: { name: 'pr-42-image', slug: 'pr-42-image', url: 'http://pr-42-image.shop.localhost:8180' },
    reference,
    digest,
    registry: 'ghcr.io',
    runtime: 'docker',
    containerPort: 8080,
    env: [{ key: 'APP_ENV', value: 'preview' }],
    healthPath: '/up',
    pullRequest: { number: 42, author: 'bob', fork: false },
    replaces: null,
    approval: { riskClass: 'execute', rung: 'confirm', typedText: null },
    warnings: ['secretsWithheld'],
  };

  it('names the digest, the runtime, the port and every env value that goes in', () => {
    expect(ImagePlanSchema.safeParse(plan).success).toBe(true);
    expect(ImagePlanSchema.safeParse({ ...plan, replaces: { digest } }).success).toBe(true);
    for (const patch of [
      { reference: 'ghcr.io/acme/shop:pr-42' },
      { digest: 'latest' },
      { runtime: 'nerdctl' },
      { containerPort: 0 },
      { healthPath: 'up' },
      { healthPath: '//evil.example.com' },
      { warnings: ['secretsPassed'] },
    ])
      expect(ImagePlanSchema.safeParse({ ...plan, ...patch }).success, JSON.stringify(patch)).toBe(false);
  });

  it('is asked for with the Project, the reference, the digest and the pull request, and nothing else', () => {
    const request = {
      projectId: 'p1',
      reference,
      digest,
      pullRequest: { number: 42, author: 'bob', fork: true },
    };
    expect(ImagePlanRequestSchema.safeParse(request).success).toBe(true);
    expect(ImagePlanRequestSchema.safeParse({ ...request, env: { SECRET: 'x' } }).success).toBe(false);
    expect(ImagePlanRequestSchema.safeParse({ ...request, reference: `${reference}:latest` }).success).toBe(
      false,
    );
  });

  it('has its methods and events, as a branch run has', () => {
    for (const name of ['sites.images.plan', 'sites.images.apply', 'sites.images.cancel'] as const)
      expect(SITES_METHODS[name].impl, name).toBe('13.24');
    expect(SITES_METHODS['sites.images.apply'].params.safeParse({ planId: 'c'.repeat(64) }).success).toBe(
      true,
    );
    expect(SITES_METHODS['sites.images.apply'].params.safeParse({ planId: 'not a plan' }).success).toBe(
      false,
    );
    for (const name of ['sites.images.progress', 'sites.images.finished'] as const)
      expect(CORE_EVENTS[name].routing, name).toBe('origin');
    expect(SITES_REASONS).toContain('imagePullFailed');
    expect(SITES_REASONS).toContain('imageUnhealthy');
  });
});

describe('the record and the project file', () => {
  it('keeps a site’s image, null for any other site', () => {
    expect(SiteSchema.shape.image.parse(undefined)).toBeNull();
    const image = { reference, digest, pulledAt: '2026-11-14T10:00:00.000Z', pullRequest: 42 };
    expect(SiteSchema.shape.image.safeParse(image).success).toBe(true);
    expect(SiteSchema.shape.image.safeParse({ ...image, digest: 'latest' }).success).toBe(false);
  });

  it('takes the image’s port, non-secret env and health path, and never APP_ENV or a secret', () => {
    const section = (image: unknown) => SitesProjectSectionSchema.safeParse({ image }).success;
    expect(section({ port: 3000, env: { FEATURE_FLAGS: 'beta' }, healthPath: '/up' })).toBe(true);
    expect(section({})).toBe(true);
    for (const bad of [
      { port: 70_000 },
      { env: { APP_ENV: 'production' } },
      { env: { DB_PASSWORD: 'x' } },
      { env: { NOTE: 'two\nlines' } },
      { healthPath: 'up' },
      { healthPath: '/a b' },
    ])
      expect(section(bad), JSON.stringify(bad)).toBe(false);
  });

  it('hands over the image by digest, through a link, and runs nothing on arrival', () => {
    const spec = handoffSpec('sites.runImage');
    expect(spec?.link).toBe(true);
    expect(spec?.payload.safeParse({ reference, digest }).success).toBe(true);
    expect(spec?.payload.safeParse({ reference: `${reference}:latest`, digest }).success).toBe(false);
    expect(spec?.payload.safeParse({ reference, digest, run: true }).success).toBe(false);
  });
});
