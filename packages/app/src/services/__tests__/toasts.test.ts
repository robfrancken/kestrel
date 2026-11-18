import { beforeEach, describe, expect, it, vi } from 'vitest';

const sonner = vi.hoisted(() => {
  const fn = (kind: string) => vi.fn((title: string, options: object) => ({ kind, title, options }));
  return { toast: { info: fn('info'), success: fn('success'), warning: fn('warning'), error: fn('error') } };
});
vi.mock('vue-sonner', () => sonner);

import { createToasts as create } from '../toasts';

// The shell's locale string for a title with its reason ("shell.toast.reason").
const createToasts = () =>
  create((key, params) =>
    key === 'shell.toast.reason' ? `${String(params?.['title'])}: ${String(params?.['reason'])}` : key,
  );

// UI-14, board "Toasts": one line, at most one action, gone after 5 seconds; errors stay until closed, with a close
// button.
describe('toasts', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['info', 'success', 'warning'] as const)(
    'a %s toast goes after 5 seconds, with no close button',
    (kind) => {
      createToasts().show({ kind, title: 'Copied the SQL.' });
      expect(sonner.toast[kind]).toHaveBeenCalledWith('Copied the SQL.', {
        duration: 5000,
        closeButton: false,
      });
    },
  );

  it('an error stays until it is closed', () => {
    createToasts().show({ kind: 'error', title: 'Couldn’t copy the file: the folder is read-only.' });
    expect(sonner.toast.error).toHaveBeenCalledWith('Couldn’t copy the file: the folder is read-only.', {
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
  });

  it('puts the reason on the same line as the title, never as a second line', () => {
    createToasts().show({
      kind: 'error',
      title: 'Couldn’t copy the file',
      reason: 'The folder is\n read-only.',
    });
    expect(sonner.toast.error).toHaveBeenCalledWith('Couldn’t copy the file: The folder is read-only.', {
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
    // A title written as a sentence loses its full stop before the reason.
    createToasts().show({ kind: 'success', title: 'Imported 3 snippets.', reason: '1 was skipped.' });
    expect(sonner.toast.success).toHaveBeenCalledWith('Imported 3 snippets: 1 was skipped.', {
      duration: 5000,
      closeButton: false,
    });
    createToasts().show({ kind: 'info', title: 'Copied the SQL.', reason: '  ' });
    expect(sonner.toast.info).toHaveBeenCalledWith('Copied the SQL.', { duration: 5000, closeButton: false });
  });

  it('runs its one action', () => {
    const run = vi.fn();
    createToasts().show({
      kind: 'success',
      title: 'Saved 3 changes to orders.',
      action: { label: 'Undo', run },
    });
    const options = sonner.toast.success.mock.calls[0]?.[1] as { action: { label: string; onClick(): void } };
    expect(options.action.label).toBe('Undo');
    options.action.onClick();
    expect(run).toHaveBeenCalledOnce();
  });
});
