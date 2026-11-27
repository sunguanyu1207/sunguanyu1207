/**
 * LEXICON//TERM — Main application controller and view renderer.
 */

import { db, DEFAULT_SETTINGS } from './db.js';
import {
  LEVEL_INTERVALS_DAYS,
  DAY_MS,
  buildStudyQueue,
  createCardRecord,
  evaluateReview,
  getIntervalPreviews,
  getLocalDateKey,
  summarizeCards,
} from './srs.js';
import { buildQuestion } from './cloze.js';
import {
  guessFieldMapping,
  parseApkgBuffer,
  parseDelimitedText,
  parseJsonImport,
  toggleDelimitedHeaderMode,
} from './importer.js';
import { createStarterDataset } from './seed.js';
import { createToeic700Dataset } from './toeic700.js';
import {
  computeAnalytics,
  renderDailyHistorySvg,
  renderForecastSvg,
} from './charts.js';
import { tts } from './tts.js';

const VIEWS = [
  { id: 'study', label: 'STUDY', key: 'Alt+1' },
  { id: 'decks', label: 'DECKS', key: 'Alt+2' },
  { id: 'stats', label: 'STATS', key: 'Alt+3' },
  { id: 'import', label: 'IMPORT', key: 'Alt+4' },
  { id: 'config', label: 'CONFIG', key: 'Alt+5' },
];

const state = {
  ready: false,
  view: 'study',
  decks: [],
  cards: [],
  logs: [],
  settings: { ...DEFAULT_SETTINGS },

  selectedDeckId: 'ALL',
  studyModeOverride: 'auto', // 'auto' | 'flashcard' | 'quiz'
  session: null,

  deckBrowser: {
    deckId: '',
    search: '',
    showAddForm: false,
  },

  importWizard: null,
  pasteText: '',
  showHelpModal: false,
  toast: null,
  toastTimer: null,
  autoAdvanceTimer: null,
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg, isError = false) {
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toast = { msg, isError };
  render();
  state.toastTimer = setTimeout(() => {
    state.toast = null;
    render();
  }, 2800);
}

function clearAutoAdvance() {
  if (state.autoAdvanceTimer) {
    clearTimeout(state.autoAdvanceTimer);
    state.autoAdvanceTimer = null;
  }
}

async function bootstrap() {
  await db.init();
  let [decks, cards, logs, settings, seeded, seededToeic700] = await Promise.all([
    db.getAllDecks(),
    db.getAllCards(),
    db.getAllLogs(),
    db.getSettings(),
    db.getMeta('seeded'),
    db.getMeta('seeded_toeic700_v1'),
  ]);

  if (!seeded && decks.length === 0) {
    const starter = createStarterDataset();
    await db.saveDeck(starter.deck);
    await db.saveCardsBulk(starter.cards);
    await db.setMeta('seeded', true);
    decks = [starter.deck];
    cards = starter.cards;
  }

  if (!seededToeic700) {
    const toeic = createToeic700Dataset();
    if (!decks.some((d) => d.id === toeic.deck.id)) {
      await db.saveDeck(toeic.deck);
      decks.push(toeic.deck);
    }
    const existingIds = new Set(cards.map((c) => c.id));
    const missing = toeic.cards.filter((c) => !existingIds.has(c.id));
    if (missing.length > 0) {
      await db.saveCardsBulk(missing);
      cards.push(...missing);
    }
    await db.setMeta('seeded_toeic700_v1', true);
  }

  state.decks = decks.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  state.cards = cards;
  state.logs = logs;
  state.settings = settings;
  state.deckBrowser.deckId = state.decks[0]?.id || '';
  state.ready = true;
  render();
}

function getPoolCardsForSelection() {
  if (state.selectedDeckId === 'ALL') return state.cards;
  return state.cards.filter((c) => c.deckId === state.selectedDeckId);
}

function speakCurrentCard(useExample = false) {
  const card = state.session?.question?.card;
  if (!card) return;
  const text = useExample && card.example ? card.example : card.word;
  tts.speak(text, {
    accent: state.settings.ttsAccent,
    rate: state.settings.ttsRate,
  });
}

function maybeAutoSpeak() {
  if (state.settings.ttsMode !== 'auto') return;
  const q = state.session?.question;
  if (!q) return;
  // In cloze mode, wait until user answers so we don't spoil the missing word!
  if (q.mode === 'cloze' && state.session.selectedOptionIdx === null) return;
  speakCurrentCard(false);
}

function prepareQuestionForIndex(session, idx) {
  const card = session.queue[idx];
  if (!card) return null;
  const inRelearn = session.relearnIds.has(card.id);
  const question = buildQuestion(card, state.cards, {
    modeOverride: state.studyModeOverride,
    inRelearn,
  });
  return question;
}

function startStudySession({ includeAhead = false, customCards = null, isDrill = false } = {}) {
  clearAutoAdvance();
  const pool = customCards || getPoolCardsForSelection();
  const queue = customCards
    ? [...customCards]
    : buildStudyQueue(pool, { includeAhead, limit: 80 });

  if (queue.length === 0) {
    showToast('目前沒有到期單字，可按「提前複習」或匯入新字庫');
    return;
  }

  const session = {
    queue,
    index: 0,
    relearnIds: new Set(),
    completedCount: 0,
    correctCount: 0,
    wrongCount: 0,
    revealed: false,
    selectedOptionIdx: null,
    undoStack: [],
    cardShownAt: Date.now(),
    isDrill,
    question: null,
  };
  session.question = prepareQuestionForIndex(session, 0);
  state.session = session;
  state.view = 'study';
  render();
  maybeAutoSpeak();
}

function endStudySession() {
  clearAutoAdvance();
  tts.stop();
  state.session = null;
  render();
}

async function commitCardOutcome(rating) {
  const sess = state.session;
  if (!sess || !sess.question) return;
  clearAutoAdvance();

  const card = sess.question.card;
  const now = Date.now();
  const responseMs = Math.max(0, now - (sess.cardShownAt || now));
  const { prevSnapshot, updatedCard, relearnToday, isCorrect } = evaluateReview(
    card,
    rating,
    now
  );

  const logEntry = {
    id: crypto.randomUUID(),
    cardId: card.id,
    deckId: card.deckId,
    mode: sess.question.mode,
    outcome: isCorrect ? 'correct' : 'wrong',
    rating,
    responseMs,
    reviewedAt: now,
    dateKey: getLocalDateKey(now),
  };

  // Save snapshot for Undo before mutating session queue
  sess.undoStack.push({
    prevSnapshot,
    logId: logEntry.id,
    queue: [...sess.queue],
    index: sess.index,
    relearnIds: new Set(sess.relearnIds),
    completedCount: sess.completedCount,
    correctCount: sess.correctCount,
    wrongCount: sess.wrongCount,
  });
  if (sess.undoStack.length > 25) sess.undoStack.shift();

  // Persist card & log
  await Promise.all([db.saveCard(updatedCard), db.addLog(logEntry)]);
  state.cards = state.cards.map((c) => (c.id === updatedCard.id ? updatedCard : c));
  state.logs.push(logEntry);

  sess.completedCount += 1;
  if (isCorrect) sess.correctCount += 1;
  else sess.wrongCount += 1;

  if (relearnToday) {
    sess.relearnIds.add(updatedCard.id);
    const insertAt = Math.min(sess.queue.length, sess.index + 3);
    sess.queue.splice(insertAt, 0, updatedCard);
  } else {
    sess.relearnIds.delete(updatedCard.id);
  }

  advanceSessionCard();
}

function advanceSessionCard() {
  const sess = state.session;
  if (!sess) return;
  clearAutoAdvance();
  const nextIdx = sess.index + 1;
  if (nextIdx >= sess.queue.length) {
    tts.stop();
    sess.index = nextIdx;
    sess.question = null;
    render();
    return;
  }

  // Ensure queue references latest card object from state.cards
  const cardId = sess.queue[nextIdx].id;
  const latest = state.cards.find((c) => c.id === cardId) || sess.queue[nextIdx];
  sess.queue[nextIdx] = latest;

  sess.index = nextIdx;
  sess.revealed = false;
  sess.selectedOptionIdx = null;
  sess.cardShownAt = Date.now();
  sess.question = prepareQuestionForIndex(sess, nextIdx);
  render();
  maybeAutoSpeak();
}

