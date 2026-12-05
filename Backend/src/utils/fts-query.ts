// the most words one query may search for:
const maxWords = 12;

// build a safe fts5 match query from free text (AD-12). Returns null when no word is left:
export function buildFtsQuery(text: string): string | null {

    // lower-case the text and split it on whitespace:
    const rawWords = text.toLowerCase().split(/\s+/);

    // keep only the safe characters in each word, and drop words with no letter or digit left:
    const words: string[] = [];
    for (const raw of rawWords) {
        const word = raw.replace(/[^a-z0-9_/.-]/g, "");
        if (/[a-z0-9]/.test(word)) {
            words.push(word);
        }
    }

    // remove duplicates (keep the first), then keep at most the first words:
    const unique = [...new Set(words)].slice(0, maxWords);
    if (unique.length === 0) {
        return null;
    }

    // wrap each word in quotes so fts5 reads it as a plain phrase, and join them with OR:
    return unique.map(word => `"${word}"`).join(" OR ");

}
