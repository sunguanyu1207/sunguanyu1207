/**
 * Analytics aggregation and pure SVG chart renderers for the terminal dashboard.
 */

import { DAY_MS, getLocalDateKey, startOfLocalDay } from './srs.js';

export function computeAnalytics(decks, cards, logs, now = Date.now()) {
  const todayKey = getLocalDateKey(now);
  const todayStart = startOfLocalDay(now);

  // Today metrics
  const todayLogs = logs.filter((l) => l.dateKey === todayKey);
  const todayCount = todayLogs.length;
  const todayCorrect = todayLogs.filter((l) => l.outcome === 'correct').length;
  const todayAccuracy = todayCount > 0 ? Math.round((todayCorrect / todayCount) * 100) : 0;

  // Overall accuracy
  const totalReviews = logs.length;
  const totalCorrect = logs.filter((l) => l.outcome === 'correct').length;
  const overallAccuracy = totalReviews > 0 ? Math.round((totalCorrect / totalReviews) * 100) : 0;

  // Streak calculation (consecutive days with >= 1 review ending today or yesterday)
  const activeDates = new Set(logs.map((l) => l.dateKey));
  let streak = 0;
  let cursor = todayStart;
  if (!activeDates.has(getLocalDateKey(cursor))) {
    cursor -= DAY_MS;
  }
  while (activeDates.has(getLocalDateKey(cursor))) {
    streak += 1;
    cursor -= DAY_MS;
  }

  // Last 14 days review volume & accuracy
  const dailySeries = [];
  for (let offset = 13; offset >= 0; offset -= 1) {
    const ts = todayStart - offset * DAY_MS;
    const key = getLocalDateKey(ts);
    const dayLogs = logs.filter((l) => l.dateKey === key);
    const ok = dayLogs.filter((l) => l.outcome === 'correct').length;
    const fail = dayLogs.length - ok;
    dailySeries.push({
      dateKey: key,
      label: key.slice(5),
      total: dayLogs.length,
      correct: ok,
      wrong: fail,
      accuracy: dayLogs.length > 0 ? Math.round((ok / dayLogs.length) * 100) : null,
    });
  }

  // Next 7 days due forecast
  const forecastSeries = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const dayStart = todayStart + offset * DAY_MS;
    const dayEnd = dayStart + DAY_MS - 1;
    const label = offset === 0 ? '今日' : offset === 1 ? '明日' : `+${offset}d`;
    let count = 0;
    for (const c of cards) {
      const due = c.dueAt || 0;
      if (offset === 0) {
        if (due <= dayEnd) count += 1;
      } else if (due >= dayStart && due <= dayEnd) {
        count += 1;
      }
    }
    forecastSeries.push({ label, count, dateKey: getLocalDateKey(dayStart) });
  }

  // 35-day activity heatmap (5 weeks)
  const heatmapDays = [];
  for (let offset = 34; offset >= 0; offset -= 1) {
    const ts = todayStart - offset * DAY_MS;
    const key = getLocalDateKey(ts);
    const count = logs.filter((l) => l.dateKey === key).length;
    heatmapDays.push({ dateKey: key, count });
  }

  // Per-deck mastery breakdown
  const deckMap = new Map(decks.map((d) => [d.id, d]));
  const deckBreakdowns = decks.map((deck) => {
    const dCards = cards.filter((c) => c.deckId === deck.id);
    let newCount = 0;
    let learningCount = 0;
    let familiarCount = 0;
    let masteredCount = 0;
    for (const c of dCards) {
      if (c.level === 0 && !c.lastReviewedAt) newCount += 1;
      else if (c.level <= 2) learningCount += 1;
      else if (c.level <= 4) familiarCount += 1;
      else masteredCount += 1;
    }
    return {
      deck,
      total: dCards.length,
      newCount,
      learningCount,
      familiarCount,
      masteredCount,
    };
  });

  // Hardest words ranking
  const hardestWords = cards
    .filter((c) => (c.wrongCount || 0) > 0 || (c.lapses || 0) > 0)
    .map((c) => {
      const attempts = (c.correctCount || 0) + (c.wrongCount || 0);
      const errorRate = attempts > 0 ? Math.round(((c.wrongCount || 0) / attempts) * 100) : 0;
      return {
        ...c,
        deckName: deckMap.get(c.deckId)?.name || 'Unknown',
        attempts,
        errorRate,
      };
    })
    .sort((a, b) => b.wrongCount - a.wrongCount || b.errorRate - a.errorRate)
    .slice(0, 10);

  return {
    todayCount,
    todayCorrect,
    todayAccuracy,
    totalReviews,
    overallAccuracy,
    streak,
    dailySeries,
    forecastSeries,
    heatmapDays,
    deckBreakdowns,
    hardestWords,
  };
}

