import type { ReviewSessionImage, Site } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { useReviewStore } from './review';
import { useSessionStore } from './session';
import { useBranchSiteStore } from './site';

// A pull request's image (review Phase 3 plan §3.5; 2.74.0, WP 14.19): the image CI built from the session's tested
// commit, when it passes the core's checks, or why there is none ("No image for 9b8e7d1 yet: CI hasn't built it").
// Run image hands it to sites' Run image dialog (sites.runImage), whose plan the user reads; the session then tests on
// that image site, found by the image's digest once sites has made it. Nothing runs on arrival.

/** sites registers it with its Run image dialog. */
const RUN_IMAGE = 'sites.runImage';

export const useImageSiteStore = defineStore('review.imageSite', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();
  const branchSites = useBranchSiteStore();

  const answer = shallowRef<ReviewSessionImage | null>(null);
  const site = shallowRef<Site | null>(null);
  let asked = 0;
  let resolved = 0;

  const target = computed(() => {
    const shown = sessions.session?.target;
    return shown?.kind === 'image' ? shown : null;
  });
  const image = computed(() => answer.value?.image ?? null);
  /** Whether Run image can be offered: sites is there, the repository has a Project, and CI built an image. */
  const canRun = (): boolean =>
    review.hasCommand(RUN_IMAGE) && branchSites.project !== null && image.value !== null;
  /** A designer's link asked for the image first, and there is one to run. */
  const preferred = computed(() => review.preferImage && image.value !== null);

  /** Reads the tested commit's image; an answer for another session than the one shown is dropped. */
  async function load(): Promise<void> {
    const mine = ++asked;
    const session = sessions.session;
    answer.value = null;
    if (!session) return;
    try {
      const found = await review.context().core.review.images.forSession({ sessionId: session.id });
      if (mine === asked) answer.value = found;
    } catch {
      // No image is offered: Run locally and a URL still are.
    }
  }

  /** Run image: sites' Run image dialog with the image's plan, then the session tests on its image site. */
  async function runImage(): Promise<void> {
    const pull = sessions.detail;
    const where = branchSites.project;
    const shown = image.value;
    const session = sessions.session;
    if (!pull || !where || !shown || !session) return;
    try {
      await review.context().commands.execute(RUN_IMAGE, {
        projectId: where.projectId,
        ...(where.environmentKey === null ? {} : { environmentKey: where.environmentKey }),
        payload: {
          reference: shown.reference,
          digest: shown.digest,
          pullRequest: {
            number: pull.number,
            author: pull.author.login,
            fork: pull.fork,
            headSha: session.testedSha,
          },
        },
      });
    } catch (error) {
      review.fail('review.error.runImage', error);
      return;
    }
    if (target.value?.digest !== shown.digest)
      await sessions.setTarget({
        kind: 'image',
        reference: shown.reference,
        digest: shown.digest,
        siteId: null,
      });
  }

  /** Finds the image site by its digest and keeps the session's target's site id in step with it. */
  async function resolve(): Promise<void> {
    const mine = ++resolved;
    const wanted = target.value;
    const where = branchSites.project;
    const session = sessions.session;
    if (!wanted || !where || !session) {
      site.value = null;
      return;
    }
    let found: Site | null = null;
    try {
      const listed = await review.context().core.sites.list({ projectId: where.projectId });
      found =
        listed.find((s) => s.image?.digest === wanted.digest && s.image.reference === wanted.reference) ??
        null;
    } catch {
      // sites isn't there: the target still names the image.
    }
    if (mine !== resolved) return;
    site.value = found;
    const siteId = found?.id ?? null;
    if (siteId !== wanted.siteId && session.state !== 'superseded')
      await sessions.setTarget({ ...wanted, siteId });
  }

  function listen(ctx: FeatureContext): () => void {
    const sessionKey = computed(() => {
      const session = sessions.session;
      return session ? `${session.id}\n${session.testedSha}` : null;
    });
    const targetKey = computed(() =>
      target.value ? `${target.value.digest}\n${target.value.siteId ?? ''}` : null,
    );
    const offs = [
      watch(sessionKey, () => void load(), { immediate: true }),
      watch(targetKey, () => void resolve(), { immediate: true }),
      ctx.core.on('sites.changed', () => {
        if (target.value) void resolve();
      }),
      ctx.core.on('sites.images.finished', () => {
        if (target.value) void resolve();
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return { answer, image, site, target, preferred, canRun, load, runImage, resolve, listen };
});
