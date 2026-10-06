// The app shell's single-file components, compiled by the Vue plugin and type-checked by @suite/app's own vue-tsc.
declare module '*.vue' {
  import type { DefineComponent } from 'vue';

  const component: DefineComponent;
  export default component;
}
