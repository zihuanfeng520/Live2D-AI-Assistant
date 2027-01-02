# 3D MMD / Live2D / VRM / GLB AI 桌面、手機與網頁角色助理（Live2D-AI-Assistant）

跨平台、開源、注重隱私的 3D / Live2D 二次元 AI 角色伴侶，同步支援 **Windows 透明置頂穿透桌面版（`desktop/`）**、**Android 原生懸浮桌寵版（`mobile/`）**，以及**免安裝純瀏覽器線上體驗版（`docs/`）**。

### 立即體驗與安裝包下載（v2.12.1）

- **免安裝線上預覽版（GitHub Pages）**：https://zihuanfeng520.github.io/Live2D-AI-Assistant/
- **完整版本與更新紀錄（GitHub Releases）**：https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases/latest
- **小白 AI 輔助設定說明書（繁／簡／英／日）**：[給ai輔助使用的說明書.md](./給ai輔助使用的說明書.md)（可直接提供給任意 AI Agent 協助完成模型匯入與設定）

| 平台 | 公開乾淨版安裝包（零版權素材・內建原創 3D 角色 Lumi） | 系統需求 | 直接下載 |
| :--- | :--- | :--- | :--- |
| **Windows 桌面版** | `HanserAssistant-Windows-Public-v2.12.1.zip`（免安裝綠色版） | Windows 10 / 11 (64-bit) | [下載 Windows 版 (.zip)](https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases/download/v2.12.1/HanserAssistant-Windows-Public-v2.12.1.zip) |
| **Android 手機版** | `HanserAssistant-Android-Public-v2.12.1.apk`（`versionCode 38`） | Android 8.0 – 16+ | [下載 Android 版 (.apk)](https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases/download/v2.12.1/HanserAssistant-Android-Public-v2.12.1.apk) |
| **純網頁體驗版** | 100% 純靜態前端運行（零後端、本機拖放模型） | 任意現代瀏覽器 | [開啟 GitHub Pages 線上版](https://zihuanfeng520.github.io/Live2D-AI-Assistant/) |

![Live2D-AI-Assistant 3D 動漫舞台與互動演示](./docs/media/demo.gif)

---

## 畫面預覽 / Screenshots

### 主畫面：原創 3D 示範角色 Lumi × 東京動漫街角 3D 舞台（Apple Liquid Glass 介面）
![主畫面與 3D 舞台展示](./docs/media/hero-stage.png)

### 內建 5 款明確 CC-BY 4.0 授權二次元 3D 舞台（雙 Pass 舞台與角色解耦光照）
![CC-BY 4.0 動漫 3D 舞台總覽](./docs/media/feature-stages.png)

### 設定中心：AI 電腦／手機操控（預設關閉＋高風險二次確認）與非強制版本更新檢查
![設定中心：AI 電腦操控與版本檢查](./docs/media/feature-settings.png)

---

## 核心特色總覽

### 1. 自由匯入 3D / Live2D 角色與二次元舞台（`v2.10.0` 全格式＋國際化零亂碼）
- **多格式角色模型支援**：直接拖放或於設定匯入 **Live2D Cubism 2.1 / 3 / 4 / 5（`.model3.json` / `.moc3` / 舊版 `.moc` + `model.json` + `.mtn`）**、**`.pmx`**、**`.vrm`**、**`.glb` / `.gltf`** 角色模型與 **`.vmd` 舞蹈＋配樂**；內建 **全語系零亂碼 ZIP 解壓引擎**（自動辨識 UTF-8 / 簡中 GB18030 / 繁中 Big5 / 日文 Shift-JIS / 韓文 EUC-KR 並執行 Unicode NFC 正規化與分段 URL 編碼）。
- **原生 WebGL Live2D Cubism 2.1–5 全功能引擎**：支援精準像素遮罩與反轉遮罩（透瀏海眉眼）、`physics3.json` / `physics.json` 物理擺動、**`pose3.json` / `pose.json` 互斥部件平滑切換**、**`HitAreas` 精準網格碰撞（觸發專屬 `Tap` 動作）**、**動作內嵌 `Sound` 音效（自動聯動嘴型）與 `userdata3.json` / `UserData` 時間軸事件**、模型原生表情／動作、即時 TTS 語音嘴型同步、F3 滑鼠虛化挖空與 3D 舞台背景疊加；另附 `live2d_motions/` **26 組 CC0-1.0 通用標準參數動作**（5 組循環待機＋21 組 AI 情緒動作），無版權法律風險。
- **人眼與頭部追蹤滑鼠（3D / Live2D 通用・設定可開關）**：支援 3D 與 Live2D 眼球／頭部自然跟隨游標注視，並於三端設定中心提供即時開關。
- **開箱即用零版權風險**：公開版與線上版內建原創 3D 全身示範角色 **Lumi**（含完整四肢與骨架動作，偵測到自訂皮膚後自動切換），絕不含任何第三方版權角色或語音素材。
- **5 款明確 CC-BY 4.0 授權二次元 3D 舞台**（保留「純色／透明」預設切換，亦可匯入自訂 3D 舞台）：
  - 東京動漫街角、日系動漫教室、賽博駭客房間、吉卜力暖陽書房、童話森林小屋
  - 採用 **雙 Pass 舞台 PBR ／ 角色 NPR 解耦光照**，並可即時調整舞台角度、縮放、位移、亮度與景深。
- **21 種情緒動作 ＋ 自然表情**：AI 依語氣自動觸發 21 種開源動作、嘴型同步、程序化微動作、自動眨眼與滑鼠視線追蹤。

### 2. 全面適配 2026 主流雲端、NVIDIA NIM 與多家 API 自動備援
- **多家 API 混用與自動備援（`v2.12.1` 分離控機路由）**：支援將 **「一般對話指定模型順序」** 與 **「AI 電腦／手機操控（Computer Use）指定模型順序」** 完全分開設定（例如一般對話走 **NVIDIA NIM → DeepSeek**，控機看圖任務預設走 **DeepSeek → Gemini / NVIDIA**），主服務逾時、額度不足或 503 時無縫自動切換。
- **NVIDIA NIM（`v2.12.0` 新增）**：支援免費開發者金鑰（`nvapi-...`），內建 `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`、`nvidia/nemotron-3.5-super-vl-120b-a12b`、`qwen/qwen4-35b-a3b`、`z-ai/glm-5.3-flash` 與同帳號多模型備用輪替。
- **Google Gemini**：`gemini-3.8-flash`（含免費額度、支援螢幕看圖、自動過濾 `thought: true` 思考草稿）
- **DeepSeek V4**：`deepseek-flash` / `deepseek-v4-pro`（大陸直連、支援多模態視覺看圖）
- **OpenAI**：`gpt-6-luna` / `gpt-6.2-sol` / `gpt-6.3-astra`（原生支援 `/v1/responses` API）
- **OpenRouter & 自訂相容端點**：內建 `openrouter/free` 與任意 OpenAI 相容端點
- **100% 本地離線免費 LLM**：支援 **Ollama / LM Studio / llama.cpp / vLLM**，零費用、資料不出本機。

### 3. 實驗性 AI 電腦操控 × Android 無障礙手機操控（`v2.7.0` 全能升級・預設關閉）
> **免責聲明**：本功能在 Windows 與 Android 兩端**預設強制關閉**，須由使用者手動至設定中閱讀並勾選同意免責聲明後方可啟用。因 AI 辨識偏差或自動化操作所造成之任何**硬體損壞、系統故障或資料／財產損失，本專案與開發者概不負責**。

- **全 AI API 通用**：所有雲端與本地模型皆可使用（多模態模型採「截圖＋元件樹」雙重感知；純文字模型自動無縫降級為「純 UI 元件樹＋座標模式」）。
- **Windows 桌面端（方案 B 全能版）**：
  - **三種操控模式自由切換**：**智慧混合**（優先 UIA 背景免搶滑鼠，不支援再切前台）、**純背景操控**（透過 `InvokePattern` / `ValuePattern.SetValue` 絕不移動真人游標）、**只指不點引導模式（Guide Mode）**（透過 PyQt6 透明穿透層在螢幕畫出呼吸發光框指給你自己點，完全不碰鍵鼠）。
  - **跨多螢幕虛擬桌面 ＋ 0.1 秒本地直達**：支援多螢幕截圖與負座標操作；開計算機／記事本／調音量／靜音／媒體播放暫停／網頁搜尋免等大模型、零 Token 消耗。
  - **反作弊遊戲自動禁控鎖（預設開啟・防封號）**：透過 Win32 `Toolhelp32` 毫秒級掃描全球與中國主流反作弊／線上遊戲進程（Riot Vanguard、Easy Anti-Cheat、BattlEye、騰訊 ACE `SGuard64`/`SGuardSvc64`、HoYoKProtect、網易 NEAC、EA AntiCheat、FACEIT、GameGuard、XIGNCODE3 等）及全螢幕遊戲，偵測到即禁止啟動或中途瞬間急停；若用戶堅持手動解除，強制彈出醒目紅字與警告圖示確認框。
- **Android 手機端（無障礙服務・免 Root 免連電腦）**：
  - 內建 `HanserAccessibilityService`，結合 `AccessibilityNodeInfo` 語意樹 ＋ Android 11+ `takeScreenshot()` ＋ `dispatchGesture()` ＋ 0.1 秒本地開 App／返回／主畫面直達。
  - 操控期間畫面右上角常駐跨 App **紅色浮動急停按鈕**，設定內提供一鍵跳轉「系統無障礙設定」與 Android 13+「受限設定（應用程式資訊）」引導。
- **安全防線**：
  - 強制遮罩密碼欄（`IsPassword` / `isPassword`）與主流密碼管理器視窗（Bitwarden / 1Password / KeePass 等）。
  - **高風險操作二次確認**（預設開啟，可於設定切換）：刪除、解除安裝、終端機、系統重置、付款／轉帳／下單或危險快捷鍵前先暫停彈窗詢問確認。
  - **不設單次任務步數上限**，直到完成、請求使用者接手或手動急停。

### 4. 真・桌寵互動、低延遲語音與細節體驗
- **Windows 桌面專屬快捷鍵（設定內可自訂）**：
  - `F1` 透明置頂穿透切換（置頂強化不掉層）
  - `F2` 隱身截圖看螢幕（自動暫隱立繪不遮擋畫面）
  - `F3` 滑鼠虛化挖空避讓
  - `F4` 極簡純角色模式
  - `F11` 無邊框全螢幕切換
  - 全螢幕遊戲／影片自動偵測降幀省電
- **Android 雙模式**：主 App 介面 ＋ 桌面懸浮 3D 桌寵（`SYSTEM_ALERT_WINDOW`）＋ `MediaProjection` 螢幕陪看與相簿／拍照視覺 ＋ 背景語音通話模式。
- **多檔案與剪貼簿即時附加（`v2.9.0` 三端同步）**：支援從 Windows／Android 檔案管理器多選或直接 `Ctrl+V` 貼上多張圖片與文檔（`.pdf` / `.docx` / `.xlsx` / `.pptx` / `.txt` / `.md` / `.csv` / `.json` / 程式碼），全雲端與本地模型自動適配（純文字模型遇圖片自動降級保留文檔內容不中斷），記憶僅保留文字重點摘要。
- **極簡輸入列與三段式圓形語音切換鈕**：底部輸入框左側精簡為「截圖／操控／資料夾附加」，輸入氣泡內靠右整合圓形三段式語音切換鈕（關閉 → 麥克風收音 → 免按鍵連續對話循環切換）；設定視窗三端同步改為四周留白置中圓角懸浮介面。
- **極速語音克隆與免按鍵對話**：支援 **Fish Audio / 矽基流動 CosyVoice 2 / MiniMax 海螺語音** WebSocket 邊下邊播與一鍵克隆，及本機／遠端 GPT-SoVITS；支援免按鍵全雙工連續語音與隨時插話打斷（Barge-In）。
- **長期記憶、多語系與外觀自訂**：SQLite FTS 檢索式長期記憶 ＋ 角色每日日記 ＋ 多角色卡一體化切換；支援 **繁體中文／簡體中文／日文／英文** 即時切換；提供 **Apple HIG 現代質感（深／淺／跟隨系統）** 與 **經典紫粉** 雙風格切換。
- **非強制性版本更新檢查**：開啟時可選自動背景檢查 GitHub Releases 新版（支援「前往下載」、「稍後再說」、「略過此版本」、「關閉自動檢查」與設定內手動檢查）。

---

## 專案結構

```text
Live2D-AI-Assistant/
├── desktop/    # Windows 桌面版（FastAPI + PyQt6 WebEngine + Three.js + Win32 UIA/SendInput）
├── mobile/     # Android 手機版（Kotlin + 內嵌 Ktor + AndroidKeyStore + AccessibilityService）
└── docs/       # GitHub Pages 純靜態線上體驗版（純瀏覽器運行，零後端）
    └── media/  # README 展示動圖與截圖（demo.gif / hero-stage.png / feature-*.png）
```

---

## 隱私、安全與授權說明

- **本機硬體加密**：Windows 端透過 **DPAPI**、Android 端透過 **AndroidKeyStore** 於本機加密儲存 API Key，絕不上傳任何第三方伺服器；桌面版所有執行期資料與快取皆保留於程式同目錄 `data/`，不寫入 C 槽。
- **純淨開源倉庫**：本倉庫與公開 Releases 僅含乾淨原始碼、原創示範角色 Lumi 與明確 `CC-BY 4.0` 授權 3D 舞台，**不包含**個人金鑰、個人設定、對話紀錄或任何第三方受版權保護之 PMX / VMD / 語音素材。
- 如需自行從源碼編譯，請參閱 [desktop/README.md](desktop/README.md) 與 `mobile/` 專案設定（Android 維持 `minSdk = 26`、`targetSdk = 35`）。
