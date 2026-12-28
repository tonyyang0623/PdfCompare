# PdfCompare — PDF 視覺比對工具

純前端 SPA + WASM 的 PDF 視覺比對工具。所有渲染、幾何配準與差異比對皆在瀏覽器本機 Web Worker 中完成，檔案不會上傳至任何伺服器。適用於數位文字 PDF 與掃描圖片 PDF，以最終列印呈現效果為比對標的。

線上免安裝使用：[https://tonyyang0623.github.io/PdfCompare/](https://tonyyang0623.github.io/PdfCompare/)

## 主要功能

- **左右並排檢視**：支援同步捲動、適寬／百分比縮放、交換左右檔案與加密 PDF 密碼輸入。
- **幾何配準**：針對掃描歪斜、位移與縮放進行 ORB + RANSAC（Affine / Homography）與 ECC 平移配準，並將差異框反向映射回原始頁面座標。
- **灰階結構比對**：透過局部背景亮度正規化忽略紙張偏黃與陰影，即時調整敏感度、合併距離，並支援切換 `150` / `200` / `300` DPI。
- **混合比對模式（選用）**：結合 PDF 文字層與視覺影像比對，過濾純段落重排產生的位移雜訊。
- **全文 Top 10 標示與排序**：以 10 色高對比標示跨頁前 10 大差異，支援「綜合顯著度／高對比優先／頁碼順序」三種排序模式與切換顯示第 11 名以後差異。
- **局部放大檢視器**：提供並排對比、滑桿擦除、閃爍疊圖與差異疊層檢視，並支援鍵盤切換。
- **Windows 免安裝可攜版打包**：內建 `npm run package:portable`，可輸出含本機 PowerShell 靜態伺服器與 `.bat` 啟動器的可攜資料夾。

## 技術棧

- React 19 + TypeScript + Vite
- [MuPDF WASM](https://www.npmjs.com/package/mupdf)（`mupdf`）
- [OpenCV.js WASM](https://www.npmjs.com/package/@techstark/opencv-js)（`@techstark/opencv-js`）
- Vitest

## 快速開始

### 需求

- Node.js 18+

### 安裝與執行

```bash
npm install
npm run dev
```

> `npm install`（`postinstall`）會自動執行 `scripts/copy-vendor.mjs`，將 `@techstark/opencv-js/dist` 複製到 `public/vendor/`（已列入 `.gitignore`）。

### 建置與打包

```bash
# 正式建置與本機預覽
npm run build
npm run preview

# 打包 Windows 免安裝可攜版（輸出至 release/PdfCompare-Portable/）
npm run package:portable
```

## 測試

### 單元測試（不需外部測試 PDF）

```bash
npx vitest run tests/diffRanking.test.ts tests/scrollSync.test.ts
```

### 完整整合測試（含 5 組測試 PDF）

先安裝 Python 套件並產生測試檔案（`scripts/generate_test_pdfs.py` 在 Windows 預設使用微軟正黑體 `msjh.ttc` / `msjhbd.ttc`）：

```bash
pip install pymupdf numpy pillow
python scripts/generate_test_pdfs.py
npm test
```

## 專案結構

```text
src/
  components/   # UI 元件（並排檢視、工具列、側邊清單、局部放大檢視、密碼彈窗等）
  core/         # 核心演算法（OpenCV 配準與差異偵測、混合比對、排序、MuPDF 渲染）
  services/     # Worker 調度控制器
  styles/       # 樣式
  workers/      # MuPDF 與 OpenCV Web Workers
tests/          # 單元測試與 ground truth 整合測試
scripts/        # copy-vendor.mjs、build-portable.mjs、generate_test_pdfs.py
test-data/
  ground_truth.json  # 測試基準標註（產出的 *.pdf 已忽略）
```

## 授權

本專案採用 [MIT License](./LICENSE) 授權。
