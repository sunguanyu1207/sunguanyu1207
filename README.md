# LEXICON//TERM

極客暗色終端風・鍵盤流英文背單字軟體（純前端離線優先、零建置 Zero-Build ES Modules）。

- **線上版（GitHub Pages）**：https://sunguanyu1207.github.io/sunguanyu1207/

## 核心功能
- **全鍵盤盲操**：`Space`/`Enter` 翻牌與進下一題、`1`–`4` 評分或四選一、`Z` 悔棋 Undo、`R` 發音、`M` 切換語音、`?` 快捷鍵說明
- **輕量 SRS + 熟練度驅動切換**：`Lv.0`–`Lv.5` 間隔排程，低熟練度走翻牌自評，高熟練度自動進階為例句克漏字（含詞形變化匹配）或詞義四選一
- **硬核匯入管線**：瀏覽器端透過 `JSZip` + `sql.js` (SQLite WASM) 直讀 Anki `.apkg`，另支援 CSV / TSV / JSON 欄位對應精靈
- **內建詞庫（144 字）**：`Core Tech & TOEIC 24`（24 字）＋ `多益 700+ 核心職場字彙`（120 字）
- **本機 IndexedDB 與備份**：免登入離線儲存，支援完整 `.json` 一鍵匯出與還原
- **終端分析儀表板**：14 日作答對錯圖、7 日到期預測、35 日學習熱力圖、詞庫掌握比例與難字排行榜

## 本機啟動
1. 雙擊 `start.bat`，或於終端機執行：
   ```bash
   python server.py 8765
   ```
2. 瀏覽器開啟 `http://127.0.0.1:8765/`。
3. 單元測試頁面：`http://127.0.0.1:8765/tests/unit.html`。
