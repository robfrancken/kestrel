import { parseDelimited } from './delimited';

/** Tab-separated clipboard text (spreadsheets, other database tools) into a matrix. */
export const parseTsv = (text: string): string[][] => parseDelimited(text, '\t');
