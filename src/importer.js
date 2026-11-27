/**
 * Importers for CSV/TSV, JSON, and Anki .apkg (JSZip + sql.js SQLite WASM).
 * Outputs a unified preview table { deckName, headers, rows, hasHeader, warnings }
 * ready for the interactive Field Mapping Wizard.
 */

import { unwrapAnkiCloze } from './cloze.js';

export function cleanAnkiText(raw) {
  if (raw == null) return '';
  let text = String(raw);
  // Remove style/script blocks
  text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  // Remove [sound:...] markers
  text = text.replace(/\[sound:[^\]]*\]/gi, ' ');
  // Convert block/line-break tags to spaces
  text = text.replace(/<(\/?)(br|p|div|li|tr|h[1-6])[^>]*>/gi, ' ');
  // Strip remaining HTML tags
  text = text.replace(/<[^>]+>/g, '');
  // Decode common HTML entities
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–');
  // Unwrap Anki cloze syntax {{c1::word::hint}} -> word
  text = unwrapAnkiCloze(text);
  // Collapse whitespace
  return text.replace(/\s+/g, ' ').trim();
}

function detectDelimiter(sampleLine) {
  const counts = { '\t': 0, ',': 0, ';': 0 };
  let inQuotes = false;
  for (let i = 0; i < sampleLine.length; i += 1) {
    const ch = sampleLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && ch in counts) {
      counts[ch] += 1;
    }
  }
  if (counts['\t'] > 0 && counts['\t'] >= counts[',']) return '\t';
  if (counts[';'] > counts[',']) return ';';
  return ',';
}

/**
 * Parse CSV/TSV text respecting RFC-4180 quotes and embedded newlines.
 */
export function parseDelimitedText(rawText, fileName = 'imported_deck') {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const linesPreview = text.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const delimiter = detectDelimiter(linesPreview);

  const matrix = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cleanAnkiText(field));
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cleanAnkiText(field));
      if (row.some((cell) => cell !== '')) matrix.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cleanAnkiText(field));
      if (row.some((cell) => cell !== '')) matrix.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(cleanAnkiText(field));
    if (row.some((cell) => cell !== '')) matrix.push(row);
  }

  if (matrix.length === 0) {
    throw new Error('檔案內容為空，無法解析任何單字資料');
  }

  const maxCols = Math.max(...matrix.map((r) => r.length));
  const normalizedMatrix = matrix.map((r) => {
    const padded = [...r];
    while (padded.length < maxCols) padded.push('');
    return padded;
  });

  // Heuristic: check if row 0 looks like a header row
  const headerKeywords = /^(word|term|front|english|vocab|meaning|back|def|definition|chinese|phonetic|ipa|pos|example|sentence|單字|英文|中文|解釋|翻譯|音標|詞性|例句)/i;
  const firstRowLooksLikeHeader = normalizedMatrix[0].some((cell) => headerKeywords.test(cell.trim()));

  const headers = firstRowLooksLikeHeader
    ? normalizedMatrix[0].map((h, idx) => h || `Column_${idx + 1}`)
    : Array.from({ length: maxCols }, (_, idx) => `Column_${idx + 1}`);

  const dataRows = firstRowLooksLikeHeader ? normalizedMatrix.slice(1) : normalizedMatrix;
  const rows = dataRows.map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] || '';
    });
    return obj;
  });

  return {
    sourceType: delimiter === '\t' ? 'tsv' : 'csv',
    deckName: fileName.replace(/\.[^.]+$/, ''),
    headers,
    rows,
    rawMatrix: normalizedMatrix,
    hasHeaderRow: firstRowLooksLikeHeader,
    warnings: [],
  };
}

/**
 * Parse JSON text supporting array of objects or { cards: [...] }.
 */
export function parseJsonImport(rawText, fileName = 'imported_json') {
  let parsed;
  try {
    parsed = JSON.parse(String(rawText || '').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('JSON 解析失敗，請確認檔案格式正確');
  }

  let items = null;
  let deckName = fileName.replace(/\.[^.]+$/, '');

  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && Array.isArray(parsed.cards)) {
    items = parsed.cards;
    if (parsed.deckName) deckName = String(parsed.deckName);
  } else if (parsed && Array.isArray(parsed.words)) {
    items = parsed.words;
  }

  if (!items || items.length === 0) {
    throw new Error('JSON 中找不到任何單字陣列（需為陣列或含 cards 陣列）');
  }

  const headerSet = new Set();
  for (const item of items.slice(0, 100)) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      Object.keys(item).forEach((k) => headerSet.add(k));
    }
  }
  const headers = Array.from(headerSet);
  if (headers.length === 0) {
    throw new Error('JSON 陣列元素必須是包含欄位的物件');
  }

  const rows = items
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const obj = {};
      for (const h of headers) {
        obj[h] = cleanAnkiText(item[h] ?? '');
      }
      return obj;
    });

  return {
    sourceType: 'json',
    deckName,
    headers,
    rows,
    hasHeaderRow: false,
    warnings: [],
  };
}

