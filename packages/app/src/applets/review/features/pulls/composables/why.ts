// Why a button is off (UI clarity, pass 2, 2026-11-03): the reasons several components share, as the sentence its
// tooltip shows. Each component picks the first reason that holds; undefined means the button is on.

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** A text the button sends: empty, or past `max` characters once trimmed. */
export function textWhy(t: Translate, text: string, max: number): string | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return t('review.why.empty');
  return trimmed.length > max ? t('review.why.tooLong', { max }) : undefined;
}
