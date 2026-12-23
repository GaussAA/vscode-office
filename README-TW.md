# 資料檔案檢視器（Parquet、JSONL）

[English](README.md) | [简体中文](README-CN.md) | 繁體中文

## 介紹

這個擴充功能在 VS Code 裡預覽**兩種東西**：

| 格式                                | 你能得到什麼                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------- |
| Parquet：`.parquet`                 | ZSTD/GZIP/BROTLI/LZ4 欄、延遲分頁、在主機端執行的限定範圍搜尋、釘選／只顯示已選取的欄、唯讀 |
| JSONL / NDJSON：`.jsonl`、`.ndjson` | 左側是條目目錄，右側把選取的條目顯示成樹狀或原始文字                                        |

就這些。這個 fork 從上游繼承的其他一切——Word、PowerPoint、PDF、ePub、字型、圖片、PSD、ICNS、XMind、HTML、Java `.class`、壓縮檔——都在 **6.0.0** 移除：其中一些 VS Code 本身已經涵蓋，其餘則有更好的專用檢視器（[ADR-0015](docs/adr/0015-narrow-to-three-viewers.md)）。可編輯的試算表檢視器（`.xls`、`.xlsx`、`.xlsm`、`.csv`、`.tsv`、`.ods`）在 **7.0.0** 移除（[ADR-0029](docs/adr/0029-narrow-to-two-viewers.md)）：`.csv`/`.tsv` 改用 VS Code 自己的文字編輯器開啟，活頁簿格式則留給 Office/WPS，而不是在這裡再多做一套解析器。

