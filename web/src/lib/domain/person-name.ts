/** Suffixes such as "III" stay in capitals; only at the end, so "Vi" the name is safe. */
const GENERATION = /^(ii|iii|iv|vii|viii)$/i;

/**
 * A citizen's name as it is saved: "leigh andrew tubo" → "Leigh Andrew Tubo".
 * Extra spaces are dropped. A word already in mixed case ("McDonald") keeps its
 * own capitals. Client-safe: the form shows the citizen the same result.
 */
export function formatPersonName(value: string): string {
  const words = value.trim().split(/\s+/).filter(Boolean);

  return words
    .map((word, index) => {
      if (index > 0 && index === words.length - 1 && GENERATION.test(word)) {
        return word.toUpperCase();
      }

      const mixed = /\p{Ll}/u.test(word) && /\p{Lu}/u.test(word);

      // The first letter, and one after a hyphen, a bracket, a full stop or an
      // apostrophe that starts a longer part ("O'Neil", not "Juan'S").
      return (mixed ? word : word.toLowerCase()).replace(
        /(^[^\p{L}]*|[-(.]|['’](?=\p{L}{2}))(\p{L})/gu,
        (_match, before: string, letter: string) => before + letter.toUpperCase(),
      );
    })
    .join(' ');
}
