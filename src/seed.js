/**
 * Built-in starter English deck so the app works immediately out of the box.
 */

import { createCardRecord } from './srs.js';

export const STARTER_DECK_ID = 'deck-core-tech-toeic-v1';

const STARTER_WORDS = [
  {
    word: 'resilient',
    phonetic: '/rɪˈzɪl.i.ənt/',
    pos: 'adj.',
    meaning: '有彈性的；能迅速恢復的',
    example: 'A resilient system continues operating smoothly even when a node fails.',
    exampleMeaning: '具韌性的系統即使在單一節點故障時也能穩定運作。',
  },
  {
    word: 'pragmatic',
    phonetic: '/præɡˈmæt.ɪk/',
    pos: 'adj.',
    meaning: '務實的；講求實效的',
    example: 'We took a pragmatic approach to ship the prototype before the deadline.',
    exampleMeaning: '我們採取務實的作法，在期限前交付原型。',
  },
  {
    word: 'mitigate',
    phonetic: '/ˈmɪt.ɪ.ɡeɪt/',
    pos: 'v.',
    meaning: '減輕；緩和（風險或傷害）',
    example: 'Automated backups help mitigate the risk of accidental data loss.',
    exampleMeaning: '自動備份有助於降低意外資料遺失的風險。',
  },
  {
    word: 'ambiguous',
    phonetic: '/æmˈbɪɡ.ju.əs/',
    pos: 'adj.',
    meaning: '模稜兩可的；含糊不清的',
    example: 'The requirement was too ambiguous for the engineers to estimate.',
    exampleMeaning: '這項需求太含糊，工程師難以估算工時。',
  },
  {
    word: 'ubiquitous',
    phonetic: '/juːˈbɪk.wɪ.təs/',
    pos: 'adj.',
    meaning: '無所不在的；隨處可見的',
    example: 'Smartphones have become ubiquitous in modern daily life.',
    exampleMeaning: '智慧型手機在現代日常生活中已無所不在。',
  },
  {
    word: 'bottleneck',
    phonetic: '/ˈbɑː.təl.nek/',
    pos: 'n.',
    meaning: '瓶頸；阻礙進度的關鍵點',
    example: 'Database indexing resolved the main performance bottleneck in our API.',
    exampleMeaning: '資料庫索引解決了我們 API 的主要效能瓶頸。',
  },
  {
    word: 'scrutinize',
    phonetic: '/ˈskruː.tə.naɪz/',
    pos: 'v.',
    meaning: '仔細檢查；嚴密審視',
    example: 'Security auditors scrutinize every external dependency before release.',
    exampleMeaning: '資安稽核員會在發布前嚴密檢查每一個外部相依套件。',
  },
  {
    word: 'concise',
    phonetic: '/kənˈsaɪs/',
    pos: 'adj.',
    meaning: '簡潔的；精煉的',
    example: 'Keep your commit messages concise and focused on why the change was made.',
    exampleMeaning: '提交訊息應保持簡潔，並聚焦於為什麼要做此修改。',
  },
  {
    word: 'leverage',
    phonetic: '/ˈlev.ər.ɪdʒ/',
    pos: 'v.',
    meaning: '善加利用；藉助……之力',
    example: 'The app leverages browser storage so no remote server is required.',
    exampleMeaning: '這個應用程式善用瀏覽器儲存空間，因此不需要遠端伺服器。',
  },
  {
    word: 'coherent',
    phonetic: '/koʊˈhɪr.ənt/',
    pos: 'adj.',
    meaning: '連貫的；條理分明的',
    example: 'She presented a coherent strategy for scaling the product.',
    exampleMeaning: '她提出了一套條理分明的產品擴展策略。',
  },
  {
    word: 'redundant',
    phonetic: '/rɪˈdʌn.dənt/',
    pos: 'adj.',
    meaning: '多餘的；冗餘備援的',
    example: 'Removing redundant code made the module much easier to maintain.',
    exampleMeaning: '移除多餘的程式碼讓這個模組更容易維護。',
  },
  {
    word: 'expedite',
    phonetic: '/ˈek.spə.daɪt/',
    pos: 'v.',
    meaning: '加速；促進（流程）',
    example: 'Keyboard shortcuts expedite daily review sessions dramatically.',
    exampleMeaning: '鍵盤快捷鍵能大幅加速每日複習的流程。',
  },
  {
    word: 'discrepancy',
    phonetic: '/dɪˈskrep.ən.si/',
    pos: 'n.',
    meaning: '差異；不一致之處',
    example: 'We noticed a discrepancy between the invoice and the shipping log.',
    exampleMeaning: '我們發現發票與出貨紀錄之間存在差異。',
  },
  {
    word: 'obsolete',
    phonetic: '/ˌɑːb.səˈliːt/',
    pos: 'adj.',
    meaning: '過時的；已淘汰的',
    example: 'Floppy disks quickly became obsolete after USB drives arrived.',
    exampleMeaning: '隨身碟問世後，軟碟片很快就被淘汰了。',
  },
  {
    word: 'allocate',
    phonetic: '/ˈæl.ə.keɪt/',
    pos: 'v.',
    meaning: '分配；撥出（資源/時間）',
    example: 'Try to allocate fifteen minutes each morning for vocabulary review.',
    exampleMeaning: '試著每天早上撥出十五分鐘來複習單字。',
  },
  {
    word: 'tentative',
    phonetic: '/ˈten.tə.tɪv/',
    pos: 'adj.',
    meaning: '暫定的；試驗性的',
    example: 'We agreed on a tentative launch date for early next month.',
    exampleMeaning: '我們敲定了下個月初的暫定上線日期。',
  },
  {
    word: 'feasible',
    phonetic: '/ˈfiː.zə.bəl/',
    pos: 'adj.',
    meaning: '可行的；合理的',
    example: 'Running SQLite inside the browser turned out to be completely feasible.',
    exampleMeaning: '在瀏覽器裡執行 SQLite 結果證明是完全可行的。',
  },
  {
    word: 'fluctuate',
    phonetic: '/ˈflʌk.tʃu.eɪt/',
    pos: 'v.',
    meaning: '波動；起伏不定',
    example: 'Retention rates fluctuate depending on how consistently you review.',
    exampleMeaning: '記憶保留率會依你複習的規律程度而波動。',
  },
  {
    word: 'benchmark',
    phonetic: '/ˈbentʃ.mɑːrk/',
    pos: 'n.',
    meaning: '基準；效能指標',
    example: 'The team ran a memory benchmark before choosing the final library.',
    exampleMeaning: '團隊在選定最終函式庫前跑了一次記憶體基準測試。',
  },
  {
    word: 'prevalent',
    phonetic: '/ˈprev.ə.lənt/',
    pos: 'adj.',
    meaning: '普遍的；盛行的',
    example: 'Dark themes have become prevalent among developer tools.',
    exampleMeaning: '深色主題在開發者工具中已變得相當普遍。',
  },
  {
    word: 'substantiate',
    phonetic: '/səbˈstæn.ʃi.eɪt/',
    pos: 'v.',
    meaning: '證實；提出證據支持',
    example: 'Analytics charts substantiate whether the study habit is paying off.',
    exampleMeaning: '分析圖表能驗證這項學習習慣是否正產生回報。',
  },
  {
    word: 'ephemeral',
    phonetic: '/ɪˈfem.ər.əl/',
    pos: 'adj.',
    meaning: '短暫的；轉瞬即逝的',
    example: 'Crammed knowledge is often ephemeral without spaced repetition.',
    exampleMeaning: '缺乏間隔重複的話，臨時抱佛腳記下的知識往往轉瞬即逝。',
  },
  {
    word: 'incentive',
    phonetic: '/ɪnˈsen.tɪv/',
    pos: 'n.',
    meaning: '誘因；激勵機制',
    example: 'Tracking a daily streak gives learners a clear incentive to return.',
    exampleMeaning: '記錄每日連勝天數能給學習者明確的動力回來複習。',
  },
  {
    word: 'arbitrary',
    phonetic: '/ˈɑːr.bɪ.trer.i/',
    pos: 'adj.',
    meaning: '任意的；武斷的',
    example: 'Instead of an arbitrary order, the queue prioritizes cards due today.',
    exampleMeaning: '佇列並非任意排序，而是優先安排今日到期的卡片。',
  },
];

export function createStarterDataset(now = Date.now()) {
  const deck = {
    id: STARTER_DECK_ID,
    name: 'Core Tech & TOEIC 24',
    description: '內建精選高頻英文詞彙（含音標、詞性與例句，可直接體驗翻牌與克漏字）',
    sourceType: 'builtin',
    createdAt: now,
    updatedAt: now,
  };

  const cards = STARTER_WORDS.map((item, idx) =>
    createCardRecord({
      id: `starter-card-${idx + 1}`,
      deckId: STARTER_DECK_ID,
      ...item,
      now: now + idx,
    })
  );

  return { deck, cards };
}