let cachedSqlJs = null;

async function getSqlJs() {
  if (cachedSqlJs) return cachedSqlJs;
  if (typeof window.initSqlJs !== 'function') {
    throw new Error('SQLite WASM (sql-wasm.js) 尚未載入');
  }
  cachedSqlJs = await window.initSqlJs({
    locateFile: (file) => `./vendor/${file}`,
  });
  return cachedSqlJs;
}

/**
 * Parse an Anki .apkg archive directly in the browser using JSZip + sql.js.
 */
export async function parseApkgBuffer(arrayBuffer, fileName = 'anki_deck.apkg') {
  if (typeof window.JSZip !== 'function') {
    throw new Error('JSZip 尚未載入');
  }

  const zip = await window.JSZip.loadAsync(arrayBuffer);
  const warnings = [];

  const hasAnki21b = Boolean(zip.file('collection.anki21b'));
  const anki21File = zip.file('collection.anki21');
  const anki2File = zip.file('collection.anki2');

  if (!anki21File && !anki2File) {
    if (hasAnki21b) {
      throw new Error(
        '此 .apkg 為 Anki 2.1.50+ 新版 Zstd 壓縮格式 (collection.anki21b)，瀏覽器端暫不支援 Zstd 解壓。請在 Anki 匯出時勾選「支援舊版 Anki」再匯入。'
      );
    }
    throw new Error('無效的 .apkg 檔案：壓縮包內找不到 collection.anki21 或 collection.anki2');
  }

  const targetEntry = anki21File || anki2File;
  const dbBytes = await targetEntry.async('uint8array');
  const SQL = await getSqlJs();
  const sqlDb = new SQL.Database(dbBytes);

  try {
    // Extract models & decks metadata
    let models = {};
    let deckName = fileName.replace(/\.apkg$/i, '');

    const colRes = sqlDb.exec('SELECT models, decks FROM col LIMIT 1');
    if (colRes.length > 0 && colRes[0].values.length > 0) {
      const [modelsRaw, decksRaw] = colRes[0].values[0];
      try {
        models = JSON.parse(modelsRaw || '{}');
      } catch {
        models = {};
      }
      try {
        const decksObj = JSON.parse(decksRaw || '{}');
        const deckNames = Object.values(decksObj)
          .map((d) => d && d.name)
          .filter((name) => name && name !== 'Default');
        if (deckNames.length > 0) {
          deckName = deckNames[0].split('::').pop();
        }
      } catch {
        // Ignore malformed deck metadata
      }
    }

    const notesRes = sqlDb.exec('SELECT id, mid, flds FROM notes');
    if (!notesRes.length || !notesRes[0].values.length) {
      throw new Error('此 .apkg 檔案內沒有任何筆記 (notes)');
    }

    const rawNotes = notesRes[0].values;

    // Check for Anki placeholder stub when .anki21b wasn't selected
    if (
      rawNotes.length === 1 &&
      String(rawNotes[0][2] || '').includes('Please update to the latest Anki version')
    ) {
      throw new Error(
        '此 .apkg 主要資料使用 Zstd 壓縮 (collection.anki21b)，請在 Anki 匯出時選擇舊版相容格式或匯出純文字 TSV。'
      );
    }

    // Collect unified field names across models encountered
    const headerSet = new Set();
    const parsedRows = [];

    for (const [, mid, fldsStr] of rawNotes) {
      const parts = String(fldsStr || '').split('\x1f');
      const model = models[String(mid)];
      const fieldDefs = model && Array.isArray(model.flds) ? model.flds : null;
      const rowObj = {};

      parts.forEach((rawVal, idx) => {
        const colName =
          fieldDefs && fieldDefs[idx] && fieldDefs[idx].name
            ? fieldDefs[idx].name
            : `Field_${idx + 1}`;
        headerSet.add(colName);
        rowObj[colName] = cleanAnkiText(rawVal);
      });

      // Skip completely empty rows
      if (Object.values(rowObj).some((v) => v !== '')) {
        parsedRows.push(rowObj);
      }
    }

    const headers = Array.from(headerSet);
    const normalizedRows = parsedRows.map((r) => {
      const full = {};
      for (const h of headers) {
        full[h] = r[h] || '';
      }
      return full;
    });

    if (Object.keys(models).length > 1) {
      warnings.push(`偵測到 ${Object.keys(models).length} 種 Anki 卡片模板，已合併欄位供對應選擇。`);
    }

    return {
      sourceType: 'apkg',
      deckName,
      headers,
      rows: normalizedRows,
      hasHeaderRow: false,
      warnings,
    };
  } finally {
    sqlDb.close();
  }
}