function selectQuizOption(optionIdx) {
  const sess = state.session;
  if (!sess || !sess.question || sess.selectedOptionIdx !== null) return;
  const opt = sess.question.options?.[optionIdx];
  if (!opt) return;

  sess.selectedOptionIdx = optionIdx;
  render();

  if (state.settings.ttsMode === 'auto') {
    speakCurrentCard(false);
  }

  // Record review immediately so Undo works cleanly and stats reflect real time,
  // while keeping the feedback card visible until user presses Space (or autoAdvance).
  recordQuizFeedbackAndMaybeAdvance(opt.isCorrect);
}

async function recordQuizFeedbackAndMaybeAdvance(isCorrect) {
  const sess = state.session;
  if (!sess || !sess.question) return;
  const card = sess.question.card;
  const rating = isCorrect ? 'good' : 'again';
  const now = Date.now();
  const responseMs = Math.max(0, now - (sess.cardShownAt || now));
  const { prevSnapshot, updatedCard, relearnToday } = evaluateReview(card, rating, now);

  const logEntry = {
    id: crypto.randomUUID(),
    cardId: card.id,
    deckId: card.deckId,
    mode: sess.question.mode,
    outcome: isCorrect ? 'correct' : 'wrong',
    rating,
    responseMs,
    reviewedAt: now,
    dateKey: getLocalDateKey(now),
  };

  sess.undoStack.push({
    prevSnapshot,
    logId: logEntry.id,
    queue: [...sess.queue],
    index: sess.index,
    relearnIds: new Set(sess.relearnIds),
    completedCount: sess.completedCount,
    correctCount: sess.correctCount,
    wrongCount: sess.wrongCount,
  });
  if (sess.undoStack.length > 25) sess.undoStack.shift();

  await Promise.all([db.saveCard(updatedCard), db.addLog(logEntry)]);
  state.cards = state.cards.map((c) => (c.id === updatedCard.id ? updatedCard : c));
  state.logs.push(logEntry);

  sess.completedCount += 1;
  if (isCorrect) sess.correctCount += 1;
  else sess.wrongCount += 1;

  if (relearnToday) {
    sess.relearnIds.add(updatedCard.id);
    const insertAt = Math.min(sess.queue.length, sess.index + 3);
    sess.queue.splice(insertAt, 0, updatedCard);
  } else {
    sess.relearnIds.delete(updatedCard.id);
  }

  if (isCorrect && state.settings.autoAdvanceOnCorrect) {
    state.autoAdvanceTimer = setTimeout(() => {
      advanceSessionCard();
    }, 620);
  }
}

async function undoLastReview() {
  const sess = state.session;
  if (!sess || sess.undoStack.length === 0) {
    showToast('沒有可悔棋的上一題紀錄', true);
    return;
  }
  clearAutoAdvance();
  const snap = sess.undoStack.pop();

  await Promise.all([db.saveCard(snap.prevSnapshot), db.deleteLog(snap.logId)]);
  state.cards = state.cards.map((c) =>
    c.id === snap.prevSnapshot.id ? snap.prevSnapshot : c
  );
  state.logs = state.logs.filter((l) => l.id !== snap.logId);

  sess.queue = snap.queue.map((c) =>
    c.id === snap.prevSnapshot.id ? snap.prevSnapshot : c
  );
  sess.index = snap.index;
  sess.relearnIds = snap.relearnIds;
  sess.completedCount = snap.completedCount;
  sess.correctCount = snap.correctCount;
  sess.wrongCount = snap.wrongCount;
  sess.revealed = false;
  sess.selectedOptionIdx = null;
  sess.cardShownAt = Date.now();
  sess.question = prepareQuestionForIndex(sess, sess.index);

  render();
  showToast(`[UNDO] 已還原：${snap.prevSnapshot.word}`);
  maybeAutoSpeak();
}

async function cycleTtsMode() {
  const order = ['auto', 'manual', 'off'];
  const idx = order.indexOf(state.settings.ttsMode);
  const next = order[(idx + 1) % order.length];
  state.settings = await db.saveSettings({ ...state.settings, ttsMode: next });
  if (next === 'off') tts.stop();
  render();
  showToast(`語音模式：${next.toUpperCase()}`);
}

async function handleImportFile(file) {
  if (!file) return;
  const name = file.name || 'imported';
  const lower = name.toLowerCase();
  try {
    let parsed;
    if (lower.endsWith('.apkg')) {
      const buf = await file.arrayBuffer();
      parsed = await parseApkgBuffer(buf, name);
    } else if (lower.endsWith('.json')) {
      const text = await file.text();
      parsed = parseJsonImport(text, name);
    } else {
      const text = await file.text();
      parsed = parseDelimitedText(text, name);
    }
    const mapping = guessFieldMapping(parsed.headers, parsed.rows);
    state.importWizard = {
      parsed,
      mapping,
      deckMode: 'new',
      newDeckName: parsed.deckName || 'Imported Deck',
      targetDeckId: state.decks[0]?.id || '',
    };
    render();
    showToast(`已解析 ${parsed.rows.length} 筆資料，請確認欄位對應`);
  } catch (err) {
    showToast(err.message || '匯入解析失敗', true);
  }
}

function handlePasteImport() {
  if (!state.pasteText.trim()) {
    showToast('請先貼上 CSV / TSV 內容', true);
    return;
  }
  try {
    const parsed = parseDelimitedText(state.pasteText, 'Pasted Deck');
    const mapping = guessFieldMapping(parsed.headers, parsed.rows);
    state.importWizard = {
      parsed,
      mapping,
      deckMode: 'new',
      newDeckName: 'Pasted Vocabulary',
      targetDeckId: state.decks[0]?.id || '',
    };
    render();
  } catch (err) {
    showToast(err.message || '文字解析失敗', true);
  }
}

async function commitImportWizard() {
  const wiz = state.importWizard;
  if (!wiz) return;
  const { parsed, mapping, deckMode, newDeckName, targetDeckId } = wiz;

  if (!mapping.word || !mapping.meaning) {
    showToast('請至少對應「單字 (Word)」與「中文解釋 (Meaning)」兩個欄位', true);
    return;
  }

  let deckId = targetDeckId;
  const now = Date.now();
  if (deckMode === 'new' || !deckId) {
    const cleanName = (newDeckName || parsed.deckName || 'Imported Deck').trim();
    const newDeck = {
      id: `deck-${crypto.randomUUID()}`,
      name: cleanName,
      description: `匯入來源：${parsed.sourceType.toUpperCase()}（${parsed.rows.length} 筆）`,
      sourceType: parsed.sourceType,
      createdAt: now,
      updatedAt: now,
    };
    await db.saveDeck(newDeck);
    state.decks.push(newDeck);
    deckId = newDeck.id;
  }

  const existingWords = new Set(
    state.cards
      .filter((c) => c.deckId === deckId)
      .map((c) => c.word.toLowerCase())
  );

  const newCards = [];
  let skippedEmpty = 0;
  let skippedDup = 0;

  for (let i = 0; i < parsed.rows.length; i += 1) {
    const row = parsed.rows[i];
    const word = String(row[mapping.word] || '').trim();
    const meaning = String(row[mapping.meaning] || '').trim();
    if (!word || !meaning) {
      skippedEmpty += 1;
      continue;
    }
    if (existingWords.has(word.toLowerCase())) {
      skippedDup += 1;
      continue;
    }
    existingWords.add(word.toLowerCase());

    newCards.push(
      createCardRecord({
        deckId,
        word,
        meaning,
        phonetic: mapping.phonetic ? row[mapping.phonetic] || '' : '',
        pos: mapping.pos ? row[mapping.pos] || '' : '',
        example: mapping.example ? row[mapping.example] || '' : '',
        exampleMeaning: mapping.exampleMeaning ? row[mapping.exampleMeaning] || '' : '',
        now: now + i,
      })
    );
  }

  if (newCards.length > 0) {
    await db.saveCardsBulk(newCards);
    state.cards.push(...newCards);
  }

  state.selectedDeckId = deckId;
  state.deckBrowser.deckId = deckId;
  state.importWizard = null;
  state.pasteText = '';
  state.view = 'study';
  render();
  showToast(`匯入完成：新增 ${newCards.length} 張（略過空白 ${skippedEmpty} / 重複 ${skippedDup}）`);
}