export function renderDailyHistorySvg(dailySeries) {
  const width = 560;
  const height = 180;
  const padL = 32;
  const padR = 12;
  const padT = 14;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = Math.max(5, ...dailySeries.map((d) => d.total));
  const stepX = innerW / dailySeries.length;
  const barW = Math.max(10, stepX * 0.58);

  const bars = dailySeries
    .map((d, idx) => {
      const x = padL + idx * stepX + (stepX - barW) / 2;
      const totalH = (d.total / maxVal) * innerH;
      const correctH = (d.correct / maxVal) * innerH;
      const wrongH = totalH - correctH;
      const yCorrect = padT + innerH - correctH;
      const yWrong = yCorrect - wrongH;
      const showLabel = idx % 2 === 0 || idx === dailySeries.length - 1;
      return `
        <g>
          <title>${d.dateKey}: ${d.total} 題 (對 ${d.correct} / 錯 ${d.wrong})</title>
          ${wrongH > 0 ? `<rect x="${x.toFixed(1)}" y="${yWrong.toFixed(1)}" width="${barW.toFixed(1)}" height="${wrongH.toFixed(1)}" fill="#ff5f56" rx="2" />` : ''}
          ${correctH > 0 ? `<rect x="${x.toFixed(1)}" y="${yCorrect.toFixed(1)}" width="${barW.toFixed(1)}" height="${correctH.toFixed(1)}" fill="#39ff88" rx="2" />` : ''}
          ${d.total === 0 ? `<rect x="${x.toFixed(1)}" y="${(padT + innerH - 2).toFixed(1)}" width="${barW.toFixed(1)}" height="2" fill="#232b35" />` : ''}
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="#6d7a8a" font-size="10" font-family="monospace">${d.label}</text>` : ''}
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="term-svg" role="img" aria-label="14日作答趨勢圖">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + innerH}" stroke="#26303d" stroke-width="1" />
      <line x1="${padL}" y1="${padT + innerH}" x2="${width - padR}" y2="${padT + innerH}" stroke="#26303d" stroke-width="1" />
      <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" fill="#6d7a8a" font-size="10" font-family="monospace">${maxVal}</text>
      <text x="${padL - 6}" y="${padT + innerH}" text-anchor="end" fill="#6d7a8a" font-size="10" font-family="monospace">0</text>
      ${bars}
    </svg>
  `;
}

export function renderForecastSvg(forecastSeries) {
  const width = 420;
  const height = 180;
  const padL = 32;
  const padR = 12;
  const padT = 18;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = Math.max(5, ...forecastSeries.map((d) => d.count));
  const stepX = innerW / forecastSeries.length;
  const barW = Math.max(18, stepX * 0.52);

  const bars = forecastSeries
    .map((d, idx) => {
      const x = padL + idx * stepX + (stepX - barW) / 2;
      const barH = (d.count / maxVal) * innerH;
      const y = padT + innerH - barH;
      const fill = idx === 0 ? '#ffb84d' : '#38bdf8';
      return `
        <g>
          <title>${d.dateKey}: 待複習 ${d.count} 張</title>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, barH).toFixed(1)}" fill="${d.count > 0 ? fill : '#232b35'}" rx="2" />
          ${d.count > 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle" fill="#cbd5e1" font-size="10" font-family="monospace">${d.count}</text>` : ''}
          <text x="${(x + barW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="#8b98a8" font-size="10" font-family="monospace">${d.label}</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" class="term-svg" role="img" aria-label="未來7日複習預測圖">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + innerH}" stroke="#26303d" stroke-width="1" />
      <line x1="${padL}" y1="${padT + innerH}" x2="${width - padR}" y2="${padT + innerH}" stroke="#26303d" stroke-width="1" />
      ${bars}
    </svg>
  `;
}
