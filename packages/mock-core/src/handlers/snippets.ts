import { parseSnippetFile, serializeSnippetFile } from '@suite/contracts';

import { MOCK_SNIPPET_FILE } from '../fixtures/snippets';
import { defineMockHandlers } from '../runtime/define';

// snippets.* (WP 5.13 PR 1): snippet files in the mock's file map, read and written as the core does (the contract's
// parseSnippetFile and serializeSnippetFile). A path the map doesn't hold reads the fixture, so the browser UI can
// import from whatever path its fake open dialog returns. The mock has no dialog grants to check.

export default defineMockHandlers({
  'snippets.readFile': ({ path }, { mock }) => parseSnippetFile(mock.files.get(path) ?? MOCK_SNIPPET_FILE),
  'snippets.writeFile': ({ path, snippets }, { mock }) => {
    mock.files.set(path, serializeSnippetFile(snippets));
  },
});