async function downloadFullBackup() {
  const backup = await db.exportFullBackup();
  state.settings = backup.settings;
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lexicon-term-backup-${getLocalDateKey()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  render();
  showToast('已下載完整 JSON 備份（含字庫、進度與歷史日誌）');
}

async function restoreFullBackupFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    const summary = await db.importFullBackup(payload, 'replace');
    const [decks, cards, logs, settings] = await Promise.all([
      db.getAllDecks(),
      db.getAllCards(),
      db.getAllLogs(),
      db.getSettings(),
    ]);
    state.decks = decks;
    state.cards = cards;
    state.logs = logs;
    state.settings = settings;
    state.selectedDeckId = 'ALL';
    state.deckBrowser.deckId = decks[0]?.id || '';
    state.session = null;
    render();
    showToast(`還原成功：${summary.decks} 詞庫 / ${summary.cards} 單字 / ${summary.logs} 筆紀錄`);
  } catch (err) {
    showToast(err.message || '還原備份失敗', true);
  }
}

/* ==================== RENDERERS ==================== */

function renderTopBar(analytics) {
  const needsBackup =
    state.cards.length > 0 &&
    state.logs.length >= 10 &&
    (!state.settings.lastBackupAt || Date.now() - state.settings.lastBackupAt > 7 * DAY_MS);

  const navHtml = VIEWS.map(
    (v) => `
      <button class="nav-btn ${state.view === v.id ? 'active' : ''}" data-action="nav" data-view="${v.id}" title="${v.key}">
        [${v.label}]
      </button>
    `
  ).join('');

  return `
    <header class="topbar">
      <div class="brand">
        <span>LEXICON//TERM</span>
        <span class="brand-cursor" aria-hidden="true"></span>
      </div>
      <nav class="nav-tabs">${navHtml}</nav>
      <div class="hud-group">
        <span class="hud-pill" title="今日複習進度 / 目標">
          TODAY <strong class="text-green">${analytics.todayCount}</strong>/${state.settings.dailyGoal}
        </span>
        <span class="hud-pill" title="連續學習天數">
          STREAK <strong class="text-amber">${analytics.streak}d</strong>
        </span>
        ${
          needsBackup
            ? `<button class="hud-btn text-amber" data-action="nav" data-view="import" title="超過 7 天未備份">[!] BACKUP</button>`
            : ''
        }
        <button class="hud-btn" data-action="cycle-tts" title="切換語音模式 [M]">
          TTS:${state.settings.ttsMode.toUpperCase()}
        </button>
        <button class="hud-btn" data-action="toggle-help" title="快捷鍵說明 [?]">[?]</button>
      </div>
    </header>
  `;
}

function renderStudyLauncher() {
  const pool = getPoolCardsForSelection();
  const stats = summarizeCards(pool);
  const deckOptions = [
    `<option value="ALL" ${state.selectedDeckId === 'ALL' ? 'selected' : ''}>全部詞庫 (${state.cards.length} 字)</option>`,
    ...state.decks.map((d) => {
      const cnt = state.cards.filter((c) => c.deckId === d.id).length;
      return `<option value="${escapeHtml(d.id)}" ${state.selectedDeckId === d.id ? 'selected' : ''}>${escapeHtml(d.name)} (${cnt} 字)</option>`;
    }),
  ].join('');

  return `
    <div class="study-stage">
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">&gt; SESSION LAUNCHER // 準備開始複習</h2>
          <span class="badge badge-cyan">SRS LIGHTWEIGHT</span>
        </div>

        <div class="grid-2" style="margin-bottom: 18px;">
          <div>
            <label class="mono text-muted" style="font-size:12px; display:block; margin-bottom:6px;">TARGET DECK // 選擇詞庫</label>
            <select class="select" data-change="select-study-deck">${deckOptions}</select>
          </div>
          <div>
            <label class="mono text-muted" style="font-size:12px; display:block; margin-bottom:6px;">MODE ENGINE // 題型切換策略</label>
            <select class="select" data-change="select-study-mode">
              <option value="auto" ${state.studyModeOverride === 'auto' ? 'selected' : ''}>自動依熟練度 (Lv.0-1 翻牌 / Lv.2+ 克漏字選擇)</option>
              <option value="flashcard" ${state.studyModeOverride === 'flashcard' ? 'selected' : ''}>強制純翻牌模式 (Flashcard Only)</option>
              <option value="quiz" ${state.studyModeOverride === 'quiz' ? 'selected' : ''}>強制刷題選擇模式 (Cloze / MCQ Only)</option>
            </select>
          </div>
        </div>

        <div class="grid-4" style="margin-bottom: 20px;">
          <div class="kpi-card">
            <div class="kpi-label">DUE NOW // 今日待背</div>
            <div class="kpi-value text-amber">${stats.dueCount}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">NEW // 新單字</div>
            <div class="kpi-value text-cyan">${stats.newCount}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">LEARNING // 學習中</div>
            <div class="kpi-value text-soft">${stats.learningCount + stats.familiarCount}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">MASTERED // Lv.5 熟練</div>
            <div class="kpi-value text-green">${stats.masteredCount}</div>
          </div>
        </div>

        <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
          <button class="btn btn-primary" data-action="start-session" ${stats.dueCount === 0 ? 'disabled' : ''}>
            &gt; START REVIEW (${stats.dueCount}) <span class="kbd">Enter</span>
          </button>
          <button class="btn" data-action="start-ahead" ${pool.length === 0 ? 'disabled' : ''}>
            提前刷全詞庫 (${pool.length})
          </button>
          <button class="btn" data-action="nav" data-view="import">
            匯入 .apkg / CSV / JSON
          </button>
        </div>

        <div class="shortcut-bar" style="margin-top: 20px;">
          <span class="shortcut-item"><span class="kbd">Space</span> 翻牌 / 下一題</span>
          <span class="shortcut-item"><span class="kbd">1-4</span> 自評 / 選答案</span>
          <span class="shortcut-item"><span class="kbd">Z</span> 悔棋 Undo</span>
          <span class="shortcut-item"><span class="kbd">R</span> 重唸發音</span>
          <span class="shortcut-item"><span class="kbd">M</span> 語音切換</span>
        </div>
      </div>
    </div>
  `;
}

function renderSessionComplete(sess) {
  const acc =
    sess.completedCount > 0 ? Math.round((sess.correctCount / sess.completedCount) * 100) : 0;
  return `
    <div class="study-stage">
      <div class="panel" style="text-align:center; padding: 36px 24px;">
        <div class="mono text-green" style="font-size:13px; margin-bottom:8px;">// SESSION COMPLETE</div>
        <h2 style="margin:0 0 18px; font-size:26px;">本輪複習完成！</h2>
        <div class="grid-4" style="max-width:620px; margin:0 auto 24px;">
          <div class="kpi-card">
            <div class="kpi-label">REVIEWED</div>
            <div class="kpi-value text-cyan">${sess.completedCount}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">CORRECT</div>
            <div class="kpi-value text-green">${sess.correctCount}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">RELEARNED</div>
            <div class="kpi-value text-amber">${sess.wrongCount}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">ACCURACY</div>
            <div class="kpi-value">${acc}%</div>
          </div>
        </div>
        <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
          <button class="btn btn-primary" data-action="end-session">返回複習大廳</button>
          <button class="btn" data-action="nav-from-session" data-view="stats">查看分析儀表板</button>
        </div>
      </div>
    </div>
  `;
}