除了這兩個檢視器，還有一個透過命令開啟的唯讀 JSON 檢查器，可處理大型 `.json` 陣列，而且不註冊 `.json`、不變更預設編輯器；見 [JSON 陣列](#json-arrays-inspect-without-the-text-editor)。

## 這個 fork

本儲存庫 fork 自 [cweijan/vscode-office](https://github.com/cweijan/vscode-office)（MIT，見 [NOTICE.md](NOTICE.md)）。它以 `GaussAA.office-viewer-plus` 建置，可與原版並存安裝。這個 fork 為了一個人的資料工作而維護，因此只保留這份工作會用到的格式。

### Parquet：上游打不開的檔案

上游打包的 `hyparquet` 沒有附上解壓縮器，因此 ZSTD 壓縮的檔案會失敗並顯示 `parquet unsupported compression codec: ZSTD`。這個 fork 傳入來自 `hyparquet-compressors` 的 `compressors`，所以 SNAPPY、GZIP、BROTLI、ZSTD 和 LZ4 都能解碼。

![ZSTD 壓縮的 Parquet](docs/screenshots/parquet-zstd.png)

讀取採延遲載入，大檔案仍能順暢使用：

- **一次一頁。** 只解碼畫面上可見的 50 列，所以 377 MB 的檔案不再需要把整張表展開到記憶體中。
- **主機支援時使用範圍請求。** 會先用 2 個位元組的探測，在範圍讀取（footer 加上你正在查看的頁面）與單次完整抓取之間做選擇；主控台會輸出 `[parquet] source: ranged|full`。
- **數百萬列也能導覽。** 可跳到任意列號；頁尾會顯示可見範圍（`239,951–240,000 of 250,000`）。
- **依型別呈現的儲存格。** 數字靠右對齊並使用等寬數字；字串、布林值和時間戳記依主題著色；一般的 `BYTE_ARRAY` 值以十六進位顯示；空值顯示為 `NULL`；點擊儲存格會開啟它的完整值。
- **結構化儲存格看得出結構。** JSON 陣列／物件——包括 Polars 存成 JSON _字串_ 的清單欄位——會依語法 token 著色，而不是一整段平淡的字串。
- **URL 就是連結。** 當儲存格的完整值是一個 `http(s)` URL，會透過擴充功能主機在瀏覽器中開啟；其他協定以及帶有憑證的 URL 一律不會開啟。
- **點擊結構描述欄位，跳到對應的資料欄。** 表格會水平捲動到該欄，並在後方留下一層淡雅的底色，不會改變列或篩選條件。當該欄即將捲出可視範圍時，會釘選在那一側的邊緣，附帶釘選標記和陰影；捲回來後就回到原本的版面流動。點擊儲存格只會加上底色，不會釘選。
- **選取欄位，再只顯示這些欄。** Ctrl/Cmd 點擊會加入欄位，Shift 點擊會選取一段範圍，或把焦點移到多選的結構描述清單中的欄位，再使用 Space／Shift+Space。側欄的「only selected」開關會縮減表格顯示的欄，而不更動欄寬。點擊被隱藏的欄位會讓它重新出現，鍵盤游標也永遠不會停在隱藏的欄上。勾選的集合會依檔案保存。
- **側欄中的欄位畫像。** 每個欄位都會回報空值列所佔的比例，資料來自檔案的 row-group 統計資料——也就是 footer 中繼資料，絕不解碼任何欄。沒有寫入統計資料的檔案會直接說明，而不是顯示 `0%`；只有部分答案時會標示為 partial；巢狀欄位則不做畫像，因為葉節點統計無法描述一整列。結構描述側欄上有一個看得見的 **Column profile (i)** 按鈕，可為目前作用中或取得焦點的欄位開啟畫像（也可以在該欄位按 `i`，或點擊它的徽章），查看最常見的值與次數：掃描只解碼那一欄、在 200,000 列後停止，面板會說明實際涵蓋了多少。
- **在版面中展開的值面板。** 點擊儲存格或底部列，即可在嵌於版面、可調整大小的面板中閱讀完整值。收合後的列仍保留一個看得見的 **Show full value** 動作。一般值提供 Formatted／Raw 文字；媒體值會在文字旁提供媒體窗格，窄視窗則切換成 Media／Text 分頁。複製仍會取得完整值，而且只在你要求時才產生。
- **Parquet 值中的內嵌媒體。** 依 magic bytes 辨識出的原始二進位葉節點——MP4/WebM、WAV/MP3/OGG/FLAC/M4A、PNG/JPEG/GIF/WebP/BMP——只有在選取值時才會變成媒體卡片。播放與圖片解碼都是延遲進行，絕不會自動播放；**Save as…** 會以 1 MB 為單位分塊寫入原始位元組（每個值最多 256 MB）。不支援的容器仍會以只能儲存的卡片呈現。
- **Markdown 值讀起來像文件。** 在 Parquet 詳情面板與 JSONL／JSON 值面板中，具有 Markdown 結構的字串值會以 GFM 呈現，HTML 經過清理，連結只允許 `http(s)`，且不載入遠端圖片；Raw 與 Copy 會保留原始碼。呈現會在 100,000 個字元處停止，過大的值在預覽中也都有上限。
- **列解碼在 Web Worker 中執行。** 範圍快取和位元組計數留在主執行緒；worker 在 UI 執行緒之外解碼列區塊。如果 worker 無法啟動，檢視器會退回主執行緒解碼。超過 4,000,000 個字元的字串會以每塊 1,000,000 個字元串流傳回，並只提供有上限的預覽；Copy 會視需要拼接完整的 rope。
- **Find in data（在資料中尋找）。** 一次查詢就能搜尋整個檔案，並可在旁邊選擇全部欄位、目前欄位或可見欄位。切換 **Only matching rows** 後，只會保留符合已完成查詢的列；分頁器接著會走訪包含命中的原始檔案頁面。若要設定欄位值規則，可開啟按需使用的 **Filter rules** 建構器（頂部工具列或欄位標題的漏斗）：`contains`、`equals`、`not contains`、`empty`、`not empty`，多個欄位以 AND 組合。規則和簡單查詢都在主機端執行；沒有頁內篩選，也沒有頁面／檔案範圍的切換。查詢、開關和規則都是暫時性的：重新開啟檔案、開啟另一個文件或執行 Clear cache 都會回到完整檔案。舊版保存的 `rowFilters` 值會被忽略，不會遷移。如果列跳轉或搜尋會落在被規則隱藏的列上，檢視器會清除那些規則、關閉 Only matching rows，並以看得見的訊息說明；它絕不會默默清除。
- **JSON 值有語法著色。** 在 JSONL／JSON 值面板中，容器和看起來像 JSON 的字串會以與 Parquet 相同的 tokenizer，在 Formatted 檢視中開啟，最多 20,000 個字元；Raw 則保留完整的分塊文字。較大的值會先以 Raw 開啟。

![Parquet 型別著色](docs/screenshots/parquet-types.png)

**Find in data** 在擴充功能主機中執行，所以大檔案仍能保持介面流暢。可以在搜尋框旁選擇 **all columns**、**current column** 或 **visible columns**；一個 139 MB、269k 列、文字欄佔 122 MB 的檔案，搜尋單一欄約需 0.4 秒，而不是搜尋全部欄的 12–17 秒。命中會有三層標示——醒目標示的文字、標記的列，以及比對到的欄——而被「only selected」隱藏的欄位若有命中，也會回報並提供一鍵顯示。

檢視器會跟隨 VS Code 主題——包括 antd 元件，它們以前在深色檢視下仍會維持淺色。沒有另外的明暗切換開關。

![淺色主題下的 Parquet](docs/screenshots/parquet-light.png)

![欄位畫像](docs/screenshots/parquet-profile.png)

### 比較兩個 Parquet 檔案

兩個檔案，一張表。指令會讓你選左、右各一個檔案，並在兩側顯示每個欄位的型別、空值統計和區間，再依結果分組：新增、移除、型別變更、變更、無法比較、相同。狀態顯示在分組標題上，而不是每列重複一個徽章欄。長名稱、型別和區間會換行，每個儲存格都帶有完整文字，每一列也能複製成完整的 TSV。它只讀取兩個檔案的 footer——不解碼任何欄，也不比較任何列——所以一對 377 MB 的檔案依然能瞬間開啟。空值數量／比例和區間都精確比對；任一側缺少統計資料就是「無法比較」，而不是「相同」。

列數不同會在標題區列為一項發現，而不是錯誤；某一側沒有寫入統計資料時，會顯示「無法比較」，不會假裝什麼都沒變。

![比較兩個 Parquet 檔案](docs/screenshots/parquet-compare.png)

### JSONL / NDJSON：目錄，不是表格

一行一個 JSON 值不適合當成表格，因此這個 fork 提供雙窗格檢視器：左窗格列出條目，右窗格把選取的條目呈現為樹狀（或原始文字）。

![JSONL 雙窗格檢視器](docs/screenshots/jsonl-two-pane.png)

- **位元組資料留在擴充功能主機。** webview 只會收到可見條目的摘要，以及選取條目的一個完整值——永遠不會拿到整個檔案。
- **搜尋整個檔案**，分批串流回傳，並附上命中處前後的片段及醒目提示的搜尋字詞。長值中的命中也會顯示在樹狀摘要中：摘要會以第一個命中為中心，而不是永遠從第 0 個字元開始。
- **目錄讀的是身分資訊**，不只是原始開頭：條目有頂層的身分鍵時就會採用；如果該鍵的值是物件，會再往內看一層（`id: { query }`）。
- **摘要只有一個數字：120 個字元。** 每個值摘要都是單行、上限 120 個字元，並標示 `… (N chars)`——樹狀列、詳情標頭、Raw 分頁、目錄標籤和搜尋片段全都讀同一個常數。沒有換行模式；各種大小的條目都使用固定列高的虛擬清單，所以再誇張的一行也無法讓介面凍結。
- **值面板是唯一的全文通道。** 選取值後，會在樹狀下方開啟停靠面板，顯示全文、路徑、型別和字元數。面板按行呈現，最多顯示值的 4,000,000 個字元，可展開到整個窗格的高度，而 `Copy value` 永遠複製完整值。無法解析（`invalid`）或超過 8 MB 解析上限（`too-large`）的行，會在同樣的面板中顯示原始文字，而不是把主內容區淹沒。
- **內嵌媒體可預覽也能儲存。** 選取的圖片、音訊和影片 data URL 葉節點，與 Parquet 媒體共用同一份 MIME／副檔名中繼資料，並提供 Preview／Raw 分頁。圖片直接使用 data URL；音訊／影片只在 Preview 時解碼成本機 Blob，絕不自動播放。**Save as…** 會視需要解碼，並透過與 Parquet 媒體相同的分塊儲存對話框流程寫入原始位元組（每塊 1 MB，上限 256 MB）。
- **遇到上限會明確說明。** 超過 8 MB 的行會以原始文字顯示，不呈現為樹狀；原始文字上限為 1,000,000 個字元，並附上提示；樹狀結構達到 20,000 個節點的上限時也會回報，而不是無聲結束。
- 鍵盤：`←`/`→` 收合／展開，`Space` 切換，`Enter` 開啟或關閉值面板，`Ctrl+C` 複製值，`Ctrl+Shift+C` 複製路徑，`Esc` 關閉面板。

![JSONL 值面板](docs/screenshots/jsonl-value-panel.png)

<a id="json-arrays-inspect-without-the-text-editor"></a>

### JSON 陣列：不開啟文字編輯器也能檢視

這是唯讀檢查器，適用於頂層值是陣列或物件的 `.json` 檔案。它是命令，不是檢視器：不註冊 `.json`、不接管預設編輯器，也絕不會出現在 `contributes.customEditors`。可從命令面板（**Data File Viewer: Preview JSON**）、檔案總管右鍵選單或 JSON 編輯器標題列開啟。

![JSON 預覽](docs/screenshots/json-records.png)

- **大型陣列只建立索引，不整份解析。** 最多 100 MB 的頂層陣列會被掃描以找出記錄邊界；webview 只為可見的列要求 `[index]` 標籤，並一次要求一筆記錄。物件根（最多 20 MB）則整份解析。
- **先找記錄，再找鍵。** 全檔案搜尋會回傳符合的記錄、片段和數量；選取結果後會載入該記錄，展開並醒目顯示第一個符合的鍵。物件根的搜尋結果則是路徑。
- **只接受嚴格 JSON。** 註解和結尾逗號會明確回報解析錯誤，附上行號與欄號，並提供 **Open in Text Editor** 出口。編輯器裡未儲存的緩衝區優先，並會在工具列標明。
- **依約定唯讀。** 沒有編輯路徑、沒有結構描述驗證、不支援 JSONC；每個動作最後都回到文字編輯器。
- **與 JSONL 相同的摘要和值面板。** 120 字元摘要、停靠值面板作為唯一的全文通道（4,000,000 字元）、命中居中的摘要。
- 鍵盤：記錄清單中使用 `↑`/`↓`/`Home`/`End`；記錄樹使用 `←`/`→`/`Space` 展開與收合；`Enter` 切換值面板；`Ctrl+C` / `Ctrl+Shift+C` 複製值／路徑；`Esc` 清除搜尋或關閉值面板。

![JSON 搜尋結果](docs/screenshots/json-search.png)

上限：陣列 100 MB、物件根 20 MB、單筆記錄 8 MB（超過時記錄以原始文字顯示）、每筆記錄的原始文字上限 1,000,000 字元、值面板上限 4,000,000 字元，每次搜尋最多 10,000 個符合項。記錄清單是虛擬化的；樹狀檢視沿用 JSONL 的上限（20,000 個節點、每層 200 個子節點、12 層）。

### 驗證

```bash
pnpm test        # unit tests for the parsing logic (node:test, no extra framework)
pnpm verify:ui   # headless DOM scenarios; screenshots land in .ui-verify/shots
pnpm verify:perf # byte/time budgets on large files
```

CI 會在每次 push 時執行以上三項，連同 `pnpm build`、`pnpm run package`，以及在 stable 與最低支援版本 VS Code 上執行的真實宿主 smoke 測試套件。Release workflow 會在加上標籤的提交上重新執行兩個宿主版本（stable 與最低支援版本）的 smoke 測試。在 `verify:ui` 後加上 `--docs` 即可更新上方的截圖。

### 非目標

- Parquet 維持唯讀：沒有寫入器。
- JSONL 搜尋比對原始文字，不是 JSON 路徑。
- 宿主對話框只有英文，且不隨附任何 VS Code `l10n` 語言包。webview UI 有十種語系的語言目錄（`en`、`zh-cn`、`zh-tw`、`ja`、`ko`、`de`、`fr`、`es`、`pt-br`、`ru`）。
- 不做試算表或 Office 預覽：`.xls`、`.xlsx`、`.xlsm`、`.ods`、`.csv` 和 `.tsv` 都不是由這個擴充功能開啟（CSV/TSV 會退回 VS Code 的文字編輯器）。
- 不會取代或打包其他擴充功能的 YAML／XML 服務與圖示主題。

### 已知限制

- 在非常大的檔案上，Parquet 全檔案搜尋會受限於 I/O，因為它會讀取走訪到的每一個 row group。
- 超過 8 MB 的 JSONL 行會以原始文字顯示，而不是解析成樹狀；原始文字上限為 1,000,000 個字元（並附上提示），不會顯示完整的一行。
- 內嵌的 Parquet 媒體只有在 VS Code webview 能解碼其容器／編解碼器時才能播放；不支援的格式仍可儲存。Parquet 值中巢狀的 data URL 會和原始位元組媒體一起出現在媒體卡片中。單一媒體值（Parquet 或內嵌圖片）的儲存上限為 256 MB；超過 128 MB 的 Parquet 候選媒體會維持為只能儲存的卡片，而不會建立媒體 Blob。
- 大字串分塊涵蓋超過 4,000,000 個字元、巢狀深度不超過 4 的字串；主執行緒回退路徑仍然會複製完整字串，而 Copy 仍然會在單一同步動作中拼接全部分塊。
- `Only matching rows` 和進階的 `Filter rules` 最多回傳 50,000 個符合的列索引，並以包含命中的原始頁面來分頁；因此命中稀疏時，每個篩選後的頁面可能只顯示少數幾列。
- JSONL 樹狀結構有上限：20,000 個節點、每層 200 個子節點、12 層。樹狀結構會說明何時停止；要讀取值的其餘部分，請使用值面板。
- 目錄視窗以位元組（4 MB）為上限，因此由超大行組成的檔案在選取處附近只會顯示較少的條目，而不是先解析一整塊。請用條目編號欄位移動；視窗只會向下追加，若視窗太短、填不滿窗格，會有一列明確的「Load more entries」。
- JSON 預覽的頂層陣列上限為 100 MB、物件根為 20 MB；單筆記錄超過 8 MB 會以原始文字顯示，值面板停在 4,000,000 個字元，搜尋停在 10,000 個符合項，且會拒絕 JSONC 與結尾逗號。它是從命令開啟的面板，所以重新載入視窗不會恢復上次預覽的文件；請再執行一次命令。
- 試算表完全不提供預覽：`.xlsx/.xlsm/.xls/.ods` 在 VS Code 裡沒有替代開啟方式，`.csv/.tsv` 則以文字開啟。

上游的遙測功能已完全移除。

## 開發

```bash
pnpm install
pnpm build        # production build into out/
pnpm run package  # create the .vsix (build first)
pnpm check        # format + lint + baseline + typecheck + unit tests
pnpm check:full   # check + build + smoke + verify:ui + verify:perf
```

在 VS Code 中按 `F5`，選擇 **Extension** 即可執行本機建置。

Release workflow 另外會執行 `pnpm test:smoke:min`；發佈僅透過 `.github/workflows/release.yml` 以 OIDC 進行，套件資訊清單中沒有 `publish` 指令碼。

## 致謝

- Parquet：[hyparquet](https://github.com/hyparam/hyparquet) 與 [hyparquet-compressors](https://github.com/hyparam/hyparquet-compressors)

原始專案由 [Database Client](https://database-client.com/)（Weijan Chen）資助，因此上游在每個檢視器裡都附有一條浮動的「Supported by Database Client」列。這個 fork 在 6.6.0 移除了那條列——它會蓋在 Parquet 分頁器上方——改為在這裡和 [NOTICE.md](NOTICE.md) 中保留致謝。