/**
 * Rebuild rows when user toggles "First row is header" on CSV/TSV imports.
 */
export function toggleDelimitedHeaderMode(parsed, useFirstRowAsHeader) {
  if (!parsed.rawMatrix || parsed.rawMatrix.length === 0) return parsed;
  const maxCols = parsed.rawMatrix[0].length;
  const headers = useFirstRowAsHeader
    ? parsed.rawMatrix[0].map((h, idx) => h || `Column_${idx + 1}`)
    : Array.from({ length: maxCols }, (_, idx) => `Column_${idx + 1}`);
  const dataRows = useFirstRowAsHeader ? parsed.rawMatrix.slice(1) : parsed.rawMatrix;
  const rows = dataRows.map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] || '';
    });
    return obj;
  });
  return {
    ...parsed,
    headers,
    rows,
    hasHeaderRow: useFirstRowAsHeader,
  };
}

/**
 * Auto-guess target field mapping from column headers and sample values.
 */
export function guessFieldMapping(headers, sampleRows = []) {
  const mapping = {
    word: '',
    meaning: '',
    phonetic: '',
    pos: '',
    example: '',
    exampleMeaning: '',
  };

  const matchers = {
    word: /^(word|term|front|vocab|english|expression|headword|單字|英文|詞彙)$/i,
    meaning: /^(meaning|back|def|definition|translation|chinese|zh|gloss|中文|解釋|翻譯|詞義)$/i,
    phonetic: /^(phonetic|ipa|pronunciation|kk|sound|音標)$/i,
    pos: /^(pos|part_of_speech|part|grammar|詞性)$/i,
    example: /^(example|sentence|context|sample|ex|例句)$/i,
    exampleMeaning: /^(example_?meaning|example_?zh|sentence_?zh|sentence_?trans|例句翻譯|例句中文)$/i,
  };

  const used = new Set();

  // Pass 1: exact / strong header name match
  for (const [target, regex] of Object.entries(matchers)) {
    const found = headers.find((h) => !used.has(h) && regex.test(h.trim()));
    if (found) {
      mapping[target] = found;
      used.add(found);
    }
  }

  // Pass 2: substring header match
  const subMatchers = {
    word: /(word|front|term|english|單字)/i,
    meaning: /(mean|back|def|trans|zh|中文|解釋)/i,
    phonetic: /(ipa|phon|音標)/i,
    pos: /(pos|part|詞性)/i,
    exampleMeaning: /(ex.*(zh|trans|mean)|例句.*(中|譯))/i,
    example: /(example|sentence|例句)/i,
  };

  for (const [target, regex] of Object.entries(subMatchers)) {
    if (mapping[target]) continue;
    const found = headers.find((h) => !used.has(h) && regex.test(h));
    if (found) {
      mapping[target] = found;
      used.add(found);
    }
  }

  // Pass 3: content fallback when columns are generic (e.g. Column_1, Column_2)
  if (!mapping.word && headers.length >= 1) {
    mapping.word = headers[0];
    used.add(headers[0]);
  }
  if (!mapping.meaning) {
    const fallback = headers.find((h) => !used.has(h));
    if (fallback) {
      mapping.meaning = fallback;
      used.add(fallback);
    }
  }

  // Check if sample values look swapped (e.g., col1 has CJK and col2 is ASCII)
  if (sampleRows.length > 0 && mapping.word && mapping.meaning) {
    const hasCJK = (s) => /[\u4e00-\u9fff]/.test(s || '');
    const wordSample = sampleRows.slice(0, 5).map((r) => r[mapping.word]).join(' ');
    const meanSample = sampleRows.slice(0, 5).map((r) => r[mapping.meaning]).join(' ');
    if (hasCJK(wordSample) && !hasCJK(meanSample) && /^[a-zA-Z\s'-]+$/.test(meanSample.trim())) {
      const tmp = mapping.word;
      mapping.word = mapping.meaning;
      mapping.meaning = tmp;
    }
  }

  return mapping;
}
