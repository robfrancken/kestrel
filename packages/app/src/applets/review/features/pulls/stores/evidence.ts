import type { ReviewEvidence } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { blobOf, evidenceKey, quickRefusal, refusalOf, toBase64, toPng } from '../composables/evidence';
import { useReviewStore } from './review';
import { useSessionStore } from './session';

// The open session's screenshots (review Phase 2 plan §3.4, REVIEW-11, REVIEW-12): their metadata, what adds and
// deletes them, the viewer's place, Copy image and Export evidence…. The store holds metadata only; the bytes come
// from the core when an image is shown or copied, and live in blob URLs (composables/images.ts). Files the tester
// pastes, drops or picks are checked for type and size first, for quick feedback; the core decides from the bytes.

export const useEvidenceStore = defineStore('review.evidence', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();
  const ctx = (): ReturnType<typeof review.context> => review.context();

  /** The open session's, oldest first. */
  const items = shallowRef<ReviewEvidence[]>([]);
  /** The screenshot the viewer shows. */
  const viewing = shallowRef<string | null>(null);
  /** The session's evidence page (UI design pass v2, board AirEvidence) is shown in place of the session. */
  const gallery = shallowRef(false);
  watch(
    () => sessions.session?.id,
    () => (gallery.value = false),
  );
  let loads = 0;

  async function load(): Promise<void> {
    const session = sessions.session;
    const mine = ++loads;
    if (!session) {
      items.value = [];
      return;
    }
    try {
      const listed = await ctx().core.review.evidence.list({ sessionId: session.id });
      if (mine === loads) items.value = listed;
    } catch (error) {
      if (mine === loads) review.fail('review.evidence.error.list', error);
    }
  }

  // A new session, or another count on a step (an add or a delete, also in another window), lists them again.
  watch(
    () => evidenceKey(sessions.session),
    () => void load(),
    { immediate: true },
  );
  watch(items, (list) => {
    if (viewing.value !== null && !list.some((evidence) => evidence.id === viewing.value))
      viewing.value = null;
  });

  const forStep = (stepId: string): ReviewEvidence[] => items.value.filter((e) => e.stepId === stepId);

  function refuse(title: string, name?: string): void {
    ctx().toasts.show({ kind: 'error', title: ctx().i18n.t(title), ...(name ? { reason: name } : {}) });
  }

  /** Adds each file to the step, one at a time; each refusal is a toast. */
  async function add(stepId: string, files: readonly File[]): Promise<void> {
    const session = sessions.session;
    if (!session || session.state === 'superseded') return;
    let added = false;
    for (const file of files) {
      const quick = quickRefusal(file);
      if (quick) {
        refuse(`review.evidence.refused.${quick}`, file.name);
        continue;
      }
      try {
        await ctx().core.review.evidence.add({ sessionId: session.id, stepId, data: await toBase64(file) });
        added = true;
      } catch (error) {
        const reason = refusalOf(error);
        if (reason) refuse(`review.evidence.refused.${reason}`, file.name);
        else review.fail('review.evidence.error.add', error);
      }
    }
    if (added) await load();
  }

  /** The stored bytes, as a Blob of the type the core detected. */
  async function read(evidence: Pick<ReviewEvidence, 'id'>): Promise<Blob> {
    const got = await ctx().core.review.evidence.get({ evidenceId: evidence.id });
    return blobOf(got.data, got.evidence.mime);
  }

  /** Puts the screenshot on the clipboard as a PNG, converting a JPEG or WebP first. */
  async function copy(evidence: ReviewEvidence): Promise<void> {
    try {
      const image = await read(evidence);
      await ctx().platform.clipboard.writeImage(image.type === 'image/png' ? image : await toPng(image));
      ctx().toasts.show({ kind: 'success', title: ctx().i18n.t('review.evidence.copied') });
    } catch (error) {
      review.fail('review.evidence.error.copy', error);
    }
  }

  /** Deletes the screenshot once the tester confirms; the viewer moves to a neighbour on the same step. */
  async function remove(evidence: ReviewEvidence): Promise<void> {
    const c = ctx();
    const confirmed = await c.dialogs.confirm({
      title: c.i18n.t('review.evidence.removeTitle'),
      message: c.i18n.t('review.evidence.removeMessage'),
      confirmLabel: c.i18n.t('review.evidence.removeConfirm'),
      destructive: true,
    });
    if (!confirmed) return;
    const siblings = forStep(evidence.stepId);
    const index = siblings.findIndex((e) => e.id === evidence.id);
    const neighbour = siblings[index + 1] ?? siblings[index - 1] ?? null;
    try {
      await c.core.review.evidence.remove({ evidenceId: evidence.id });
      if (viewing.value === evidence.id) viewing.value = neighbour?.id ?? null;
      await load();
    } catch (error) {
      review.fail('review.evidence.error.remove', error);
    }
  }

  /** The folder to export into: main's folder dialog (which grants it to the core), or a typed path in a browser. */
  async function chooseFolder(): Promise<string | null> {
    const c = ctx();
    const title = c.i18n.t('review.evidence.exportTitle');
    if (c.platform.isElectron) return c.platform.openDirectory({ title, grant: true });
    const typed = await c.dialogs.prompt({
      title,
      label: c.i18n.t('review.evidence.exportPath'),
      confirmLabel: c.i18n.t('review.evidence.exportConfirm'),
    });
    return typed?.trim() || null;
  }

  async function exportAll(): Promise<void> {
    const session = sessions.session;
    if (!session) return;
    const path = await chooseFolder();
    if (path === null) return;
    const c = ctx();
    try {
      const { folder } = await c.core.review.evidence.export({ sessionId: session.id, path });
      c.toasts.show({
        kind: 'success',
        title: c.i18n.t('review.evidence.exported', { folder }),
        ...(c.platform.isElectron
          ? {
              action: {
                label: c.i18n.t('review.evidence.showInFolder'),
                run: () => c.platform.showItemInFolder(folder),
              },
            }
          : {}),
      });
    } catch (error) {
      review.fail('review.evidence.error.export', error);
    }
  }

  const shown = computed(() => items.value.find((e) => e.id === viewing.value) ?? null);
  const view = (evidence: ReviewEvidence | null): void => {
    viewing.value = evidence?.id ?? null;
  };
  /**
   * The previous or next screenshot of the shown one's step, round from the last to the first: the buttons stay
   * enabled, so the focus never falls out of the viewer.
   */
  function step(by: 1 | -1): void {
    const current = shown.value;
    if (!current) return;
    const siblings = forStep(current.stepId);
    const index = siblings.findIndex((e) => e.id === current.id);
    const next = siblings[(index + by + siblings.length) % siblings.length];
    if (next) viewing.value = next.id;
  }

  return { items, viewing, gallery, shown, load, forStep, add, read, copy, remove, exportAll, view, step };
});
