// Types `.vue` imports for TypeScript outside vue-tsc, such as typescript-eslint's type-aware rules.
declare module '*.vue' {
  import type { DefineComponent } from 'vue';

  const component: DefineComponent;
  export default component;
}
