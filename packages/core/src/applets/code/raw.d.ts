// Vite's `?raw` import (a file's text), which electron-vite and Vitest both compile: the PHP loader ships inside the
// bundle this way, like the store's SQL migrations (store/sqlite/raw.d.ts).
declare module '*.php?raw' {
  const text: string;
  export default text;
}
