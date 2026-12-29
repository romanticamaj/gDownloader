# gDownloader

以瀏覽器為起點，重視下載進度保存與可靠存檔的下載管理工具。

**目前版本 0.1.0，尚未發佈。** Chrome 擴充功能可以用「載入未封裝項目」安裝。自動化測試在 Playwright 的 Chromium 裡已能找出測試頁上的影片、下載、轉成 MP4 並存檔，另有一份[公開示範頁的實測紀錄](docs/testing/site-survey.md)。還沒有人在 Chrome 裡手動驗證過，也沒有商店上架或發佈標籤。哪些有測試、哪些等人確認，列在[發佈檢查表](docs/testing/release-checklist.md)。

[English](README.md) · [專案規劃](docs/plans/2026-11-17-project-foundation.md) · [架構](docs/architecture.md) · [開發路線](docs/roadmap.md) · [Agent 工作流程](docs/contributing/agent-workflow.md)

新增的[影片下載規格](docs/specs/video-download-experience.md)涵蓋影片右上角按鈕、自動命名、多任務佇列、來源過期與指定目錄；[驗收矩陣](docs/testing/video-download-acceptance.md)的每一項在發佈檢查表中對到測試，或列為待站長確認。用系統選擇器選資料夾存檔的功能已經做了，但自動化無法操作選擇器，尚未確認。

## 產品方向

第一階段先做好 Chrome 擴充套件：找出可下載資源、管理任務、保留已完成分段，並確認最後確實存檔。之後以協定與傳輸介面擴充其他下載能力。

0.1.0 支援一般 HTTP(S) 檔案，以及明確界定的未加密 HLS 與 DASH 點播子集。不承諾任意 Blob、所有網站、DRM 影片或直播皆可下載；不能下載的會列出原因。

這次已完整跑通 2,124 個分段的磁碟下載與 MP4 匯出，經驗整理在[匿名案例](docs/case-studies/001-browser-hls.md)。公開專案不包含該影片、網站識別碼或短效簽名網址。

## 資料夾

| 位置 | 責任 | 目前狀態 |
|---|---|---|
| `extension` | 未封裝的 Chrome 擴充功能，直接載入、沒有建置步驟 | 0.1.0；自動化測試中已能下載並存檔，尚未人工驗證、未發佈 |
| `extension/src/core` | 純邏輯：清單、下載計畫、身分比對、命名、工作狀態與排程 | 已有測試 |
| `extension/src/app` | 面向瀏覽器的模組，瀏覽器物件一律由外部注入 | 已有單元與瀏覽器測試 |
| `test` | 單元測試、瀏覽器測試、能力關卡與公開示範頁實測腳本 | 可執行 |
| `experiments/browser-hls` | 已跑通的研究原型與測試 | 可執行，尚非產品 |
| `docs` | 架構、研究、決策、貢獻與發佈規劃 | 已建立 |

## 現在可以驗證的項目

使用 Node.js 22 以上版本：

```sh
git clone https://github.com/romanticamaj/gDownloader.git
cd gDownloader
npm ci
npm test
npm run check:ext
npm run test:e2e
python3 scripts/check_repository.py
```

這些檢查涵蓋核心邏輯、封裝檢查，以及未封裝的擴充功能在 Chromium 中下載本機合成素材並存檔；這不代表已發佈，權限詢問與自選資料夾存檔尚待人工確認。進度見[進度表](docs/implementation/status.md)。瀏覽器測試需要先執行 `npx playwright install chromium`。[CI](.github/workflows/ci.yml) 會在 Linux/macOS、Node.js 22/24 執行單元與封裝檢查，在 Linux 執行瀏覽器測試，並檢查文件連結。

## Agent harness

[AGENTS.md](AGENTS.md) 是共用的專案規則；[CLAUDE.md](CLAUDE.md) 透過 `@AGENTS.md` 匯入同一份內容，供 Codex 與 Claude 使用。規則包含架構邊界、實際可執行的驗證命令、研究原型與正式產品的區別，不依賴個人電腦上的插件。

## 開源協作

原創程式採 [MIT](LICENSE)。歡迎透過 [CONTRIBUTING.md](CONTRIBUTING.md) 提供可重現案例、測試、UI 改善及下載介面。下載紀錄、Cookie、簽名網址與第三方媒體請保留在本機。

本專案與其他同名下載工具無關，背景見[命名紀錄](docs/naming.md)。