function renderActiveStudy() {
  const sess = state.session;
  if (!sess.question) {
    return renderSessionComplete(sess);
  }

  const q = sess.question;
  const card = q.card;
  const total = sess.queue.length;
  const pct = Math.round((sess.index / total) * 100);
  const deckName = state.decks.find((d) => d.id === card.deckId)?.name || 'Deck';
  const previews = getIntervalPreviews(card);
  const inRelearn = sess.relearnIds.has(card.id);

  let bodyHtml = '';

  if (q.mode === 'flashcard') {
    bodyHtml = `
      <div>
        <div class="word-hero">${escapeHtml(card.word)}</div>
        <div class="phonetic-row">
          ${card.phonetic ? `<span>${escapeHtml(card.phonetic)}</span>` : ''}
          ${card.pos ? `<span class="badge">${escapeHtml(card.pos)}</span>` : ''}
          <button class="btn btn-sm" data-action="speak-word" title="朗讀 [R]">🔊 發音 <span class="kbd">R</span></button>
        </div>
      </div>

      ${
        !sess.revealed
          ? `
            <div style="margin-top:26px;">
              <button class="btn btn-primary" style="width:100%; padding:14px;" data-action="reveal-card">
                顯示解釋與例句 <span class="kbd">Space</span>
              </button>
            </div>
          `
          : `
            <div class="reveal-block">
              <div class="meaning-text">${escapeHtml(card.meaning)}</div>
              ${
                card.example
                  ? `
                    <div class="example-box">
                      <div class="example-en">${escapeHtml(card.example)}</div>
                      ${card.exampleMeaning ? `<div class="example-zh">${escapeHtml(card.exampleMeaning)}</div>` : ''}
                    </div>
                  `
                  : ''
              }
              <div class="rating-row">
                <button class="rate-btn again" data-action="rate" data-rating="again">
                  <span><span class="kbd">1</span> 忘記</span>
                  <span class="text-red" style="font-size:11px;">${previews.again}</span>
                </button>
                <button class="rate-btn hard" data-action="rate" data-rating="hard">
                  <span><span class="kbd">2</span> 模糊</span>
                  <span class="text-amber" style="font-size:11px;">${previews.hard}</span>
                </button>
                <button class="rate-btn good" data-action="rate" data-rating="good">
                  <span><span class="kbd">3</span> 記得</span>
                  <span class="text-green" style="font-size:11px;">${previews.good}</span>
                </button>
              </div>
            </div>
          `
      }
    `;
  } else {
    // Cloze or MCQ Meaning
    const answered = sess.selectedOptionIdx !== null;
    const isCloze = q.mode === 'cloze';
    const promptHtml = isCloze
      ? `<div class="cloze-prompt">${escapeHtml(q.maskedSentence).replace(
          '_______',
          `<span class="cloze-blank">${answered ? escapeHtml(q.matchedText || card.word) : '_______'}</span>`
        )}</div>
        <div class="text-soft" style="font-size:14px; margin-top:6px;">提示詞義：${escapeHtml(card.meaning)}</div>`
      : `<div class="word-hero">${escapeHtml(card.word)}</div>
         <div class="phonetic-row">
           ${card.phonetic ? `<span>${escapeHtml(card.phonetic)}</span>` : ''}
           ${card.pos ? `<span class="badge">${escapeHtml(card.pos)}</span>` : ''}
           <button class="btn btn-sm" data-action="speak-word">🔊 發音 <span class="kbd">R</span></button>
         </div>`;

    const optionsHtml = q.options
      .map((opt, idx) => {
        let cls = 'option-btn';
        if (answered) {
          if (opt.isCorrect) cls += ' correct';
          else if (idx === sess.selectedOptionIdx) cls += ' wrong';
        }
        return `
          <button class="${cls}" data-action="pick-option" data-idx="${idx}" ${answered ? 'disabled' : ''}>
            <span class="kbd">${idx + 1}</span>
            <div>
              <div class="option-label">${escapeHtml(opt.label)}</div>
              ${answered && opt.subLabel ? `<div class="option-sub">${escapeHtml(opt.subLabel)}</div>` : ''}
            </div>
          </button>
        `;
      })
      .join('');

    const pickedOpt = answered ? q.options[sess.selectedOptionIdx] : null;
    const feedbackHtml = answered
      ? `
        <div class="reveal-block">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
            <span class="badge ${pickedOpt.isCorrect ? 'badge-green' : 'badge-red'}">
              ${pickedOpt.isCorrect ? '✓ CORRECT // 已排入下個間隔' : '✕ WRONG // 已加入本輪重練'}
            </span>
            <button class="btn btn-primary" data-action="next-card">
              下一題 <span class="kbd">Space</span>
            </button>
          </div>
          <div style="font-size:18px; font-weight:700;">
            ${escapeHtml(card.word)}
            <span class="mono text-cyan" style="font-size:13px; font-weight:400; margin-left:8px;">${escapeHtml(card.phonetic)}</span>
          </div>
          <div class="text-green" style="margin:4px 0 8px;">${escapeHtml(card.meaning)}</div>
          ${
            card.example
              ? `<div class="example-box">
                   <div class="example-en">${escapeHtml(card.example)}</div>
                   ${card.exampleMeaning ? `<div class="example-zh">${escapeHtml(card.exampleMeaning)}</div>` : ''}
                 </div>`
              : ''
          }
        </div>
      `
      : '';

    bodyHtml = `
      ${promptHtml}
      ${q.fallbackReason ? `<div class="mono text-muted" style="font-size:11px; margin-top:8px;">[降級] ${escapeHtml(q.fallbackReason)}</div>` : ''}
      <div class="options-grid">${optionsHtml}</div>
      ${feedbackHtml}
    `;
  }

  return `
    <div class="study-stage">
      <div class="study-meta-bar">
        <span>DECK: <strong class="text-soft">${escapeHtml(deckName)}</strong></span>
        <span>QUEUE: <strong class="text-cyan">${sess.index + 1}/${total}</strong> | DONE: <strong class="text-green">${sess.completedCount}</strong></span>
        <div style="display:flex; gap:6px;">
          <button class="btn btn-sm" data-action="undo-review" ${sess.undoStack.length === 0 ? 'disabled' : ''}>
            ↩ Undo <span class="kbd">Z</span>
          </button>
          <button class="btn btn-sm" data-action="end-session">
            結束 <span class="kbd">Esc</span>
          </button>
        </div>
      </div>

      <div class="progress-track">
        <div class="progress-fill" style="width:${pct}%"></div>
      </div>

      <div class="flashcard">
        <div class="card-top-tags">
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <span class="badge badge-cyan">Lv.${card.level} (${LEVEL_INTERVALS_DAYS[card.level] || 0}d)</span>
            <span class="badge">${q.mode === 'flashcard' ? '翻牌自評' : q.mode === 'cloze' ? '例句克漏字' : '詞義四選一'}</span>
            ${inRelearn ? '<span class="badge badge-amber">RELEARN</span>' : ''}
            ${sess.isDrill ? '<span class="badge badge-red">難字特訓</span>' : ''}
          </div>
          <span class="mono text-muted" style="font-size:11px;">對 ${card.correctCount || 0} / 錯 ${card.wrongCount || 0}</span>
        </div>
        ${bodyHtml}
      </div>

      <div class="shortcut-bar">
        <span class="shortcut-item"><span class="kbd">Space</span> 翻牌 / 下一題</span>
        <span class="shortcut-item"><span class="kbd">1-4</span> 評分 / 選答</span>
        <span class="shortcut-item"><span class="kbd">Z</span> 悔棋</span>
        <span class="shortcut-item"><span class="kbd">R</span> 發音 (<span class="kbd">Shift+R</span> 例句)</span>
        <span class="shortcut-item"><span class="kbd">M</span> 語音切換</span>
        <span class="shortcut-item"><span class="kbd">Esc</span> 離開</span>
      </div>
    </div>
  `;
}

