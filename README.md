# 3D MMD AI Desktop, Mobile & Web Character Assistant

跨平台 3D MMD 桌面、手機與純瀏覽器 AI 角色助理，支援 Windows 透明置頂穿透桌面版（`desktop/`）、Android 原生雙模式懸浮桌寵版（`mobile/`），以及免下載即開即用的純靜態網頁線上體驗版（`docs/`）。

## 線上體驗版（免下載安裝 · GitHub Pages）
- **立即預覽**：[https://zihuanfeng520.github.io/Live2D-AI-Assistant/](https://zihuanfeng520.github.io/Live2D-AI-Assistant/)
- **特色**：100% 純靜態前端運行（零後端伺服器），使用者自填 API Key（Google Gemini / DeepSeek / OpenRouter / OpenAI）僅保留於本機瀏覽器；預設搭載零版權風險原創 3D 示範角色，並支援**直接拖放本機 `.pmx` 資料夾、`.zip` 模型包與 `.vmd` 舞蹈＋配樂**於瀏覽器記憶體即時渲染（絕不上傳）。
- **語音**：內建瀏覽器免費語音輸入（Web Speech API）與免費語音朗讀，亦預留自訂 CORS TTS 代理網址欄位；若需 Fish Audio / 矽基流動 / MiniMax WebSocket 極速語音克隆或桌面透明穿透，請下載下方完整安裝包。

## 版本下載（Releases）
- 編譯好的安裝包（Windows 綠色版 `.zip`、Android `.apk` 等）統一發布於本倉庫的 **[Releases](https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases)** 頁面進行版本控管，不直接提交至原始碼樹。

## 專案結構
- `docs/` — **純靜態網頁線上體驗版（GitHub Pages）**（純瀏覽器 Three.js True-2D 賽璐珞 MMD 渲染 + 內建原創 3D 示範角色 + 本機 `.pmx`/`.zip`/`.vmd` 拖放解析 + BYOK 串流對話與看圖 + 瀏覽器語音 + 本地記憶與每日日記）
- `desktop/` — Windows 桌面版（Python FastAPI + PyQt6 WebEngine + Three.js MMD True-2D 賽璐珞渲染 + Win32 選擇性穿透 + 60Hz 虛化挖空 + SQLite FTS5 長期記憶與日記 + WebSocket 極速語音串流）
- `mobile/` — Android 手機版（Kotlin 原生 + 內嵌 Ktor 本機橋接 + AndroidKeyStore 硬體加密 + SQLite FTS + 桌面懸浮 3D 桌寵 `SYSTEM_ALERT_WINDOW` + `MediaProjection` 螢幕陪看／相簿拍照視覺 + 硬體回音消除 VAD 免按鍵語音對話；支援 **Android 8.0 (minSdk 26) ～ Android 15/16+ (targetSdk 35)**）

## 核心功能
- **多角色卡一體化切換**：切換角色卡同步切換 PMX 外觀、人設、語音配置與待機語音
- **鏡頭預設與程序化微動作**：全身／半身／特寫一鍵平滑運鏡＋呼吸起伏、說話點頭、自然視線轉移
- **SQLite FTS 檢索式長期記憶 ＋ 角色每日日記**
- **陪看／陪玩主動螢幕反應模式**（畫面變化率過濾，靜止零 Token 消耗）
- **免按鍵全雙工連續語音對話 ＋ 隨時插話打斷 (Barge-In)**
- **桌面 VMD 舞蹈表演**（支援匯入 `.vmd` + `.mp3/.wav` 並支援聊天觸發）
- **多語音服務支援**：Fish Audio / 矽基流動 CosyVoice 2 / MiniMax 海螺語音（含 WebSocket 邊下邊播與一鍵克隆）及遠端自建 GPT-SoVITS

## 隱私與授權說明
- 本原始碼倉庫**不包含**個人設定、API 金鑰、對話記憶、本機路徑設定（如 `local.properties`）與第三方角色模型／語音權重檔。
- 若需自行從源碼編譯，請於本機補齊 `ANDROID_HOME` 與自備授權合法的 PMX / VMD / 參考音檔素材。
