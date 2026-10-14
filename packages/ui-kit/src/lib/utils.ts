import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// tailwind-merge learns the type scale's own steps (styles.css, design-language design §2.1): otherwise it reads
// text-caption as a colour, and a ladder colour such as text-text-2 would drop it.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ['caption', 'data', 'title', 'palette', 'screen'] } },
});

/** Joins class names and resolves Tailwind conflicts; the later class wins (shadcn-vue's helper). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