function renderDecksView() {
  const activeDeckId = state.deckBrowser.deckId || state.decks[0]?.id || '';
  const query = state.deckBrowser.search.trim().toLowerCase();
  const deckCards = state.cards.filter((c) => c.deckId === activeDeckId);
  const filteredCards = query
    ? deckCards.filter(
        (c) =>
          c.word.toLowerCase().includes(query) ||
          c.meaning.toLowerCase().includes(query) ||
          (c.example || '').toLowerCase().includes(query)
      )
    : deckCards;

  const decksGrid = state.decks
    .map((d) => {
      const dCards = state.cards.filter((c) => c.deckId === d.id);
      const s = summarizeCards(dCards);
      const isSelected = d.id === activeDeckId;
      return `
        <div class="deck-card ${isSelected ? 'selected' : ''}">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
            <div>
              <strong style="font-size:16px;">${escapeHtml(d.name)}</strong>
              <div class="text-muted" style="font-size:12px;">${escapeHtml(d.description || '')}</div>
            </div>
            <span class="badge">${escapeHtml((d.sourceType || 'custom').toUpperCase())}</span>
          </div>
          <div class="mono" style="font-size:12px; display:flex; gap:10px; flex-wrap:wrap;">
            <span>總計 ${s.total}</span>
            <span class="text-amber">待背 ${s.dueCount}</span>
            <span class="text-green">熟練 ${s.masteredCount}</span>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button class="btn btn-sm btn-primary" data-action="study-this-deck" data-deck-id="${escapeHtml(d.id)}">開始背此詞庫</button>
            <button class="btn btn-sm" data-action="inspect-deck" data-deck-id="${escapeHtml(d.id)}">檢視單字</button>
            <button class="btn btn-sm btn-danger" data-action="delete-deck" data-deck-id="${escapeHtml(d.id)}">刪除</button>
          </div>
        </div>
      `;
    })
    .join('');

  const rowsHtml = filteredCards
    .slice(0, 200)
    .map(
      (c) => `
      <tr>
        <td>
          <strong>${escapeHtml(c.word)}</strong>
          ${c.phonetic ? `<div class="mono text-cyan" style="font-size:11px;">${escapeHtml(c.phonetic)}</div>` : ''}
        </td>
        <td>${escapeHtml(c.pos)}</td>
        <td>${escapeHtml(c.meaning)}</td>
        <td class="text-soft" style="max-width:280px;">${escapeHtml(c.example)}</td>
        <td class="mono"><span class="badge ${c.level >= 5 ? 'badge-green' : c.level >= 2 ? 'badge-cyan' : ''}">Lv.${c.level}</span></td>
        <td class="mono">${c.correctCount || 0}/${c.wrongCount || 0}</td>
        <td>
          <div style="display:flex; gap:4px;">
            <button class="btn btn-sm" data-action="speak-arbitrary" data-word="${escapeHtml(c.word)}">🔊</button>
            <button class="btn btn-sm" data-action="reset-card" data-card-id="${escapeHtml(c.id)}" title="重設為 Lv.0">↺</button>
            <button class="btn btn-sm btn-danger" data-action="delete-card" data-card-id="${escapeHtml(c.id)}">✕</button>
          </div>
        </td>
      </tr>
    `
    )
    .join('');

  return `
    <div style="display:flex; flex-direction:column; gap:18px;">
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">&gt; DECK REPOSITORY // 詞庫總覽 (${state.decks.length})</h2>
          <button class="btn btn-primary btn-sm" data-action="nav" data-view="import">+ 匯入新詞庫</button>
        </div>
        <div class="grid-2">${decksGrid || '<div class="text-muted">尚無詞庫，請先匯入。</div>'}</div>
      </div>

      ${
        activeDeckId
          ? `
            <div class="panel">
              <div class="panel-header">
                <h2 class="panel-title">&gt; CARD INSPECTOR // ${escapeHtml(state.decks.find((d) => d.id === activeDeckId)?.name || '')} (${filteredCards.length})</h2>
                <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                  <input class="input" style="width:220px; padding:6px 10px;" placeholder="搜尋單字 / 中文 / 例句..." value="${escapeHtml(state.deckBrowser.search)}" data-input="deck-search" data-focus-id="deck-search" />
                  <button class="btn btn-sm" data-action="toggle-add-card">+ 手動補一張</button>
                </div>
              </div>

              ${
                state.deckBrowser.showAddForm
                  ? `
                    <form data-submit="add-single-card" style="background:var(--bg-root); border:1px solid var(--border); padding:14px; border-radius:6px; margin-bottom:14px;">
                      <div class="grid-2" style="margin-bottom:10px;">
                        <input class="input" name="word" placeholder="英文單字 (必填)" required />
                        <input class="input" name="meaning" placeholder="中文解釋 (必填)" required />
                        <input class="input" name="phonetic" placeholder="音標 (選填，如 /ˈres.ə.pi/)" />
                        <input class="input" name="pos" placeholder="詞性 (選填，如 n. / v.)" />
                      </div>
                      <input class="input" name="example" placeholder="英文例句 (選填，用於克漏字測驗)" style="margin-bottom:10px;" />
                      <div style="display:flex; gap:8px;">
                        <button class="btn btn-primary btn-sm" type="submit">儲存單字</button>
                        <button class="btn btn-sm" type="button" data-action="toggle-add-card">取消</button>
                      </div>
                    </form>
                  `
                  : ''
              }

              <div class="term-table-wrap">
                <table class="term-table">
                  <thead>
                    <tr>
                      <th>單字</th><th>詞性</th><th>中文</th><th>例句</th><th>熟練</th><th>對/錯</th><th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rowsHtml || '<tr><td colspan="7" class="text-muted">沒有符合條件的單字</td></tr>'}
                  </tbody>
                </table>
              </div>
              ${filteredCards.length > 200 ? `<div class="mono text-muted" style="font-size:12px; margin-top:8px;">僅顯示前 200 筆，請使用搜尋框過濾</div>` : ''}
            </div>
          `
          : ''
      }
    </div>
  `;
}

