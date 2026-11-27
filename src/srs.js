/**
 * Lightweight Spaced Repetition (SRS) engine and study queue utilities.
 * Levels:
 *  0 = New / Reset (0d)
 *  1 = 1 day
 *  2 = 3 days
 *  3 = 7 days
 *  4 = 14 days
 *  5 = 30 days (Mastered)
 */

export const LEVEL_INTERVALS_DAYS = [0, 1, 3, 7, 14, 30];
export const MAX_LEVEL = LEVEL_INTERVALS_DAYS.length - 1;
export const DAY_MS = 24 * 60 * 60 * 1000;

export function getLocalDateKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function startOfLocalDay(ts = Date.now()) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function createCardRecord({
  id,
  deckId,
  word,
  phonetic = '',
  pos = '',
  meaning,
  example = '',
  exampleMeaning = '',
  now = Date.now(),
}) {
  return {
    id: id || crypto.randomUUID(),
    deckId,
    word: String(word || '').trim(),
    phonetic: String(phonetic || '').trim(),
    pos: String(pos || '').trim(),
    meaning: String(meaning || '').trim(),
    example: String(example || '').trim(),
    exampleMeaning: String(exampleMeaning || '').trim(),
    level: 0,
    dueAt: now,
    intervalDays: 0,
    correctCount: 0,
    wrongCount: 0,
    lapses: 0,
    lastReviewedAt: null,
    createdAt: now,
  };
}

/**
 * Evaluate a card review outcome and return the updated card + scheduling metadata.
 * @param {object} card
 * @param {'again'|'hard'|'good'} rating
 * @param {number} now
 */
export function evaluateReview(card, rating, now = Date.now()) {
  const prevSnapshot = { ...card };
  const currentLevel = Number(card.level) || 0;
  let nextLevel = currentLevel;
  let intervalDays = 0;
  let relearnToday = false;
  let isCorrect = true;

  if (rating === 'again') {
    isCorrect = false;
    nextLevel = Math.max(0, currentLevel - 2);
    intervalDays = 0;
    relearnToday = true;
  } else if (rating === 'hard') {
    nextLevel = currentLevel === 0 ? 1 : currentLevel;
    intervalDays = Math.max(1, Math.round(LEVEL_INTERVALS_DAYS[nextLevel] * 0.6));
  } else {
    // 'good'
    nextLevel = Math.min(MAX_LEVEL, currentLevel + 1);
    intervalDays = LEVEL_INTERVALS_DAYS[nextLevel];
  }

  const dueAt = relearnToday
    ? now
    : startOfLocalDay(now) + intervalDays * DAY_MS;

  const updatedCard = {
    ...card,
    level: nextLevel,
    intervalDays,
    dueAt,
    correctCount: (card.correctCount || 0) + (isCorrect ? 1 : 0),
    wrongCount: (card.wrongCount || 0) + (isCorrect ? 0 : 1),
    lapses: (card.lapses || 0) + (rating === 'again' ? 1 : 0),
    lastReviewedAt: now,
  };

  return {
    prevSnapshot,
    updatedCard,
    relearnToday,
    isCorrect,
    intervalDays,
  };
}

/**
 * Preview interval labels for flashcard buttons so user knows what each key does.
 */
export function getIntervalPreviews(card) {
  const lv = Number(card?.level) || 0;
  const hardLv = lv === 0 ? 1 : lv;
  const hardDays = Math.max(1, Math.round(LEVEL_INTERVALS_DAYS[hardLv] * 0.6));
  const goodLv = Math.min(MAX_LEVEL, lv + 1);
  const goodDays = LEVEL_INTERVALS_DAYS[goodLv];
  return {
    again: '本輪重練',
    hard: `${hardDays} 天`,
    good: `${goodDays} 天`,
  };
}

/**
 * Build an ordered study queue for a deck (or all decks).
 * Priority: overdue/due reviews first (lowest level first), then new cards (level 0).
 */
export function buildStudyQueue(cards, { now = Date.now(), includeAhead = false, limit = 100 } = {}) {
  const endOfToday = startOfLocalDay(now) + DAY_MS - 1;
  const dueReviews = [];
  const newCards = [];
  const futureCards = [];

  for (const c of cards) {
    if (c.level === 0 && !c.lastReviewedAt) {
      newCards.push(c);
    } else if ((c.dueAt || 0) <= endOfToday) {
      dueReviews.push(c);
    } else {
      futureCards.push(c);
    }
  }

  dueReviews.sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0) || a.level - b.level);
  newCards.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  let queue = [...dueReviews, ...newCards];
  if (includeAhead && queue.length === 0) {
    futureCards.sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
    queue = futureCards;
  }

  return queue.slice(0, limit);
}

/**
 * Summarize deck/global card maturity buckets.
 */
export function summarizeCards(cards, now = Date.now()) {
  const endOfToday = startOfLocalDay(now) + DAY_MS - 1;
  let newCount = 0;
  let learningCount = 0;
  let familiarCount = 0;
  let masteredCount = 0;
  let dueCount = 0;

  for (const c of cards) {
    const lv = Number(c.level) || 0;
    if (lv === 0 && !c.lastReviewedAt) {
      newCount += 1;
      dueCount += 1;
    } else {
      if (lv <= 2) learningCount += 1;
      else if (lv <= 4) familiarCount += 1;
      else masteredCount += 1;

      if ((c.dueAt || 0) <= endOfToday) {
        dueCount += 1;
      }
    }
  }

  return {
    total: cards.length,
    newCount,
    learningCount,
    familiarCount,
    masteredCount,
    dueCount,
  };
}
