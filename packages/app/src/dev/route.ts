import { onScopeDispose, shallowRef, type Ref } from 'vue';

/** True while the URL hash is `#/dev/ui` in a dev build. */
export function useDevGalleryRoute(): Ref<boolean> {
  const read = (): boolean => import.meta.env.DEV && window.location.hash === '#/dev/ui';
  const active = shallowRef(read());
  const update = (): void => {
    active.value = read();
  };
  window.addEventListener('hashchange', update);
  onScopeDispose(() => window.removeEventListener('hashchange', update));
  return active;
}
