import { defineMockHandlers } from '../runtime/define';

// diagram.* (WP 5.8, ER diagrams): diagram.export into the mock's pretend file system, as explain.export does. The
// params schema already refused relative paths, an extension that isn't the format's, oversized data and a PNG that
// isn't base64; the mock has no save dialog, so every absolute path counts as chosen.
export default defineMockHandlers({
  'diagram.export': ({ path, data }, { mock }) => {
    mock.files.set(path, data);
  },
});
