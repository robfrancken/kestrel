import { defineHandlers } from '../server/handlers';
import { readSnippetFile, writeSnippetFile } from '../snippets/files';

// snippets.* (WP 5.13): snippet files at a path the user chose. The library itself is the setting snippets.library.
export default defineHandlers({
  'snippets.readFile': ({ path }, { services }) => readSnippetFile(services, path),
  'snippets.writeFile': ({ path, snippets }, { services }) => writeSnippetFile(services, path, snippets),
});
