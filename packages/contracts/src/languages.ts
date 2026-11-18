// WP 5.22 plan §3.1 (2.43.0, 02 §5.at): the interface languages, and which one to show. The renderer and the main
// process each call resolveLanguage with `general.language` and the OS's preferred languages, so both pick the same
// one without asking the other. English is the source and the fallback, per key.

/** BCP 47 tags a release offers, English first. A language joins once it meets the bar (plan §3.9). */
export const SHIPPED_LANGUAGES: readonly string[] = ['en'];
/** Generated from English in dev and test builds only: accented, and right-to-left. Never files. */
export const PSEUDO_LANGUAGES = ['en-XA', 'ar-XB'] as const;

// Scripts written right to left: Arabic, Hebrew, Thaana, Syriac, N'Ko, Adlam and Hanifi Rohingya.
const RTL_SCRIPTS = new Set(['Arab', 'Hebr', 'Thaa', 'Syrc', 'Nkoo', 'Adlm', 'Rohg']);
const PSEUDO = new Set<string>(PSEUDO_LANGUAGES.map((tag) => tag.toLowerCase()));

/** The tag with its likely script and region filled in (`zh-TW` is `zh-Hant-TW`), or null if it isn't a tag. */
function likely(tag: string): Intl.Locale | null {
  try {
    return new Intl.Locale(tag).maximize();
  } catch {
    return null;
  }
}

/**
 * True when the language's script, given or likely, runs right to left: ar, fa, he, ur, ps, ckb, dv, yi, sd and ug,
 * and ar-XB; never sd-Deva. A malformed tag is left to right.
 */
export function isRtlLanguage(tag: string): boolean {
  const script = likely(tag)?.script;
  return script !== undefined && RTL_SCRIPTS.has(script);
}

const sameTag = (tag: string) => (other: string) => other.toLowerCase() === tag.toLowerCase();

/**
 * The entry of `available` for one preferred tag: the same tag; else the same language and script (de-AT gives de,
 * zh-TW gives zh-Hant, never zh-Hans), and among several of those the same region, else the script's default region
 * (pt-PT gives pt-BR when only that is there), else the first.
 */
function match(tag: string, available: readonly string[]): string | null {
  const exact = available.find(sameTag(tag));
  if (exact !== undefined) return exact;
  const wanted = likely(tag);
  if (wanted === null) return null;
  const candidates = available.flatMap((each) => {
    const locale = likely(each);
    return locale?.language === wanted.language && locale.script === wanted.script
      ? [{ tag: each, region: locale.region }]
      : [];
  });
  const home = new Intl.Locale(wanted.language, { script: wanted.script }).maximize().region;
  const best =
    candidates.find((each) => each.region === wanted.region) ??
    candidates.find((each) => each.region === home) ??
    candidates[0];
  return best?.tag ?? null;
}

/**
 * The language to show, spelled as in `available`: the setting when `available` has it; else the first of
 * `preferred` that matches (see match), never a pseudo-language; else 'en'. Malformed tags are skipped, never thrown.
 */
export function resolveLanguage(
  setting: string,
  preferred: readonly string[],
  available: readonly string[],
): string {
  if (setting !== 'system') {
    const chosen = available.find(sameTag(setting));
    if (chosen !== undefined) return chosen;
  }
  const real = available.filter((tag) => !PSEUDO.has(tag.toLowerCase()));
  for (const tag of preferred) {
    const found = match(tag, real);
    if (found !== null) return found;
  }
  return 'en';
}
