# 給 AI 輔助使用的說明書 / AI Agent Customization & Setup Guide
# （繁體中文 · 简体中文 · English · 日本語）

> **適用對象 / Audience**：本說明書專為協助新手使用者（小白）設定、匯入素材與客製化 **Live2D-AI-Assistant（3D MMD / Live2D / VRM / GLB AI 桌面・手機・網頁角色助理）** 的 AI Agent（例如 Antigravity、Claude Code、Cursor、Codex、Gemini CLI 等）所撰寫。
>
> **安全紅線 / Hard Security Rules for AI Agents**：
> - **絕不讀取、印出、上傳或提交** `data/secrets.vault` 或任何個人 API Key（`AIza...`、`sk-...`、Token）。
> - **絕不刪除或覆寫**使用者的 `data/memory.db`（長期記憶／日記）與 `data/settings.json`（修改設定前先確認或備份，優先使用設定頁 UI 或本機 REST API）。
> - **絕不主動開啟**高風險權限（AI 電腦操控、後台靜默指令模式、解除反作弊禁控鎖）；必須向使用者清楚說明風險並取得明確同意後再啟用。

### 語言導覽 / Language Navigation
- [繁體中文（Traditional Chinese）](#繁體中文指南)
- [简体中文（Simplified Chinese）](#简体中文指南)
- [English Guide](#english-guide)
- [日本語ガイド（Japanese）](#日本語ガイド)

---

<a id="繁體中文指南"></a>
## 一、繁體中文指南

### 1. 專案目錄與可自訂位置總覽（Windows 桌面版解壓／開發根目錄）
所有執行期資料與個人素材皆存放在程式所在目錄內（**不寫入 C 槽**）：

| 路徑 | 用途 | AI Agent 可協助使用者做什麼 |
| :--- | :--- | :--- |
| `pmx/` | 3D 角色模型（`.pmx` / `.vrm` / `.glb` / `.gltf`） | 放入合法下載的 3D 模型資料夾（建議每個角色獨立子資料夾，支援中／日／韓／拉丁檔名） |
| `live2d/` | Live2D 角色模型（Cubism 2.1 `.moc`+`model.json` 或 Cubism 3/4/5 `.moc3`+`.model3.json`） | 放入 Live2D 模型資料夾，程式啟動或點「重新整理模型」即可自動掃描 |
| `action/` | 3D MMD 通用情緒與待機動作（`.vmd`） | 替換或新增 21 種情緒與待機 VMD 動作檔 |
| `dances/` | 3D 舞蹈（`.vmd`）與對應配樂（`.mp3` / `.wav` / `.ogg` / `.m4a`） | 放入舞蹈資料夾即可於設定或對話點播跳舞 |
| `frontend/live2d_motions/` | Live2D 通用 CC0 標準參數動作（26 組 `.motion3.json` + `manifest.json`） | 可增修通用待機／情緒曲線與 `manifest.json` |
| `voice/` | 聲音克隆本地參考音檔（例如 `voice/ref.wav`） | 放置 3～10 秒乾淨乾聲 `.wav`，並在設定中填入對應逐字稿 `prompt_text` |
| `idle_voices/` | 待機與摸頭／點擊互動語音（`.wav` / `.mp3`） | **檔名即為字幕與互動匹配關鍵字**（例如 `毛怪記得喝點水休息一下喔.wav`） |
| `data/characters/` | 角色人設卡（`*.json`） | 新增、編輯多角色人設（名稱、稱呼、口癖、系統提示詞、綁定模型與語音） |
| `data/settings.json` | 非機密偏好設定（AI 模型、語音模式、鏡頭、快捷鍵、主題、語系等） | 透過 UI 或 `PATCH http://127.0.0.1:18765/api/config` 修改（切勿放 API Key 在此） |
| `data/secrets.vault` | Windows DPAPI 本機硬體加密金鑰庫 | **嚴禁 AI 直接讀取或輸出明文**；請引導使用者於設定 UI 填寫，或透過 `POST /api/secrets` 寫入 |
| `data/memory.db` | SQLite FTS5 短期／長期記憶與每日日記資料庫 | 僅於使用者要求備份、匯出或清理記憶時透過設定 UI 或 API 操作 |
| `data/logs/hanser.log` | 執行期偵錯日誌（不含明文金鑰） | 協助使用者排錯（API 報錯、TTS 斷線、控機日誌）時可優先查閱末尾紀錄 |

### 2. 所有可修改、匯入與自訂的功能清單

#### A. 角色模型與外觀（3D & Live2D 全格式）
- **支援格式**：`.pmx`、`.vrm`、`.glb`、`.gltf`、Live2D Cubism 3/4/5（`.model3.json` + `.moc3`）、舊版 Cubism 2.1（`model.json` + `.moc` + `.mtn` + `physics.json` + `pose.json`）、以及打包成 `.zip` 的模型壓縮檔。
- **匯入方式**：
  1. 直接將 `.zip` 或模型檔案拖放到主畫面；或於「設定 → 角色與動作」上傳／選擇。
  2. 亦可直接把解壓好的模型資料夾放進 `pmx/` 或 `live2d/`。
  3. 內建國際化零亂碼 ZIP 解壓（自動辨識 UTF-8 / GB18030 / Big5 / Shift-JIS / EUC-KR）。
- **可自訂項目**：人眼與頭部追蹤滑鼠開關（`character.look_at_cursor`）、自動眨眼、程序化微動作、嘴型靈敏度（`character.lip_sync_gain`）、摸頭／點擊互動開關、PMX 渲染風格與描邊、鏡頭預設（全身／半身／特寫）與記憶自訂鏡頭。

#### B. 3D 舞台與背景
- **內建 5 款明確 CC-BY 4.0 授權二次元 3D 舞台**（東京動漫街角、日系動漫教室、賽博駭客房間、吉卜力暖陽書房、童話森林小屋）＋ **純色／透明桌寵模式**。
- **自訂匯入**：於「設定 → 角色與動作 → 3D 舞台與背景」匯入 `.glb` / `.gltf` / `.x` / `.pmx` 舞台或自訂圖片，並可即時調整**旋轉角度、縮放、XYZ 位移、環境光亮度、角色光亮度與背景模糊景深**。

#### C. AI 大模型、視覺看屏與檔案附加
- **支援供應商**：
  - Google Gemini（預設 `gemini-3.8-flash`，含免費額度）
  - NVIDIA NIM（`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` / `nvidia/nemotron-3.5-super-vl-120b-a12b` / `qwen/qwen4-35b-a3b`，免費開發者金鑰＋同帳號多模型備用輪替）
  - DeepSeek（`deepseek-flash` / `deepseek-v4-pro`）
  - **多家 API 混用與自動備援**（一般對話 `ai.fallback_enabled` / `ai.fallback_providers` 與控機任務 `ai.control_provider` / `ai.control_fallback_enabled` / `ai.control_fallback_providers` 完全分開設定；例如一般對話走 NVIDIA → DeepSeek、Computer Use 控機預設走 DeepSeek）。
  - OpenAI（`gpt-6-luna` / `gpt-6.2-sol` / `gpt-6.3-astra`，支援 `/v1/responses`）
  - OpenRouter（含 `openrouter/free`）與任意 OpenAI 相容端點
  - **100% 本機離線免費 LLM**：Ollama（`http://127.0.0.1:11434/v1`）、LM Studio（`http://127.0.0.1:1234/v1`）、llama.cpp、vLLM
- **可自訂項目**：模型名稱、Base URL、回覆溫度、F2 截圖提示詞與截圖解析度、自動看屏確認開關、近期截圖記憶張數、陪看模式（主動搭話頻率與門檻）。
- **多檔案與剪貼簿附加**：支援 `Ctrl+V` 直接貼上或按輸入列左側「資料夾圖示」多選圖片與文檔（`.pdf`/`.docx`/`.xlsx`/`.pptx`/`.txt`/`.md`/`.csv`/`.json`/程式碼）。

#### D. 語音合成（TTS）、聲音克隆與語音輸入（STT）
- **雲端極速克隆**：Fish Audio（WebSocket 低延遲）、矽基流動 CosyVoice 2、MiniMax 海螺語音。
- **自建／本機克隆**：遠端或本機 GPT-SoVITS（填入 `voice/ref.wav` 路徑、`prompt_text`、權重路徑，並支援一鍵自動啟動）。
- **語音輸入**：Google 語音辨識（免顯存）、本機離線 Faster-Whisper（可在「設定 → 版本與模型」選擇大陸鏡像或官方源下載）；支援輸入框右側**三段式圓形語音鈕**（關閉 → 麥克風單次輸入 → 免按鍵全雙工連續對話＋插話打斷 Barge-In）。

#### E. 人設卡、長期記憶與每日日記
- 於「設定 → 人設與記憶」可建立多張角色卡（名稱、對使用者稱呼、性格、自訂系統提示詞、各自綁定不同皮膚與音色），切換角色卡會自動連動輸入框提示字（「跟 XXX 聊聊天...」）。
- 支援瀏覽、新增、刪除長期記憶、一鍵匯出 JSON 備份，以及檢視／生成每日角色日記。

#### F. 視窗、外觀主題、多語系、快捷鍵與版本方案
- **外觀主題**：Apple 現代玻璃（自動跟隨系統）／Apple 珍珠淺色／Apple 曜石深色／經典夜紫粉。
- **介面語言**：繁體中文／简体中文／日本語／English 即時切換。
- **全域快捷鍵（皆可於設定自訂）**：`F1` 桌面鎖定穿透、`F2` 隱身截圖分析、`F3` 滑鼠虛化挖空、`F4` 極簡純角色模式、`F11` 無邊框全螢幕。
- **遊戲省電模式**：偵測全螢幕遊戲時自動降幀並暫停待機語音。
- **版本更新檢查**：可開關「每次開啟自動檢查 GitHub Releases」或手動檢查，支援「略過此版本」。
- **功能版本方案**：桌面文字版／雲端極速語音版／自建節點語音版／完整離線本機版／**自訂版**（自由混搭時自動亮起並以標籤顯示實際組合）。

#### G. 實驗性 AI 電腦操控（Windows）與 Android 無障礙手機操控
- **預設強制關閉**，需手動閱讀免責聲明並勾選啟用。
- **Windows 可自訂項目**：操控模式（智慧混合／純背景 UIA 免搶滑鼠／只指不點螢幕發光引導）、控機截圖解析度（鎖定原生螢幕長寬比，支援預設或自訂寬高）、反作弊遊戲自動禁控鎖（預設開啟，偵測 Vanguard / EAC / BattlEye / 騰訊 ACE / HoYoKProtect 等即停止）、高風險操作二次確認開關、可選後台靜默 Shell 指令模式（獨立免責確認）。

### 3. 給 AI Agent 協助設定的常用本機 API（服務啟動於 `http://127.0.0.1:18765`）
- `GET /api/health`：檢查服務是否啟動
- `GET /api/bootstrap`：取得完整設定、模型列表、角色卡與狀態（不含明文金鑰）
- `PATCH /api/config`：以局部 JSON 更新設定（安全且會自動驗證欄位並同步 `edition`）
- `POST /api/config/edition`：一鍵套用標準功能版本方案
- `GET /api/models/inventory`：查詢已掃描到的 PMX / Live2D / VMD / Whisper / 語音資源
- `GET /api/billing/balance`：即時查詢目前設定的 LLM（DeepSeek / OpenRouter / 矽基流動）與雲端語音（Fish Audio / 矽基流動 / MiniMax）剩餘額度與幣種
- `GET /api/characters` / `POST /api/characters`：查詢或新增角色人設卡

### 4. Android 手機版與純網頁版差異速查
- **Android 手機版**：所有設定介面與桌面版高度一致（本機 Ktor 伺服器於 App 內運作，金鑰存於 AndroidKeyStore）；支援桌面懸浮桌寵、螢幕陪看與無障礙手機操控；透過設定內檔案管理器即可匯入 `.zip` 角色模型、3D 舞台與附加檔案。
- **純網頁線上版（`docs/`）**：純靜態瀏覽器執行，設定存於瀏覽器 `localStorage` / `IndexedDB`，支援直接拖放 `.zip` / `.pmx` / `.vrm` / `.glb` / Live2D 模型與 3D 舞台在本機預覽。

---

<a id="简体中文指南"></a>
## 二、简体中文指南

### 1. 项目目录与可自定义位置总览（Windows 桌面版根目录）
所有运行期数据与个人素材均保存在程序目录内（**不写入 C 盘**）：

| 路径 | 用途 | AI Agent 可协助用户做什么 |
| :--- | :--- | :--- |
| `pmx/` | 3D 角色模型（`.pmx` / `.vrm` / `.glb` / `.gltf`） | 放入合法获取的 3D 模型子文件夹（支持中/日/韩/拉丁文件名） |
| `live2d/` | Live2D 角色模型（Cubism 2.1 `.moc`+`model.json` 或 Cubism 3/4/5 `.moc3`+`.model3.json`） | 放入 Live2D 模型子文件夹，启动或刷新即可自动识别 |
| `action/` | 3D MMD 情绪与待机动作（`.vmd`） | 替换或扩充 21 种情绪与待机 VMD 动作 |
| `dances/` | 3D 舞蹈（`.vmd`）与配乐（`.mp3` / `.wav` / `.ogg` / `.m4a`） | 放入舞蹈目录后即可在设置或聊天中点播跳舞 |
| `frontend/live2d_motions/` | Live2D 通用 CC0 标准参数动作（26 组 `.motion3.json` + `manifest.json`） | 可增删改通用待机/情绪曲线及 `manifest.json` |
| `voice/` | 本地声音克隆参考音频（如 `voice/ref.wav`） | 放入 3～10 秒清晰干声 `.wav`，并在设置中填写 `prompt_text` |
| `idle_voices/` | 待机与摸头/点击互动语音（`.wav` / `.mp3`） | **文件名即显示台词与互动触发关键词** |
| `data/characters/` | 角色人设卡（`*.json`） | 新建或修改多角色人设、称呼、提示词、绑定皮肤与音色 |
| `data/settings.json` | 非机密偏好设置（模型、语音、镜头、快捷键、主题、语言等） | 建议通过界面或 `PATCH http://127.0.0.1:18765/api/config` 修改（严禁写入 API Key） |
| `data/secrets.vault` | Windows DPAPI 本地硬件加密密钥库 | **严禁 AI 读取或打印明文**；请引导用户在设置页填写或调用 `POST /api/secrets` |
| `data/memory.db` | SQLite FTS5 短期/长期记忆与每日日记 | 仅在用户明确要求时通过界面或 API 备份/导出/清理 |
| `data/logs/hanser.log` | 运行日志（不含明文密钥） | 排查报错（API、TTS 断连、控机）时优先查看末尾日志 |

### 2. 核心可修改、导入与自定义功能
- **多格式角色导入**：支持 `.pmx` / `.vrm` / `.glb` / `.gltf` / Live2D Cubism 2.1–5 与多语言零乱码 `.zip`（UTF-8 / GB18030 / Big5 / Shift-JIS / EUC-KR）；可调节视线追踪鼠标、自动眨眼、微动作、嘴型灵敏度、触摸互动、镜头预设。
- **3D 舞台与背景**：内置 5 款明确 CC-BY 4.0 授权二次元 3D 舞台＋纯色/透明模式；支持导入自定义 `.glb`/`.gltf`/`.x`/`.pmx` 舞台或图片，并自由调整角度、缩放、位移、环境光/角色光与景深。
- **AI 大模型与视觉**：支持 Gemini 3.8、NVIDIA NIM（含同账号备用模型轮替）、DeepSeek V4、OpenAI GPT-6.3、OpenRouter Free 及本地 Ollama / LM Studio，并支持**多家 API 混用与自动备援**（一般对话 `ai.fallback_providers` 与控机任务 `ai.control_provider` / `ai.control_fallback_providers` 独立分开设置，控机默认优先 DeepSeek）；支持顶部 `$` 一键查询各家 API 剩余额度与币种（`GET /api/billing/balance`）、F2 隐身看屏、剪贴板 `Ctrl+V` 与多文件附件（图片与 PDF/Office/代码文档）。
- **语音克隆与连续对话**：支持 Fish Audio / 硅基流动 CosyVoice 2 / MiniMax / 远端及本地 GPT-SoVITS；语音输入支持 Google STT 与离线 Faster-Whisper（支持国内镜像下载），输入框右侧三段式圆形按钮可循环切换「关闭 → 单次麦克风 → 免按键连续对话（支持随时打断）」。
- **界面、主题、语言与快捷键**：支持 Apple 现代玻璃（自动/浅/深）与经典夜紫粉、四语即时切换、自定义 `F1`–`F4`/`F11` 快捷键、全屏游戏省电、自动检查更新，以及「桌面文字版 / 云端极速语音版 / 自建节点语音版 / 完整离线本机版 / 自订版」五种方案自动同步。
- **实验性 AI 电脑/手机操控（默认关闭）**：需用户同意免责声明后启用；Windows 端支持智慧混合/纯背景 UIA/只指不点引导、等比例控机分辨率、反作弊游戏自动禁控锁（含腾讯 ACE / Vanguard / EAC / HoYoKProtect 等）、高风险二次确认与可选静默后台指令模式；Android 端支持无障碍服务跨 App 操控与常驻红色急停悬浮钮。

---

<a id="english-guide"></a>
## III. English Guide (For AI Agents Assisting End Users)

### 1. Project Layout & Customizable Paths (Windows Desktop Root)
All runtime user data and custom assets stay inside the app directory (never polluting `C:\Users`):

| Path | Purpose | How an AI Agent Can Help |
| :--- | :--- | :--- |
| `pmx/` | 3D character models (`.pmx`, `.vrm`, `.glb`, `.gltf`) | Place legally obtained 3D character folders here (Unicode CJK/JP/KR/Latin filenames supported) |
| `live2d/` | Live2D models (Cubism 2.1 `.moc`+`model.json` or Cubism 3/4/5 `.moc3`+`.model3.json`) | Place Live2D model folders here; auto-discovered on launch or refresh |
| `action/` | 3D MMD emotion & idle motions (`.vmd`) | Add or replace `.vmd` clips for the 21 emotions and idle loops |
| `dances/` | 3D dance `.vmd` + matching audio (`.mp3`/`.wav`/`.ogg`/`.m4a`) | Add dance folders to play via Settings or chat commands |
| `frontend/live2d_motions/` | 26 bundled CC0-1.0 universal Live2D `.motion3.json` + `manifest.json` | Customize or extend universal idle/emotion curves |
| `voice/` | Local reference audio for voice cloning (e.g., `voice/ref.wav`) | Place a clean 3–10s `.wav` sample and set matching `prompt_text` in Settings |
| `idle_voices/` | Idle & touch-interaction voice lines (`.wav`/`.mp3`) | **Filename serves as the subtitle text & head/body touch keyword matcher** |
| `data/characters/` | Persona cards (`*.json`) | Create/edit multiple personas (name, user nickname, system prompt, linked skin & voice) |
| `data/settings.json` | Non-secret app configuration | Edit via Settings UI or `PATCH http://127.0.0.1:18765/api/config` (never store API keys here) |
| `data/secrets.vault` | Windows DPAPI hardware-encrypted key vault | **NEVER read, print, or commit**; guide user to enter keys in Settings UI or `POST /api/secrets` |
| `data/memory.db` | SQLite FTS5 short/long-term memory & daily journals | Back up, inspect, or prune only via UI/API on explicit user request |
| `data/logs/hanser.log` | Sanitized runtime diagnostic log | Inspect tail entries when troubleshooting LLM/TTS/STT/control issues |

### 2. Full Matrix of Customizable / Importable Features
- **3D & Live2D Characters**: Drag-and-drop `.zip` (auto-decodes UTF-8, GB18030, Big5, Shift-JIS, EUC-KR with zero mojibake) or raw `.pmx`, `.vrm`, `.glb`, `.gltf`, `.model3.json`/`.moc3`, `model.json`/`.moc`. Toggle cursor eye/head tracking (`character.look_at_cursor`), auto-blink, lip-sync gain, touch interaction, render outline style, and camera framing.
- **3D Stages & Backgrounds**: 5 bundled CC-BY 4.0 anime 3D stages + solid/transparent overlay mode; import custom `.glb`/`.gltf`/`.x`/`.pmx` stages or background images and tune rotation, scale, XYZ offset, decoupled stage/character lighting, and depth blur.
- **LLMs, Vision & Attachments**: Gemini 3.8, NVIDIA NIM (with intra-account backup model rotation), DeepSeek V4, OpenAI GPT-6.3 (`/v1/responses`), OpenRouter Free, custom OpenAI-compatible endpoints, and 100% local offline Ollama / LM Studio, plus **Multi-API Priority Automatic Failover** with separate routing orders for Normal Chat (`ai.fallback_providers`) and Computer/Phone Use (`ai.control_provider` / `ai.control_fallback_providers`, defaulting to DeepSeek). Supports F2 stealth screen capture, clipboard `Ctrl+V` paste, and multi-file attachments (images, PDF, Office docs, text/code).
- **TTS Voice Cloning & STT**: Fish Audio (WS live streaming), SiliconFlow CosyVoice 2, MiniMax, remote/local GPT-SoVITS; Google STT and offline Faster-Whisper (with global/China mirror selector); 3-state circular voice toggle (`Off -> Push-to-Talk -> Hands-Free Full-Duplex VAD with Barge-In`).
- **UI, Themes, i18n, Hotkeys & Edition Profiles**: Apple Liquid Glass (Auto/Light/Dark) + Classic Purple-Pink; 4 UI languages (zh-Hant, zh-Hans, ja, en); customizable global hotkeys (`F1` click-through lock, `F2` stealth vision, `F3` cursor ghost cutout, `F4` minimal mode, `F11` borderless fullscreen); fullscreen game power-saver; non-forced GitHub Releases update checker; 4 standard edition presets + dynamic **Custom Edition (`自訂版`)** card auto-synced with active TTS/STT settings.
- **Experimental AI Computer / Android Control (Default OFF)**: Requires explicit disclaimer opt-in; Windows offers Smart Hybrid / Background UIA / Visual Guide Mode, native-aspect screenshot resolution scaling, Anti-Cheat Process Auto-Lock (Vanguard, EAC, BattlEye, Tencent ACE, HoYoKProtect, etc.), high-risk confirmation modal, and optional silent background Shell mode; Android offers AccessibilityService control with a persistent floating red Emergency Stop button.
- **Local Helper API (`http://127.0.0.1:18765`)**: `GET /api/health`, `GET /api/bootstrap`, `GET /api/billing/balance`, `PATCH /api/config`, `POST /api/config/edition`, `GET /api/models/inventory`, `GET/POST /api/characters`.

---

<a id="日本語ガイド"></a>
## 四、日本語ガイド（AI エージェント補助用マニュアル）

### 1. フォルダ構成とカスタマイズ可能領域（Windows デスクトップ版）
すべての実行時データとユーザー素材はアプリ本体と同じフォルダ内に保存されます（C ドライブを汚しません）：

| パス | 用途 | AI エージェントが支援できること |
| :--- | :--- | :--- |
| `pmx/` | 3D キャラクターモデル（`.pmx` / `.vrm` / `.glb` / `.gltf`） | 適法に入手した 3D モデルフォルダを配置（日本語・中国語・韓国語ファイル名対応） |
| `live2d/` | Live2D モデル（Cubism 2.1 `.moc`+`model.json` / Cubism 3〜5 `.moc3`+`.model3.json`） | モデルフォルダを配置すれば起動時・再読込時に自動認識 |
| `action/` | 3D MMD 感情・待機モーション（`.vmd`） | 21 種類の感情・待機 VMD モーションを追加・差し替え |
| `dances/` | 3D ダンス（`.vmd`）と BGM（`.mp3` / `.wav` / `.ogg` / `.m4a`） | フォルダ配置で設定またはチャットからダンス再生可能 |
| `frontend/live2d_motions/` | Live2D 汎用 CC0 モーション（26 種 `.motion3.json` + `manifest.json`） | 汎用待機・感情モーションの調整・追加 |
| `voice/` | ボイスクローン用リファレンス音声（例：`voice/ref.wav`） | 3〜10 秒のクリアな `.wav` を配置し、設定で `prompt_text` を入力 |
| `idle_voices/` | 待機・タッチ反応ボイス（`.wav` / `.mp3`） | **ファイル名がそのまま吹き出し字幕と部位判定キーワードになります** |
| `data/characters/` | キャラクター設定カード（`*.json`） | 複数キャラの性格・呼称・システムプロンプト・紐付けモデルを作成・編集 |
| `data/settings.json` | 非機密設定（AI モデル、音声、カメラ、ショートカット、テーマ、言語） | 設定画面または `PATCH http://127.0.0.1:18765/api/config` で変更（API キー記載禁止） |
| `data/secrets.vault` | Windows DPAPI ハードウェア暗号化キー保管庫 | **AI による直接読取・出力・共有は厳禁**。設定画面または `POST /api/secrets` を使用 |
| `data/memory.db` | SQLite FTS5 短期・長期記憶および日記 DB | ユーザーの明示的な指示がある場合のみ UI/API でバックアップ・整理 |
| `data/logs/hanser.log` | 動作ログ（API キー非出力） | エラー診断（API / TTS / 音声認識 / PC 操作）の一次調査に利用 |

### 2. カスタマイズ・インポート可能な主要機能
- **キャラクター表示**：`.zip` のドラッグ＆ドロップ導入（UTF-8 / Shift-JIS / GB18030 / Big5 / EUC-KR 文字化け防止自動判定）、視線・頭部のマウス追従 ON/OFF、自動まばたき、リップシンク感度、頭なで・ボディタッチ反応、カメラプリセット保存。
- **3D ステージ＆背景**：CC-BY 4.0 明記のアニメ調 3D ステージ 5 種＋単色／透過モード。独自 `.glb`/`.gltf`/`.x`/`.pmx` ステージや画像のインポート、角度・倍率・位置・ステージ／キャラ個別ライティング・背景ぼかし調整に対応。
- **AI モデル＆マルチモーダル**：Gemini 3.8 / NVIDIA NIM（同一アカウント予備モデル切替対応） / DeepSeek V4 / OpenAI GPT-6.3 / OpenRouter Free / ローカル完全オフライン（Ollama・LM Studio）、および**マルチ API 自動フェイルオーバー**（通常会話 `ai.fallback_providers` と PC／スマホ操作 `ai.control_provider` / `ai.control_fallback_providers` の優先順位を独立設定・操作は既定で DeepSeek 優先）。上部 `$` ボタンでの API 残高照会（`GET /api/billing/balance`）、`F2` ステルス画面認識、`Ctrl+V` 貼り付け、複数ファイル添付（画像・PDF・Office・コード）対応。
- **音声合成・音声認識**：Fish Audio / SiliconFlow CosyVoice 2 / MiniMax / リモート＆ローカル GPT-SoVITS、Google 音声認識＆オフライン Faster-Whisper、3 段階円形音声ボタン（OFF → マイク入力 → ハンズフリー連続会話＋割り込み発話）。
- **外観・言語・ショートカット・エディション**：Apple Liquid Glass（自動／ライト／ダーク）＆クラシック紫ピンク、4 言語切替（繁體／简体／日本語／English）、グローバルキー自訂（`F1`–`F4`・`F11`）、ゲーム省電力、GitHub Releases 更新確認、4 種の標準プリセット＋設定に応じて動的タグ表示する **カスタム版（自訂版）** カード。
- **実験的 AI PC／Android 自動操作（初期値 OFF）**：免責同意後に手動有効化。Windows はハイブリッド／背景 UIA／ガイド表示モード、アスペクト比固定解像度、アンチチート自動ロック、高リスク確認ダイアログ、任意のバックグラウンド Shell 実行に対応。Android はユーザー補助サービス＋赤い緊急停止フローティングボタンを搭載。

---

> **維護規範（Maintenance Rule）**：本專案未來每當新增、調整任何可修改、可匯入或可自訂之功能時，除更新 `README.md` 外，**必須同步更新本《給ai輔助使用的說明書.md》之四語內容**，確保任何 AI Agent 皆能依據最新規格正確輔助使用者。
