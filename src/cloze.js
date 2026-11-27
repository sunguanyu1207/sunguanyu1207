/**
 * Cloze masking and multiple-choice question generator with graceful fallback.
 * Mode rules:
 *  - New / low-level / relearn cards -> flashcard
 *  - Familiar cards (level >= 2):
 *      1) Try Cloze 4-choice (if card has an example matching word/inflection and >= 4 distractor pool)
 *      2) Fallback to Meaning 4-choice (English -> Chinese meaning)
 *      3) Fallback to Flashcard if pool < 4 distinct cards
 */

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strip Anki cloze wrapper e.g. {{c1::answer::hint}} -> answer
 */
export function unwrapAnkiCloze(text) {
  if (!text) return '';
  return String(text).replace(/\{\{c\d+::([^:}]+)(?:::[^}]*)?\}\}/gi, '$1');
}

/**
 * Build candidate surface forms for English inflections and irregular prefix matching.
 */
function buildWordPatterns(baseWord) {
  const clean = String(baseWord || '').trim();
  if (!clean) return [];
  const lower = clean.toLowerCase();

  // Multi-word phrase: match exact phrase case-insensitively
  if (/\s+/.test(lower)) {
    return [new RegExp(`\\b${escapeRegex(lower).replace(/\\s+/g, '\\s+')}\\b`, 'i')];
  }

  const variants = new Set([lower]);

  // Common English inflections
  variants.add(`${lower}s`);
  variants.add(`${lower}es`);
  variants.add(`${lower}ed`);
  variants.add(`${lower}d`);
  variants.add(`${lower}ing`);
  variants.add(`${lower}er`);
  variants.add(`${lower}est`);
  variants.add(`${lower}ly`);

  // Trailing -e drop (make -> making, create -> created)
  if (lower.endsWith('e') && lower.length > 2) {
    const stem = lower.slice(0, -1);
    variants.add(`${stem}ing`);
    variants.add(`${stem}ed`);
    variants.add(`${stem}er`);
    variants.add(`${stem}est`);
  }

  // Trailing -y -> -ies/-ied/-ier/-iest (study -> studies, studied)
  if (lower.endsWith('y') && lower.length > 2) {
    const stem = lower.slice(0, -1);
    variants.add(`${stem}ies`);
    variants.add(`${stem}ied`);
    variants.add(`${stem}ier`);
    variants.add(`${stem}iest`);
  }

  // CVC doubled final consonant (stop -> stopped/stopping, run -> running)
  if (lower.length >= 3 && /[bcdfghjklmnpqrstvwxyz]$/.test(lower)) {
    const last = lower.slice(-1);
    variants.add(`${lower}${last}ed`);
    variants.add(`${lower}${last}ing`);
    variants.add(`${lower}${last}er`);
  }

  const sorted = Array.from(variants).sort((a, b) => b.length - a.length);
  const patterns = [new RegExp(`\\b(${sorted.map(escapeRegex).join('|')})\\b`, 'i')];

  // Fallback stem prefix match for longer words (e.g. irregular derivative >= 5 chars)
  if (lower.length >= 5) {
    const stemLen = Math.max(4, lower.length - 2);
    const stem = escapeRegex(lower.slice(0, stemLen));
    patterns.push(new RegExp(`\\b(${stem}[a-z]{0,5})\\b`, 'i'));
  }

  return patterns;
}

/**
 * Attempt to mask the target word inside an example sentence.
 * Returns { maskedSentence, matchedText } or null if no reliable match is found.
 */