function renderStatsView(analytics) {
  const globalStats = summarizeCards(state.cards);

  const heatmapHtml = analytics.heatmapDays
    .map((d) => {
      const cls = d.count === 0 ? '' : d.count < 10 ? 'heat-1' : d.count < 25 ? 'heat-2' : 'heat-3';
      return `<div class="heat-cell ${cls}" title="${d.dateKey}: ${d.count} 題"></div>`;
    })
    .join('');

  const breakdownHtml = analytics.deckBreakdowns
    .map((b) => {
      const t = Math.max(1, b.total);
      const pMaster = (b.masteredCount / t) * 100;
      const pFam = (b.familiarCount / t) * 100;
      const pLearn = (b.learningCount / t) * 100;
      const pNew = (b.newCount / t) * 100;
      return `
        <div style="margin-bottom:12px;">
          <div style="display:flex; justify-content:space-between; font-size:13px; margin-bottom:4px;">
            <strong>${escapeHtml(b.deck.name)}</strong>
            <span class="mono text-muted" style="font-size:11.5px;">
              熟練 ${b.masteredCount} · 熟悉 ${b.familiarCount} · 學習 ${b.learningCount} · 新字 ${b.newCount}
            </span>
          </div>
          <div class="stacked-bar">
            <div style="width:${pMaster}%; background:var(--green);" title="Lv.5 熟練"></div>
            <div style="width:${pFam}%; background:var(--cyan);" title="Lv.3-4 熟悉"></div>
            <div style="width:${pLearn}%; background:var(--amber);" title="Lv.1-2 學習中"></div>
            <div style="width:${pNew}%; background:#263140;" title="Lv.0 新字"></div>
          </div>
        </div>
      `;
    })
    .join('');

  const hardestHtml = analytics.hardestWords
    .map(
      (c, i) => `
      <tr>
        <td class="mono text-muted">#${i + 1}</td>
        <td><strong>${escapeHtml(c.word)}</strong></td>
        <td>${escapeHtml(c.meaning)}</td>
        <td class="text-muted">${escapeHtml(c.deckName)}</td>
        <td class="mono text-red">${c.wrongCount} 次</td>
        <td class="mono text-amber">${c.errorRate}%</td>
      </tr>
    `
    )
    .join('');

  return `
    <div style="display:flex; flex-direction:column; gap:18px;">
      <div class="grid-4">
        <div class="kpi-card">
          <div class="kpi-label">TODAY REVIEWS // 今日作答</div>
          <div class="kpi-value text-green">${analytics.todayCount}</div>
          <div class="mono text-muted" style="font-size:11px;">正確率 ${analytics.todayAccuracy}%</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">STREAK // 連續天數</div>
          <div class="kpi-value text-amber">${analytics.streak}d</div>
          <div class="mono text-muted" style="font-size:11px;">累計 ${analytics.totalReviews} 題</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">ACCURACY // 總體正確率</div>
          <div class="kpi-value text-cyan">${analytics.overallAccuracy}%</div>
          <div class="mono text-muted" style="font-size:11px;">全部歷史紀錄</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">MASTERED // 熟練單字</div>
          <div class="kpi-value">${globalStats.masteredCount}<span class="text-muted" style="font-size:16px;">/${globalStats.total}</span></div>
          <div class="mono text-muted" style="font-size:11px;">Lv.5 (30d 間隔)</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">&gt; 14-DAY REVIEW VOLUME // 作答與對錯</h2>
          </div>
          ${renderDailyHistorySvg(analytics.dailySeries)}
          <div class="mono text-muted" style="font-size:11px; margin-top:6px;">
            <span class="text-green">■</span> 答對 &nbsp; <span class="text-red">■</span> 答錯/忘記
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">&gt; 7-DAY DUE FORECAST // 未來複習負載</h2>
          </div>
          ${renderForecastSvg(analytics.forecastSeries)}
          <div class="mono text-muted" style="font-size:11px; margin-top:6px;">
            預估未來一週每日到期的卡片數量
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">&gt; DECK MASTERY // 詞庫掌握比例</h2>
          </div>
          ${breakdownHtml || '<div class="text-muted">尚無詞庫資料</div>'}
        </div>

        <div class="panel">
          <div class="panel-header">
            <h2 class="panel-title">&gt; 35-DAY HEATMAP // 學習熱力圖</h2>
          </div>
          <div class="heatmap-grid">${heatmapHtml}</div>
          <div class="mono text-muted" style="font-size:11px; margin-top:10px;">
            最近 5 週每日複習熱度（深綠 = 高頻刷題）
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">&gt; HARDEST WORDS // 高錯誤率難字排行</h2>
          <button class="btn btn-sm btn-amber" data-action="drill-hardest" ${analytics.hardestWords.length === 0 ? 'disabled' : ''}>
            ⚡ 立即特訓難字 (${analytics.hardestWords.length})
          </button>
        </div>
        <div class="term-table-wrap">
          <table class="term-table">
            <thead>
              <tr><th>#</th><th>單字</th><th>中文解釋</th><th>所屬詞庫</th><th>錯誤次數</th><th>錯誤率</th></tr>
            </thead>
            <tbody>
              ${hardestHtml || '<tr><td colspan="6" class="text-muted">目前還沒有錯題紀錄，開始刷題後會自動統計難字！</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderImportView() {
  const wiz = state.importWizard;
  const lastBackupStr = state.settings.lastBackupAt
    ? new Date(state.settings.lastBackupAt).toLocaleString('zh-TW')
    : '尚未備份';

  let wizardHtml = '';
  if (wiz) {
    const { parsed, mapping, deckMode, newDeckName, targetDeckId } = wiz;
    const fieldTargets = [
      { key: 'word', label: '單字 Word *', required: true },
      { key: 'meaning', label: '中文解釋 Meaning *', required: true },
      { key: 'phonetic', label: '音標 Phonetic', required: false },
      { key: 'pos', label: '詞性 POS', required: false },
      { key: 'example', label: '英文例句 Example', required: false },
      { key: 'exampleMeaning', label: '例句翻譯', required: false },
    ];

    const mappingInputs = fieldTargets
      .map(
        (t) => `
        <div>
          <label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:4px;">${t.label}</label>
          <select class="select" data-map-target="${t.key}">
            <option value="">-- 不匯入此欄 --</option>
            ${parsed.headers
              .map(
                (h) => `<option value="${escapeHtml(h)}" ${mapping[t.key] === h ? 'selected' : ''}>${escapeHtml(h)}</option>`
              )
              .join('')}
          </select>
        </div>
      `
      )
      .join('');

    const previewRows = parsed.rows.slice(0, 5);
    const previewHeaders = parsed.headers.slice(0, 6);

    wizardHtml = `
      <div class="panel" style="border-color: var(--cyan);">
        <div class="panel-header">
          <h2 class="panel-title">&gt; FIELD MAPPING WIZARD // 欄位對應預覽 (${parsed.rows.length} 筆)</h2>
          <button class="btn btn-sm btn-danger" data-action="cancel-import">取消匯入</button>
        </div>

        ${
          parsed.warnings?.length
            ? `<div class="badge badge-amber" style="margin-bottom:12px;">${escapeHtml(parsed.warnings.join(' '))}</div>`
            : ''
        }

        ${
          parsed.rawMatrix
            ? `
              <label style="display:inline-flex; align-items:center; gap:8px; margin-bottom:14px; font-size:13px; cursor:pointer;">
                <input type="checkbox" data-action="toggle-header-row" ${parsed.hasHeaderRow ? 'checked' : ''} />
                <span>第一列是欄位標題列（若第一列就是單字請取消勾選）</span>
              </label>
            `
            : ''
        }

        <div class="grid-2" style="margin-bottom:16px;">
          <div>
            <label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:4px;">匯入目標</label>
            <select class="select" data-change="wizard-deck-mode">
              <option value="new" ${deckMode === 'new' ? 'selected' : ''}>建立新詞庫</option>
              <option value="existing" ${deckMode === 'existing' ? 'selected' : ''} ${state.decks.length === 0 ? 'disabled' : ''}>加入現有詞庫</option>
            </select>
          </div>
          <div>
            ${
              deckMode === 'new'
                ? `<label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:4px;">新詞庫名稱</label>
                   <input class="input" value="${escapeHtml(newDeckName)}" data-input="wizard-deck-name" data-focus-id="wizard-deck-name" />`
                : `<label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:4px;">選擇現有詞庫</label>
                   <select class="select" data-change="wizard-target-deck">
                     ${state.decks.map((d) => `<option value="${escapeHtml(d.id)}" ${targetDeckId === d.id ? 'selected' : ''}>${escapeHtml(d.name)}</option>`).join('')}
                   </select>`
            }
          </div>
        </div>

        <div class="grid-2" style="margin-bottom:16px;">${mappingInputs}</div>

        <div class="mono text-muted" style="font-size:12px; margin-bottom:6px;">前 5 筆原始解析預覽：</div>
        <div class="term-table-wrap" style="margin-bottom:16px;">
          <table class="term-table">
            <thead>
              <tr>${previewHeaders.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>
            </thead>
            <tbody>
              ${previewRows
                .map(
                  (r) => `<tr>${previewHeaders.map((h) => `<td>${escapeHtml((r[h] || '').slice(0, 90))}</td>`).join('')}</tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <button class="btn btn-primary" data-action="commit-import">
          ✓ 確認匯入 ${parsed.rows.length} 筆單字
        </button>
      </div>
    `;
  }

  return `
    <div style="display:flex; flex-direction:column; gap:18px;">
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">&gt; IMPORT DECK // 匯入 .apkg / CSV / TSV / JSON</h2>
        </div>

        <div class="dropzone" id="import-dropzone" data-action="trigger-file-input">
          <div class="mono text-green" style="font-size:15px; margin-bottom:6px;">拖曳檔案到此處，或點擊選擇檔案</div>
          <div class="text-muted" style="font-size:13px;">
            支援 Anki 牌組 (<code>.apkg</code>)、試算表匯出 (<code>.csv</code> / <code>.tsv</code> / <code>.txt</code>) 與 <code>.json</code>
          </div>
          <input type="file" id="import-file-input" accept=".apkg,.csv,.tsv,.txt,.json" style="display:none;" />
        </div>

        <div style="margin-top:16px;">
          <label class="mono text-muted" style="font-size:12px; display:block; margin-bottom:6px;">或直接貼上 CSV / Tab 分隔單字文字：</label>
          <textarea class="textarea" data-input="paste-import" data-focus-id="paste-import" placeholder="word,meaning,phonetic,pos,example&#10;ubiquitous,無所不在的,/juːˈbɪk.wɪ.təs/,adj.,Smartphones are ubiquitous nowadays.">${escapeHtml(state.pasteText)}</textarea>
          <div style="margin-top:8px;">
            <button class="btn btn-sm" data-action="parse-paste">解析貼上文字</button>
          </div>
        </div>
      </div>

      ${wizardHtml}

      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">&gt; FULL BACKUP &amp; RESTORE // 完整資料備份</h2>
          <span class="mono text-muted" style="font-size:12px;">上次備份：${escapeHtml(lastBackupStr)}</span>
        </div>
        <p class="text-soft" style="margin-top:0; font-size:13.5px;">
          所有詞庫與記憶曲線進度皆儲存於本機 IndexedDB。建議定期下載完整 <code>.json</code> 備份檔，換電腦或重灌瀏覽器時可一鍵無損還原。
        </p>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button class="btn btn-primary" data-action="export-backup">⬇ 匯出完整備份 (.json)</button>
          <button class="btn" data-action="trigger-restore-input">⬆ 從備份檔還原 (.json)</button>
          <input type="file" id="restore-file-input" accept=".json" style="display:none;" />
        </div>
      </div>
    </div>
  `;
}

function renderConfigView() {
  const s = state.settings;
  return `
    <div class="study-stage">
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">&gt; SYSTEM CONFIG // 偏好與語音設定</h2>
        </div>

        <div style="display:flex; flex-direction:column; gap:16px;">
          <div>
            <label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:6px;">每日複習目標 (DAILY GOAL)</label>
            <input class="input" type="number" min="5" max="500" value="${s.dailyGoal}" data-change="cfg-daily-goal" />
          </div>

          <div class="grid-2">
            <div>
              <label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:6px;">TTS 語音觸發模式 [M]</label>
              <select class="select" data-change="cfg-tts-mode">
                <option value="auto" ${s.ttsMode === 'auto' ? 'selected' : ''}>自動朗讀（翻牌 / 出題自動發音）</option>
                <option value="manual" ${s.ttsMode === 'manual' ? 'selected' : ''}>手動觸發（按 R 鍵才發音）</option>
                <option value="off" ${s.ttsMode === 'off' ? 'selected' : ''}>完全靜音</option>
              </select>
            </div>
            <div>
              <label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:6px;">口音偏好 (ACCENT)</label>
              <select class="select" data-change="cfg-tts-accent">
                <option value="en-US" ${s.ttsAccent === 'en-US' ? 'selected' : ''}>美式英文 (en-US)</option>
                <option value="en-GB" ${s.ttsAccent === 'en-GB' ? 'selected' : ''}>英式英文 (en-GB)</option>
              </select>
            </div>
          </div>

          <div class="grid-2">
            <div>
              <label class="mono text-soft" style="font-size:12px; display:block; margin-bottom:6px;">語速 (${s.ttsRate}x)</label>
              <input class="input" type="range" min="0.7" max="1.3" step="0.05" value="${s.ttsRate}" data-change="cfg-tts-rate" />
            </div>
            <div style="display:flex; align-items:flex-end;">
              <button class="btn" data-action="test-tts">🔊 測試發音 (Resilient)</button>
            </div>
          </div>

          <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-size:14px;">
            <input type="checkbox" data-change="cfg-auto-advance" ${s.autoAdvanceOnCorrect ? 'checked' : ''} />
            <span>選擇題 / 克漏字答對後自動跳下一題（加速盲操節奏）</span>
          </label>

          <div style="border-top:1px solid var(--border); padding-top:16px; display:flex; gap:10px; flex-wrap:wrap;">
            <button class="btn btn-sm" data-action="reseed-starter">補齊內建詞庫（示範 24 字 + 多益 700+ 120 字）</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderHelpModal() {
  if (!state.showHelpModal) return '';
  return `
    <div class="modal-backdrop" data-action="close-help-backdrop">
      <div class="modal-box">
        <div class="panel-header">
          <h2 class="panel-title">&gt; KEYBOARD CHEAT SHEET // 全鍵盤操作手冊</h2>
          <button class="btn btn-sm" data-action="toggle-help">關閉 <span class="kbd">Esc</span></button>
        </div>
        <div class="term-table-wrap">
          <table class="term-table">
            <tbody>
              <tr><td class="mono"><span class="kbd">Space</span> / <span class="kbd">Enter</span></td><td>翻開單字卡 / 進入下一題 / 大廳開始複習</td></tr>
              <tr><td class="mono"><span class="kbd">1</span> <span class="kbd">2</span> <span class="kbd">3</span> <span class="kbd">4</span></td><td>翻牌評分 (1忘記 2模糊 3記得) 或 選擇題四選一</td></tr>
              <tr><td class="mono"><span class="kbd">Z</span> / <span class="kbd">Ctrl+Z</span></td><td>Undo 悔棋，撤銷上一題評分與紀錄</td></tr>
              <tr><td class="mono"><span class="kbd">R</span> / <span class="kbd">Shift+R</span></td><td>朗讀當前單字 / 朗讀英文例句</td></tr>
              <tr><td class="mono"><span class="kbd">M</span></td><td>循環切換 TTS 語音模式 (AUTO → MANUAL → OFF)</td></tr>
              <tr><td class="mono"><span class="kbd">Alt+1</span> ~ <span class="kbd">Alt+5</span></td><td>切換主頁面 (STUDY / DECKS / STATS / IMPORT / CONFIG)</td></tr>
              <tr><td class="mono"><span class="kbd">?</span></td><td>開關此快捷鍵說明視窗</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  if (!state.ready) return;

  // Preserve active input focus/caret if user is typing
  const activeEl = document.activeElement;
  const focusId = activeEl?.getAttribute?.('data-focus-id');
  const selStart = activeEl?.selectionStart;
  const selEnd = activeEl?.selectionEnd;

  const analytics = computeAnalytics(state.decks, state.cards, state.logs);
  let mainContent = '';

  if (state.view === 'study') {
    mainContent = state.session ? renderActiveStudy() : renderStudyLauncher();
  } else if (state.view === 'decks') {
    mainContent = renderDecksView();
  } else if (state.view === 'stats') {
    mainContent = renderStatsView(analytics);
  } else if (state.view === 'import') {
    mainContent = renderImportView();
  } else if (state.view === 'config') {
    mainContent = renderConfigView();
  }

  root.innerHTML = `
    ${renderTopBar(analytics)}
    <main class="main-wrap">${mainContent}</main>
    ${renderHelpModal()}
    ${state.toast ? `<div class="toast ${state.toast.isError ? 'error' : ''}">${escapeHtml(state.toast.msg)}</div>` : ''}
  `;

  bindDropzone();

  if (focusId) {
    const nextFocus = root.querySelector(`[data-focus-id="${focusId}"]`);
    if (nextFocus) {
      nextFocus.focus();
      if (typeof selStart === 'number' && typeof nextFocus.setSelectionRange === 'function') {
        nextFocus.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

function bindDropzone() {
  const dz = document.getElementById('import-dropzone');
  const fileInput = document.getElementById('import-file-input');
  if (dz && fileInput) {
    dz.ondragover = (e) => {
      e.preventDefault();
      dz.classList.add('dragover');
    };
    dz.ondragleave = () => dz.classList.remove('dragover');
    dz.ondrop = (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleImportFile(file);
    };
    fileInput.onchange = (e) => {
      const file = e.target.files?.[0];
      if (file) handleImportFile(file);
    };
  }

  const restoreInput = document.getElementById('restore-file-input');
  if (restoreInput) {
    restoreInput.onchange = (e) => {
      const file = e.target.files?.[0];
      if (file) restoreFullBackupFile(file);
    };
  }
}

/* ==================== EVENT DELEGATION ==================== */

document.addEventListener('click', async (e) => {
  const target = e.target.closest('[data-action]');
  if (!target) return;
  const action = target.getAttribute('data-action');

  if (action === 'nav') {
    const view = target.getAttribute('data-view');
    if (view) {
      if (state.session && view !== 'study') endStudySession();
      state.view = view;
      render();
    }
  } else if (action === 'nav-from-session') {
    const view = target.getAttribute('data-view');
    endStudySession();
    state.view = view;
    render();
  } else if (action === 'cycle-tts') {
    await cycleTtsMode();
  } else if (action === 'toggle-help') {
    state.showHelpModal = !state.showHelpModal;
    render();
  } else if (action === 'close-help-backdrop') {
    if (e.target === target) {
      state.showHelpModal = false;
      render();
    }
  } else if (action === 'start-session') {
    startStudySession({ includeAhead: false });
  } else if (action === 'start-ahead') {
    startStudySession({ includeAhead: true });
  } else if (action === 'end-session') {
    endStudySession();
  } else if (action === 'reveal-card') {
    if (state.session && !state.session.revealed) {
      state.session.revealed = true;
      render();
    }
  } else if (action === 'rate') {
    const rating = target.getAttribute('data-rating');
    await commitCardOutcome(rating);
  } else if (action === 'pick-option') {
    const idx = Number(target.getAttribute('data-idx'));
    selectQuizOption(idx);
  } else if (action === 'next-card') {
    advanceSessionCard();
  } else if (action === 'undo-review') {
    await undoLastReview();
  } else if (action === 'speak-word') {
    speakCurrentCard(false);
  } else if (action === 'speak-arbitrary') {
    const word = target.getAttribute('data-word');
    tts.speak(word, { accent: state.settings.ttsAccent, rate: state.settings.ttsRate });
  } else if (action === 'study-this-deck') {
    state.selectedDeckId = target.getAttribute('data-deck-id');
    startStudySession({ includeAhead: true });
  } else if (action === 'inspect-deck') {
    state.deckBrowser.deckId = target.getAttribute('data-deck-id');
    state.deckBrowser.search = '';
    render();
  } else if (action === 'delete-deck') {
    const deckId = target.getAttribute('data-deck-id');
    const deck = state.decks.find((d) => d.id === deckId);
    if (!deck) return;
    if (!confirm(`確定刪除詞庫「${deck.name}」與其中所有單字及複習紀錄？`)) return;
    await db.deleteDeck(deckId);
    state.decks = state.decks.filter((d) => d.id !== deckId);
    state.cards = state.cards.filter((c) => c.deckId !== deckId);
    state.logs = state.logs.filter((l) => l.deckId !== deckId);
    if (state.deckBrowser.deckId === deckId) state.deckBrowser.deckId = state.decks[0]?.id || '';
    if (state.selectedDeckId === deckId) state.selectedDeckId = 'ALL';
    render();
    showToast(`已刪除詞庫：${deck.name}`);
  } else if (action === 'reset-card') {
    const cardId = target.getAttribute('data-card-id');
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) return;
    const updated = { ...card, level: 0, intervalDays: 0, dueAt: Date.now() };
    await db.saveCard(updated);
    state.cards = state.cards.map((c) => (c.id === cardId ? updated : c));
    render();
    showToast(`已重設「${card.word}」熟練度為 Lv.0`);
  } else if (action === 'delete-card') {
    const cardId = target.getAttribute('data-card-id');
    await db.deleteCard(cardId);
    state.cards = state.cards.filter((c) => c.id !== cardId);
    render();
  } else if (action === 'toggle-add-card') {
    state.deckBrowser.showAddForm = !state.deckBrowser.showAddForm;
    render();
  } else if (action === 'drill-hardest') {
    const analytics = computeAnalytics(state.decks, state.cards, state.logs);
    const hardCards = analytics.hardestWords
      .map((hw) => state.cards.find((c) => c.id === hw.id))
      .filter(Boolean);
    startStudySession({ customCards: hardCards, isDrill: true });
  } else if (action === 'trigger-file-input') {
    document.getElementById('import-file-input')?.click();
  } else if (action === 'trigger-restore-input') {
    document.getElementById('restore-file-input')?.click();
  } else if (action === 'parse-paste') {
    handlePasteImport();
  } else if (action === 'cancel-import') {
    state.importWizard = null;
    render();
  } else if (action === 'toggle-header-row') {
    if (state.importWizard) {
      const nextParsed = toggleDelimitedHeaderMode(state.importWizard.parsed, target.checked);
      state.importWizard.parsed = nextParsed;
      state.importWizard.mapping = guessFieldMapping(nextParsed.headers, nextParsed.rows);
      render();
    }
  } else if (action === 'commit-import') {
    await commitImportWizard();
  } else if (action === 'export-backup') {
    await downloadFullBackup();
  } else if (action === 'test-tts') {
    tts.speak('Resilient systems mitigate data loss.', {
      accent: state.settings.ttsAccent,
      rate: state.settings.ttsRate,
    });
  } else if (action === 'reseed-starter') {
    const starter = createStarterDataset();
    const toeic = createToeic700Dataset();
    for (const builtin of [starter, toeic]) {
      if (!state.decks.some((d) => d.id === builtin.deck.id)) {
        await db.saveDeck(builtin.deck);
        state.decks.push(builtin.deck);
      }
    }
    const existingIds = new Set(state.cards.map((c) => c.id));
    const missing = [...starter.cards, ...toeic.cards].filter((c) => !existingIds.has(c.id));
    if (missing.length > 0) {
      await db.saveCardsBulk(missing);
      state.cards.push(...missing);
    }
    render();
    showToast(`內建詞庫已補齊（新增 ${missing.length} 張）`);
  }
});

document.addEventListener('change', async (e) => {
  const el = e.target;
  const changeType = el.getAttribute('data-change');
  const mapTarget = el.getAttribute('data-map-target');

  if (mapTarget && state.importWizard) {
    state.importWizard.mapping[mapTarget] = el.value;
    return;
  }

  if (changeType === 'select-study-deck') {
    state.selectedDeckId = el.value;
    render();
  } else if (changeType === 'select-study-mode') {
    state.studyModeOverride = el.value;
    render();
  } else if (changeType === 'wizard-deck-mode' && state.importWizard) {
    state.importWizard.deckMode = el.value;
    render();
  } else if (changeType === 'wizard-target-deck' && state.importWizard) {
    state.importWizard.targetDeckId = el.value;
  } else if (changeType === 'cfg-daily-goal') {
    const val = Math.max(5, Math.min(500, Number(el.value) || 30));
    state.settings = await db.saveSettings({ ...state.settings, dailyGoal: val });
    render();
  } else if (changeType === 'cfg-tts-mode') {
    state.settings = await db.saveSettings({ ...state.settings, ttsMode: el.value });
    if (el.value === 'off') tts.stop();
    render();
  } else if (changeType === 'cfg-tts-accent') {
    state.settings = await db.saveSettings({ ...state.settings, ttsAccent: el.value });
    render();
  } else if (changeType === 'cfg-tts-rate') {
    state.settings = await db.saveSettings({ ...state.settings, ttsRate: Number(el.value) || 1.0 });
    render();
  } else if (changeType === 'cfg-auto-advance') {
    state.settings = await db.saveSettings({
      ...state.settings,
      autoAdvanceOnCorrect: el.checked,
    });
    render();
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  const inputType = el.getAttribute('data-input');
  if (inputType === 'deck-search') {
    state.deckBrowser.search = el.value;
    render();
  } else if (inputType === 'paste-import') {
    state.pasteText = el.value;
  } else if (inputType === 'wizard-deck-name' && state.importWizard) {
    state.importWizard.newDeckName = el.value;
  }
});

document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (form.getAttribute('data-submit') === 'add-single-card') {
    e.preventDefault();
    const fd = new FormData(form);
    const card = createCardRecord({
      deckId: state.deckBrowser.deckId,
      word: fd.get('word'),
      meaning: fd.get('meaning'),
      phonetic: fd.get('phonetic'),
      pos: fd.get('pos'),
      example: fd.get('example'),
    });
    await db.saveCard(card);
    state.cards.push(card);
    state.deckBrowser.showAddForm = false;
    render();
    showToast(`已新增單字：${card.word}`);
  }
});

/* ==================== GLOBAL KEYBOARD ROUTER ==================== */

document.addEventListener('keydown', async (e) => {
  const tag = e.target?.tagName;
  const isTyping =
    tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable;

  if (e.key === 'Escape') {
    if (state.showHelpModal) {
      state.showHelpModal = false;
      render();
      return;
    }
    if (isTyping) {
      e.target.blur();
      return;
    }
    if (state.session) {
      endStudySession();
      return;
    }
  }

  if (isTyping) return;

  // View switching Alt+1..5
  if (e.altKey && ['1', '2', '3', '4', '5'].includes(e.key)) {
    e.preventDefault();
    const targetView = VIEWS[Number(e.key) - 1]?.id;
    if (targetView) {
      if (state.session && targetView !== 'study') endStudySession();
      state.view = targetView;
      render();
    }
    return;
  }

  if (e.key === '?' || (e.shiftKey && e.key === '/')) {
    e.preventDefault();
    state.showHelpModal = !state.showHelpModal;
    render();
    return;
  }

  if (state.showHelpModal) return;

  // Launcher quick-start
  if (state.view === 'study' && !state.session && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    startStudySession({ includeAhead: false });
    return;
  }

  // Active Study Session controls
  const sess = state.session;
  if (state.view === 'study' && sess && !sess.question && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    endStudySession();
    return;
  }
  if (state.view !== 'study' || !sess || !sess.question) return;

  const lower = e.key.toLowerCase();

  if (lower === 'z' || ((e.ctrlKey || e.metaKey) && lower === 'z')) {
    e.preventDefault();
    await undoLastReview();
    return;
  }

  if (lower === 'r') {
    e.preventDefault();
    speakCurrentCard(e.shiftKey);
    return;
  }

  if (lower === 'm') {
    e.preventDefault();
    await cycleTtsMode();
    return;
  }

  const q = sess.question;
  if (q.mode === 'flashcard') {
    if (!sess.revealed && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      sess.revealed = true;
      render();
    } else if (sess.revealed) {
      if (e.key === '1') {
        e.preventDefault();
        await commitCardOutcome('again');
      } else if (e.key === '2') {
        e.preventDefault();
        await commitCardOutcome('hard');
      } else if (e.key === '3') {
        e.preventDefault();
        await commitCardOutcome('good');
      }
    }
  } else {
    // Cloze or MCQ Meaning
    if (sess.selectedOptionIdx === null && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      selectQuizOption(Number(e.key) - 1);
    } else if (sess.selectedOptionIdx !== null && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      advanceSessionCard();
    }
  }
});

bootstrap();
