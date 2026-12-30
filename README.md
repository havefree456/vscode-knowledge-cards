# 知識卡庫（Knowledge Cards & AI 檢索問答）

專為學習（Study）與程式筆記設計的 VS Code 擴充功能。使用專屬 **`.kcards`**（純文字 JSON 格式）檔案管理知識卡庫，隨時記錄、編輯學習重點，並透過 **AI 大模型檢索知識卡回答問題**。

## 核心特色

1. **專屬 `.kcards` 純文字 JSON 知識卡庫格式**
   - 一個 `.kcards` 知識卡庫檔案可存放多張知識卡，底層為 2 空白縮排的標準 UTF-8 JSON 純文字，方便納入 Git 版本控管與跨工具檢視。
   - 內建 JSON Schema（`schemas/kcards.schema.json`），點擊右上角 **`{ } JSON`** 即可隨時在「視覺化知識卡編輯器」與「JSON 純文字編輯器」之間一鍵切換。
2. **完整的知識卡與知識卡庫管理（新增／編輯／移動／刪除）**
   - **每張知識卡紀錄完整資訊**：標題（`title`）、內文（`content`，支援 Markdown 與程式碼區塊並排預覽）、分類標籤（`tags`）、學習來源（`source`）、置頂重點（`pinned`）、建立時間（`createdAt`）與上次修改時間（`updatedAt`，編輯儲存時自動更新）。
   - **知識卡操作**：新增知識卡、隨時編輯卡片內容、刪除知識卡、將知識卡**移動至其他 `.kcards` 知識卡庫**（或直接新建目標卡庫並移入）。
   - **知識卡庫操作**：新增 `.kcards` 知識卡庫、編輯卡庫名稱與說明、**移動 `.kcards` 知識卡庫檔案位置**、刪除知識卡庫。
   - **學習快速摘錄（`Ctrl+Alt+K` / 右鍵選單）**：在閱讀程式碼或文件時選取任意段落，按 `Ctrl+Alt+K`（Mac 為 `Cmd+Alt+K`）或右鍵點選「將選取內容加入知識卡（學習摘錄）」，自動帶入檔案行號來源與程式碼區塊存入知識卡庫。
3. **AI 大模型知識卡檢索與問答（RAG）**
   - 採用 **「中英程式碼混合 BM25 預篩選 + AI 大模型語意檢索 + 卡片依據生成回答」** 兩階段架構。
   - 可選擇檢索 **單一知識卡庫** 或 **工作區全部 `.kcards` 知識卡庫**。
   - 回答上方會列出本次檢索依據的知識卡清單，點擊卡片標籤即可直接跳轉開啟並編輯該張知識卡。
   - 支援多種 AI 模型來源（API Key 加密儲存於 VS Code `SecretStorage`）：
     - **VS Code 內建語言模型 (`vscode.lm`)**：例如 GitHub Copilot，免填 API Key。
     - **OpenAI 相容服務**：支援 OpenAI、DeepSeek、OpenRouter，以及本機免費的 **Ollama**（`http://127.0.0.1:11434/v1`）與 LM Studio。
     - **Google Gemini API**：支援 `gemini-2.5-flash`、`gemini-2.5-pro` 等模型。

## `.kcards` 檔案結構範例

```json
{
  "format": "vscode-knowledge-cards",
  "version": 1,
  "library": {
    "id": "lib_9f8c2a10",
    "name": "JavaScript 學習筆記",
    "description": "非同步機制與語法重點整理",
    "createdAt": "2026-12-30T02:50:00.000Z",
    "updatedAt": "2026-12-30T03:00:00.000Z"
  },
  "cards": [
    {
      "id": "card_4b1d7e22",
      "title": "Promise 與 Microtask 執行時機",
      "content": "每一個 Macrotask 結束後，事件迴圈會先清空整個 **Microtask Queue**。",
      "tags": ["JavaScript", "EventLoop"],
      "source": "study/async.js:1-18",
      "pinned": true,
      "createdAt": "2026-12-30T02:50:00.000Z",
      "updatedAt": "2026-12-30T03:00:00.000Z"
    }
  ]
}
```

## 常用快捷鍵與指令

| 功能 | 快捷鍵／入口 |
| :--- | :--- |
| 從選取文字／程式碼建立知識卡 | `Ctrl+Alt+K`（Mac: `Cmd+Alt+K`）或編輯器右鍵選單 |
| 開啟 AI 知識卡檢索與問答中心 | `Ctrl+Alt+Q`（Mac: `Cmd+Alt+Q`）或活動列側邊欄按鈕 |
| 儲存目前編輯中的知識卡修改 | `Ctrl+S`（Mac: `Cmd+S`） |
| 瀏覽與管理工作區所有 `.kcards` | VS Code 左側活動列「知識卡庫」圖示 |

## 開發與測試

```bash
npm run check   # 執行 TypeScript (@ts-check) 嚴格型別檢查
npm test        # 執行 Node.js 單元測試
npm run package # 封裝為 .vsix 擴充功能安裝檔
```