export function maskWordInSentence(sentence, targetWord) {
  const cleanSentence = unwrapAnkiCloze(sentence).trim();
  const cleanWord = String(targetWord || '').trim();
  if (!cleanSentence || !cleanWord) return null;

  const patterns = buildWordPatterns(cleanWord);
  for (const regex of patterns) {
    const match = cleanSentence.match(regex);
    if (match && match[0]) {
      const idx = match.index;
      const matchedText = match[0];
      const before = cleanSentence.slice(0, idx);
      const after = cleanSentence.slice(idx + matchedText.length);
      return {
        maskedSentence: `${before}_______${after}`,
        matchedText,
      };
    }
  }
  return null;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickDistractors(targetCard, poolCards, keyField, count = 3) {
  const targetVal = String(targetCard[keyField] || '').trim().toLowerCase();
  const seenValues = new Set([targetVal]);

  // Prefer same deck and same part of speech first for better quality distractors
  const candidates = poolCards.filter((c) => {
    if (!c || c.id === targetCard.id) return false;
    const val = String(c[keyField] || '').trim();
    if (!val || seenValues.has(val.toLowerCase())) return false;
    return true;
  });

  const sameDeckSamePos = [];
  const sameDeck = [];
  const others = [];

  for (const c of candidates) {
    if (c.deckId === targetCard.deckId && targetCard.pos && c.pos === targetCard.pos) {
      sameDeckSamePos.push(c);
    } else if (c.deckId === targetCard.deckId) {
      sameDeck.push(c);
    } else {
      others.push(c);
    }
  }

  const ordered = [
    ...shuffleArray(sameDeckSamePos),
    ...shuffleArray(sameDeck),
    ...shuffleArray(others),
  ];

  const picked = [];
  for (const c of ordered) {
    const valLower = String(c[keyField]).trim().toLowerCase();
    if (!seenValues.has(valLower)) {
      seenValues.add(valLower);
      picked.push(c);
      if (picked.length === count) break;
    }
  }
  return picked;
}

/**
 * Build the presentation payload for the current card.
 * @param {object} card
 * @param {object[]} poolCards
 * @param {{ modeOverride?: 'auto'|'flashcard'|'quiz', inRelearn?: boolean }} opts
 */
export function buildQuestion(card, poolCards, { modeOverride = 'auto', inRelearn = false } = {}) {
  const useFlashcard =
    modeOverride === 'flashcard' ||
    (modeOverride === 'auto' && ((card.level || 0) < 2 || inRelearn));

  if (useFlashcard) {
    return {
      mode: 'flashcard',
      fallbackReason: null,
      card,
    };
  }

  // Try Cloze 4-choice first
  const cloze = maskWordInSentence(card.example, card.word);
  if (cloze) {
    const distractors = pickDistractors(card, poolCards, 'word', 3);
    if (distractors.length === 3) {
      const options = shuffleArray([
        {
          id: card.id,
          label: cloze.matchedText || card.word,
          subLabel: card.meaning,
          isCorrect: true,
        },
        ...distractors.map((d) => ({
          id: d.id,
          label: d.word,
          subLabel: d.meaning,
          isCorrect: false,
        })),
      ]);
      return {
        mode: 'cloze',
        fallbackReason: null,
        maskedSentence: cloze.maskedSentence,
        matchedText: cloze.matchedText,
        options,
        card,
      };
    }
  }

  // Graceful fallback to English -> Meaning 4-choice
  const meaningDistractors = pickDistractors(card, poolCards, 'meaning', 3);
  if (meaningDistractors.length === 3) {
    const options = shuffleArray([
      {
        id: card.id,
        label: card.meaning,
        subLabel: card.pos || '',
        isCorrect: true,
      },
      ...meaningDistractors.map((d) => ({
        id: d.id,
        label: d.meaning,
        subLabel: d.pos || '',
        isCorrect: false,
      })),
    ]);
    return {
      mode: 'mcq_meaning',
      fallbackReason: card.example ? '例句未能匹配單字，已自動降級為詞義選擇題' : '無例句，已自動降級為詞義選擇題',
      options,
      card,
    };
  }

  // Final fallback if fewer than 4 distinct cards exist
  return {
    mode: 'flashcard',
    fallbackReason: '詞庫不足 4 張不同單字卡，已自動降級為翻牌模式',
    card,
  };
}
