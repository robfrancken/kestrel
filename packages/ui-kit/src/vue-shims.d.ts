// Types `.vue` imports for TypeScript outside vue-tsc, such as typescript-eslint's type-aware rules.
// vue-tsc ignores this and reads each SFC's real types (test/types/CommonButtonUsage.vue proves it).
declare module '*.vue' {
  import type { DefineComponent } from 'vue';

  const component: DefineComponent;
  export default component;
}
