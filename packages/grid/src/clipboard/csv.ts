import { parseDelimited } from './delimited';

/** Comma-separated clipboard text into a matrix. */
export const parseCsv = (text: string): string[][] => parseDelimited(text, ',');
