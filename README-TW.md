# Data File Viewer (Parquet, JSONL)

[English](README.md) | [简体中文](README-CN.md) | 繁體中文

## 介紹

這個擴充功能在 VS Code 裡只預覽**兩樣東西**：

| 格式                                | 你能得到什麼                                            |
| ----------------------------------- | ------------------------------------------------------- |
| Parquet：`.parquet`                 | ZSTD/GZIP/BROTLI/LZ4 欄位、懶載入分頁、全檔案搜尋，唯讀 |
| JSONL / NDJSON：`.jsonl`、`.ndjson` | 左側項目目錄，右側把選取項目呈現為樹狀或原文            |

就這些。這個 fork 從上游繼承的其他格式——Word、PowerPoint、PDF、ePub、字型、圖片、PSD、
ICNS、XMind、HTML、Java `.class`、壓縮檔——都在 **6.0.0** 移除
（[ADR-0015](docs/adr/0015-narrow-to-three-viewers.md)）。可編輯的試算表預覽
（`.xls`、`.xlsx`、`.xlsm`、`.csv`、`.tsv`、`.ods`）在 **7.0.0** 移除
（[ADR-0029](docs/adr/0029-narrow-to-two-viewers.md)）：`.csv`/`.tsv` 回到 VS Code 自己的文字編輯器，
活頁簿格式交給 Office/WPS，本擴充功能不再維護第二份解析器。

