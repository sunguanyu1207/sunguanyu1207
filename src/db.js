/**
 * IndexedDB persistence layer for LEXICON//TERM.
 * Stores decks, cards, review logs, and user preferences locally in browser storage.
 */

const DB_NAME = 'lexicon_term_db';
const DB_VERSION = 1;

export const DEFAULT_SETTINGS = {
  ttsMode: 'auto', // 'auto' | 'manual' | 'off'
  ttsAccent: 'en-US', // 'en-US' | 'en-GB'
  ttsRate: 1.0,
  dailyGoal: 30,
  autoAdvanceOnCorrect: false,
  lastBackupAt: null,
};

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('decks')) {
        db.createObjectStore('decks', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('cards')) {
        const cards = db.createObjectStore('cards', { keyPath: 'id' });
        cards.createIndex('deckId', 'deckId', { unique: false });
        cards.createIndex('dueAt', 'dueAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('logs')) {
        const logs = db.createObjectStore('logs', { keyPath: 'id' });
        logs.createIndex('dateKey', 'dateKey', { unique: false });
        logs.createIndex('cardId', 'cardId', { unique: false });
        logs.createIndex('deckId', 'deckId', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txPromise(db, storeNames, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    result = fn(tx);
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class LexiconDB {
  constructor() {
    this.db = null;
  }

  async init() {
    if (!this.db) {
      this.db = await openDatabase();
    }
    return this.db;
  }

  async getAllDecks() {
    const db = await this.init();
    return txPromise(db, ['decks'], 'readonly', (tx) =>
      reqToPromise(tx.objectStore('decks').getAll())
    );
  }

  async saveDeck(deck) {
    const db = await this.init();
    return txPromise(db, ['decks'], 'readwrite', (tx) =>
      reqToPromise(tx.objectStore('decks').put(deck))
    );
  }

  async deleteDeck(deckId) {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['decks', 'cards', 'logs'], 'readwrite');
      tx.objectStore('decks').delete(deckId);

      const cardIdx = tx.objectStore('cards').index('deckId');
      cardIdx.openCursor(IDBKeyRange.only(deckId)).onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };

      const logIdx = tx.objectStore('logs').index('deckId');
      logIdx.openCursor(IDBKeyRange.only(deckId)).onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getAllCards() {
    const db = await this.init();
    return txPromise(db, ['cards'], 'readonly', (tx) =>
      reqToPromise(tx.objectStore('cards').getAll())
    );
  }

  async getCardsByDeck(deckId) {
    const db = await this.init();
    return txPromise(db, ['cards'], 'readonly', (tx) =>
      reqToPromise(tx.objectStore('cards').index('deckId').getAll(deckId))
    );
  }

  async saveCard(card) {
    const db = await this.init();
    return txPromise(db, ['cards'], 'readwrite', (tx) =>
      reqToPromise(tx.objectStore('cards').put(card))
    );
  }

  async saveCardsBulk(cards) {
    const db = await this.init();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['cards'], 'readwrite');
      const store = tx.objectStore('cards');
      for (const card of cards) {
        store.put(card);
      }
      tx.oncomplete = () => resolve(cards.length);
      tx.onerror = () => reject(tx.error);
    });
  }

  async deleteCard(cardId) {
    const db = await this.init();
    return txPromise(db, ['cards'], 'readwrite', (tx) =>
      reqToPromise(tx.objectStore('cards').delete(cardId))
    );
  }

  async getAllLogs() {
    const db = await this.init();
    return txPromise(db, ['logs'], 'readonly', (tx) =>
      reqToPromise(tx.objectStore('logs').getAll())
    );
  }

  async addLog(log) {
    const db = await this.init();
    return txPromise(db, ['logs'], 'readwrite', (tx) =>
      reqToPromise(tx.objectStore('logs').put(log))
    );
  }

  async deleteLog(logId) {
    const db = await this.init();
    return txPromise(db, ['logs'], 'readwrite', (tx) =>
      reqToPromise(tx.objectStore('logs').delete(logId))
    );
  }

  async getMeta(key) {
    const db = await this.init();
    const row = await txPromise(db, ['meta'], 'readonly', (tx) =>
      reqToPromise(tx.objectStore('meta').get(key))
    );
    return row ? row.value : undefined;
  }

  async setMeta(key, value) {
    const db = await this.init();
    return txPromise(db, ['meta'], 'readwrite', (tx) =>
      reqToPromise(tx.objectStore('meta').put({ key, value }))
    );
  }

  async getSettings() {
    const saved = await this.getMeta('settings');
    return { ...DEFAULT_SETTINGS, ...(saved || {}) };
  }

  async saveSettings(settings) {
    const merged = { ...DEFAULT_SETTINGS, ...settings };
    await this.setMeta('settings', merged);
    return merged;
  }

  async exportFullBackup() {
    const [decks, cards, logs, settings] = await Promise.all([
      this.getAllDecks(),
      this.getAllCards(),
      this.getAllLogs(),
      this.getSettings(),
    ]);
    const now = Date.now();
    await this.saveSettings({ ...settings, lastBackupAt: now });
    return {
      app: 'LEXICON//TERM',
      schemaVersion: 1,
      exportedAt: new Date(now).toISOString(),
      settings: { ...settings, lastBackupAt: now },
      decks,
      cards,
      logs,
    };
  }

  async importFullBackup(payload, mode = 'replace') {
    if (!payload || typeof payload !== 'object') {
      throw new Error('備份檔格式無效');
    }
    if (!Array.isArray(payload.decks) || !Array.isArray(payload.cards)) {
      throw new Error('備份檔缺少 decks 或 cards 欄位');
    }
    const logs = Array.isArray(payload.logs) ? payload.logs : [];
    const db = await this.init();

    await new Promise((resolve, reject) => {
      const tx = db.transaction(['decks', 'cards', 'logs', 'meta'], 'readwrite');
      const deckStore = tx.objectStore('decks');
      const cardStore = tx.objectStore('cards');
      const logStore = tx.objectStore('logs');

      if (mode === 'replace') {
        deckStore.clear();
        cardStore.clear();
        logStore.clear();
      }

      for (const d of payload.decks) {
        if (d && d.id) deckStore.put(d);
      }
      for (const c of payload.cards) {
        if (c && c.id && c.word) cardStore.put(c);
      }
      for (const l of logs) {
        if (l && l.id) logStore.put(l);
      }
      if (payload.settings && mode === 'replace') {
        tx.objectStore('meta').put({
          key: 'settings',
          value: { ...DEFAULT_SETTINGS, ...payload.settings },
        });
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    return {
      decks: payload.decks.length,
      cards: payload.cards.length,
      logs: logs.length,
    };
  }
}

export const db = new LexiconDB();