除此之外還有一個命令式開啟的唯讀 JSON 檢查器，用來讀大的 `.json` 頂層陣列；它不註冊
`.json`、不改變預設編輯器，見下面的 [JSON 陣列](#json-陣列不開啟文字編輯器也能讀)。

## 本倉庫：Data File Viewer (Parquet, JSONL)（fork）

本倉庫 fork 自 [cweijan/vscode-office](https://github.com/cweijan/vscode-office)（MIT，見
[NOTICE.md](NOTICE.md)），以 `GaussAA.office-viewer-plus` 發佈，可與原版並存安裝。這個 fork
只服務一個人的資料工作，因此只保留那部分工作真正會用到的格式。

### Parquet：上游打不開的壓縮檔案

上游打包 `hyparquet` 時沒有帶解壓器，ZSTD 壓縮的 parquet 會直接報
`parquet unsupported compression codec: ZSTD`。本 fork 接上 `hyparquet-compressors`，
SNAPPY / GZIP / BROTLI / ZSTD / LZ4 都能解碼。

![ZSTD 壓縮的 parquet](docs/screenshots/parquet-zstd.png)

讀取是懶載入的，大檔案也不會卡：

- **按頁讀取**：只解析目前可見的 50 列，377 MB 的檔案不再把整張表讀進記憶體。
- **支援時按 Range 取位元組**：先用 2 位元組探測，支援就只讀 footer 和你看的頁，否則退回
  一次性抓取；主控台會印出 `[parquet] source: ranged|full`。
- **百萬列也能導覽**：按列號跳轉，頁尾顯示目前區間（`239,951–240,000 of 250,000`）。
- **依型別呈現**：數字靠右對齊 + 等寬數字，字串/布林/時間戳依主題著色，一般 `BYTE_ARRAY`
  以十六進位顯示，null 顯示為 `NULL`，點擊儲存格可查看完整值。
- **結構化儲存格有結構感**：JSON 陣列/物件（包括 Polars 存成 JSON 字串的 list 欄位）
  會依語法著色，而不是糊成一段字串。
- **URL 可直接點擊**：整個值都是 `http(s)` URL 的儲存格會透過擴充功能宿主在瀏覽器開啟；
  其他協定、帶帳號密碼的 URL 不會被開啟。
- **點擊左側欄位跳到對應欄**：表格水平捲動到該欄並留下淡色高亮，不改變列、分頁或篩選。
- **側欄給每一欄一個畫像**：每個欄位顯示空值佔比，讀的是 row-group statistics（footer 中繼資料，
  不解碼任何一欄）。writer 沒寫統計時明說而不是顯示 `0%`，只有部分資料列群組帶統計時標為
  partial，巢狀欄位不做畫像——葉節點統計不是一列的值。點徽標（或欄位列聚焦時按 `i`）看這一欄的
  top-N 與次數：掃描只解這一欄，最多 20 萬列，面板會寫明掃了多少。
- **值面板在文件流內展開**：點擊儲存格或底欄可讀完整值；一般值給 Formatted/Raw 文字，含媒體
  的值給媒體與文字分欄，窄視窗切為 Media/Text 標籤。複製仍取得完整值，且只在真正複製時產生。
- **Parquet 值裡的內嵌媒體**：依位元組魔數辨識的影片、音訊與光柵圖片（MP4/WebM、WAV/MP3/OGG/
  FLAC/M4A、PNG/JPEG/GIF/WebP/BMP）在選取後顯示媒體卡片。播放與圖片解碼按需發生、不會自動
  播放；**另存為…** 以 1 MB 分塊寫回原始位元組（單值上限 256 MB）。不支援的容器仍可另存。
- **Markdown 值按文件呈現**：parquet 詳情面板與 JSONL/JSON 值面板共用同一套識別與呈現；有 Markdown
  結構的字串呈現 GFM，HTML 經消毒，連結只允許 `http(s)`，遠端圖片不載入；Raw 與複製保留原始碼。
  呈現最多 100,000 字元，超大值在預覽中始終有界。
- **列解碼在 Web Worker 裡執行**：Range 快取與位元組計數留在主執行緒，worker 在 UI 執行緒之外
  解碼列區塊；worker 無法啟動或失敗時自動回退到主執行緒解碼。超過 4,000,000 字元的字串按
  1,000,000 字元分塊回傳並只帶有限預覽；Copy 時才按需拼接完整文字。
- **頁內與全檔案篩選**：點欄位標題漏斗或使用篩選列，對目前已載入頁按欄位值篩選（包含 / 等於 /
  不包含 / 為空 / 不為空），多欄 AND；頁尾仍描述檔案列，篩選列說明本頁還剩多少列。把範圍切到
  **全檔案**後由宿主掃描全部列，並按包含命中的原始頁分頁。條件按檔案記住，搜尋與列號跳轉清除篩選。
- **JSON 值帶語法著色**：JSONL/JSON 值面板裡的物件、陣列和 JSON 字串與 parquet 共用同一套
  tokenizer，預設 Formatted 最多著色 20,000 字元，Raw 保留分塊全文；較大的 JSON 預設先顯示 Raw。

![Parquet 型別著色](docs/screenshots/parquet-types.png)

工具列的 **Find in file** 每個欄位只掃描一遍整個檔案，帶進度、標記命中的列、在儲存格內
醒目顯示符合的文字，並自動跳到第一筆命中；100 萬列約 1.3 秒。

檢視器跟隨 VS Code 主題——包括以前在深色檢視下仍是淺色的 antd 控件。沒有獨立的明暗切換開關。

![淺色主題下的 parquet](docs/screenshots/parquet-light.png)

![欄位畫像](docs/screenshots/parquet-profile.png)

### 對比兩個 parquet 檔案

兩個檔案，一張表。指令裡先後選左右兩個檔案，面板依欄給出**兩側**的空值率與區間，並依結果分組：
新增、消失、型別變化、變化、無法比較、相同。它只讀兩邊的 footer——不解碼任何一欄、不比較任何
一列，所以 377 MB × 2 也是點開就有。

列數差是頂部的一條結論，不是錯誤；某一側沒寫統計時顯示「無法比較」，而不是假裝沒有變化。

![對比兩個 parquet 檔案](docs/screenshots/parquet-compare.png)

### JSONL / NDJSON：目錄 + 樹狀，而不是表格

一行一個 JSON 值不適合表格，因此提供雙欄檢視：左側列出項目，右側把選取項目呈現為樹狀（或原文）。

![JSONL 雙欄檢視](docs/screenshots/jsonl-two-pane.png)

- **檔案位元組不進 webview**：webview 只拿到可見項目的摘要和選取項目的完整值。
- **全檔案搜尋**：分批串流回傳，命中處帶上下文片段並醒目顯示；長值裡的命中在樹裡也看得見——
  摘要以第一個命中為中心，而不是永遠從第 0 個字元開始截。
- **目錄讀身分，不只看原始開頭**：項目有頂層身分鍵時顯示它；身分鍵是物件時再往裡讀一層
  （如 `id: { query }`）。
- **摘要只有一個數：120 字元。** 樹列、詳情頭、Raw 標籤、目錄標籤與搜尋片段都讀同一個常數，
  超出補 `… (N chars)`。沒有換行模式；所有項目都走固定列高的虛擬清單，再長的一列也卡不死介面。
- **值面板是唯一的全文通道。** 選取一個值後，樹下方展開停靠面板，給全文、路徑、類型與字元數；
  正文按列渲染、最多顯示 4,000,000 字元、可展開鋪滿右欄，`Copy value` 永遠是整值。解析不了的
  （`invalid`）或超過 8 MB 解析上限的（`too-large`）列，原文也在同一個面板裡讀，而不是鋪滿正文。
- **內嵌媒體可預覽、可另存。** 選取的圖片、音訊和視訊 data URL 葉子與 parquet 媒體共用 MIME/
  副檔名中繼資料，並提供 Preview/Raw 標籤；圖片直接用 data URL，音訊/視訊只在預覽時解碼為本機
  Blob、不自動播放；**另存為…** 按需解碼，並走相同的分塊儲存鏈路（1 MB/塊、上限 256 MB）。
- **上限會說出來。** 單列超過 8 MB 時以原始文字顯示而不解析成樹；原文最多 1,000,000 字元並明確
  標為截斷；樹的 20,000 節點上限也有提示列，而不是無聲結束。
- 鍵盤：`←`/`→` 折疊展開，`Space` 切換，`Enter` 開啟或收合值面板，`Ctrl+C` 複製值，
  `Ctrl+Shift+C` 複製路徑，`Esc` 收合面板。

![JSONL 值面板](docs/screenshots/jsonl-value-panel.png)

### JSON 陣列：不開啟文字編輯器也能讀

唯讀檢查器，面向頂層是陣列或物件的 `.json` 檔案。它是命令，不是 viewer：不註冊
`.json`、不接管預設編輯器、不寫 `contributes.customEditors`。入口是命令面板
（**Data File Viewer: Preview JSON**）、檔案總管右鍵和 JSON 編輯器標題。

![JSON 預覽](docs/screenshots/json-records.png)

- **大陣列只建索引，不整份 parse。** 頂層陣列最多 100 MB，按記錄邊界串流掃描；webview 只為可見列要
  `[index]` 標籤，並一次只要一筆記錄。物件根（最多 20 MB）整份解析。
- **先找記錄，再找鍵。** 全檔案搜尋回傳命中的記錄、片段與命中數；選取後載入該記錄，展開並醒目顯示
  第一個命中的鍵；物件根的結果是路徑。
- **只接受嚴格 JSON。** 註解和尾逗號會給出帶行列的解析錯誤，並留一個 **Open in Text Editor** 出口；
  編輯器有未儲存修改時優先讀 buffer，並在工具列標明。
- **唯讀是承諾。** 沒有編輯、schema 驗證或 JSONC；所有動作最終都回到文字編輯器。
- **摘要與值面板和 JSONL 同源**：120 字元摘要、停靠值面板作為唯一全文通道（最多 4,000,000 字元）、
  命中居中的摘要。
- 鍵盤：記錄清單 `↑`/`↓`/`Home`/`End`；樹 `←`/`→`/`Space` 收合展開、`Enter` 切換值面板、
  `Ctrl+C` / `Ctrl+Shift+C` 複製值/路徑、`Esc` 清除搜尋或收合面板。

![JSON 搜尋結果](docs/screenshots/json-search.png)

上限：100 MB 陣列、20 MB 物件根、單筆記錄 8 MB（超過按原文顯示）、每筆原文最多 1,000,000 字元、
值面板最多 4,000,000 字元、每次搜尋最多 10,000 個命中。記錄清單是虛擬清單；樹沿用 JSONL 的
20,000 節點/每層 200 子項/12 層上限。

### 驗收方式

```bash
pnpm test        # 解析邏輯單元測試（node:test，不引入額外框架）
pnpm verify:ui   # 無頭瀏覽器 DOM 斷言 + 互動幀間隔；截圖輸出到 .ui-verify/shots
pnpm verify:perf # 大檔案首屏位元組/耗時與搜尋耗時閘門
```

CI 在每次 push 時都會跑這三項，以及 `pnpm build` 和 `pnpm run package`。`pnpm verify:ui --docs`
可刷新上面的截圖。

### 非目標

- parquet 唯讀，沒有寫入端。
- JSONL 搜尋比對原始文字，不理解 JSON 路徑。
- 不做試算表/Office 預覽：`.xls`、`.xlsx`、`.xlsm`、`.ods`、`.csv`、`.tsv` 都不再由這個擴充功能
  開啟（CSV/TSV 回落到 VS Code 文字編輯器）。

### 已知缺口

- 超大檔案的 parquet 全檔案搜尋受 I/O 限制（會讀取走訪到的每個 row group）。
- 內嵌 parquet 媒體只有在 VS Code webview 能解碼其容器/編碼時才可播放，不支援的格式仍可另存；
  parquet 容器裡巢狀的 data URL 也會與原始位元組一起進入媒體卡片。單一媒體值（parquet 或內嵌
  圖片）的另存上限為 256 MB；超過 128 MB 的 parquet 候選只保留另存，
  不再建立媒體 Blob。
- 大字串分塊覆蓋超過 4,000,000 字元、巢狀深度不超過 4 的字串；主執行緒回退路徑仍會整串複製，
  Copy 仍會在單次同步動作中拼接全部分塊。
- 全檔案篩選最多回傳 50,000 個命中列號，並按包含命中的原始頁分頁；稀疏命中時一個篩選頁可能
  只有少量列。
- JSONL 單列超過 8 MB 時只以原始文字顯示、不解析成樹；原文上限 1,000,000 字元（並明確提示），
  不會假裝那是全文。
- JSONL 的樹有上限：20,000 個節點、每層 200 個子項、12 層。截斷時樹會說出來；剩下的內容用值面板
  來讀。
- 目錄視窗按位元組（4 MB）而不是列數封頂：由超大列組成的檔案只在選取處附近列出少量項目，
  不會為了填滿一屏先解析整塊。用項目編號跳轉；視窗只會向下追加，填不滿一屏時末尾有一列
  顯式的「載入更多項目」。
- JSON 預覽的陣列上限 100 MB、物件根上限 20 MB；單筆記錄超過 8 MB 按原文顯示，值面板上限
  4,000,000 字元，搜尋最多 10,000 個命中，JSONC/尾逗號會被拒絕。它是命令式面板，視窗重新載入後
  不恢復上一次預覽的文件，需要重新執行命令。
- 試算表完全不預覽：`.xlsx/.xlsm/.xls/.ods` 在 VS Code 裡沒有回落路徑，`.csv/.tsv` 以純文字開啟。

上游的遙測已完全移除。

#### 其他功能

- YAML：文件大綱與錨點導覽（別名引用可跳轉到定義）
- XML：文件格式化
- 圖示主題：8 個 [Material Icon Theme](https://github.com/PKief/vscode-material-icon-theme) 圖示，
  涵蓋試算表、parquet 與 JSONL 檔案（試算表預覽移除後，這些圖示仍用於在檔案總管裡認出檔案）

## 開發

```bash
pnpm install
pnpm build        # 生產建置到 out/
pnpm run package  # 打包 vsix（需先 build）
pnpm check        # 格式 + lint + 基線 + 型別 + 單元測試
pnpm check:full   # check + build + smoke + verify:ui + verify:perf
```

在 VS Code 裡按 `F5`，選擇 **Extension** 執行本地建置。

## 致謝

- Parquet：[hyparquet](https://github.com/hyparam/hyparquet) 與
  [hyparquet-compressors](https://github.com/hyparam/hyparquet-compressors)
- 圖示主題：[PKief/vscode-material-icon-theme](https://github.com/PKief/vscode-material-icon-theme)

## Sponsor

[![Database Client](https://doc.database-client.com/public/logo.png)](https://marketplace.visualstudio.com/items?itemName=cweijan.vscode-database-client2)

適用於 Visual Studio Code 的資料庫客戶端，支援 **MySQL/MariaDB、PostgreSQL、SQLite、Redis**
以及 **ElasticSearch**，也可作為 **SSH** 客戶端使用。
[立刻安裝](https://marketplace.visualstudio.com/items?itemName=cweijan.vscode-database-client2)。
