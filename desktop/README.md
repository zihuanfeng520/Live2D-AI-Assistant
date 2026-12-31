# 3D MMD / VRM / GLB AI 桌面角色助理 — Windows 桌面端 (`desktop/`)

Windows 3D 二次元桌面角色夥伴，結合透明無邊框置頂穿透、60Hz 滑鼠虛化挖空、5 款 CC-BY 4.0 二次元 3D 舞台、2026 主流雲端／本地離線 AI、WebSocket 極速語音克隆、長期記憶與實驗性 AI 電腦操控（方案 B：視覺 ＋ Windows UIA ＋ SendInput）。

---

## 為什麼需要 `.exe`？（桌面 `.exe` 模式 vs 瀏覽器模式）

| 功能 | 桌面 `.exe` 模式（推薦） | 瀏覽器模式 (`--browser`) |
| --- | :---: | :---: |
| 3D 角色顯示（PMX / VRM / GLB / 原創 Lumi）與 5 款 CC-BY 4.0 3D 舞台 | 支援 | 支援 |
| 雲端 AI（Gemini 3.8 / DeepSeek V4 / GPT-6）與本機 Ollama / LM Studio | 支援 | 支援 |
| 語音輸入、免按鍵全雙工打斷、WebSocket 極速語音克隆與嘴型同步 | 支援 | 支援 |
| 實驗性 AI 電腦操控（視覺 ＋ Windows UIA ＋ SendInput ＋ Esc 急停） | 支援 | 支援（透過本機後端） |
| **透明背景無邊框置頂浮於 Windows 桌面** | 支援 | 不支援（受瀏覽器沙盒限制） |
| **F1 桌面滑鼠穿透（輸入框仍可正常點擊打字）** | 支援 | 不支援 |
| **F3 滑鼠局部虛化挖空露出後方真實桌面** | 支援 | 僅露出網頁背景 |
| **全域快捷鍵 F1 / F2 / F3 / F4 / F11（他視窗前景也有效）** | 支援 | 僅分頁聚焦時有效 |

---

## 快速啟動

### 1. 直接執行打包版（推薦，零黑框、免安裝）
1. 至 [GitHub Releases](https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases/latest) 下載 `HanserAssistant-Windows-Public-vX.Y.Z.zip` 並解壓縮（建議放於非系統槽）。
2. 直接雙擊根目錄的 **`Hanser桌面助理.exe`** 即可啟動（無 CMD 黑框）。
3. 首次啟動若無自訂模型，將自動載入內建原創 3D 示範角色 **Lumi**；直接拖放 `.zip` / `.vrm` / `.glb` 模型或 `.vmd` 舞蹈檔即可匯入。
4. 所有設定、DPAPI 加密金鑰、記憶資料庫與快取皆存於同目錄 `data/`，不汙染系統槽。

### 2. 從原始碼開發與打包 `.exe`
```powershell
python -m app.main           # 啟動 PyQt6 透明桌面視窗版
python -m app.main --browser # 啟動系統瀏覽器版
python build_exe.py          # 使用隔離虛擬環境打包純淨 Windows .exe
python -m unittest discover -s tests -v  # 執行自動化測試
```

---

## 預設快捷鍵一覽（皆可於「設定 → 視窗與系統」自訂）

| 快捷鍵 | 作用範圍 | 功能 |
| --- | --- | --- |
| `F1` | 全域 | 切換「桌面鎖定置頂穿透模式」與「一般視窗模式」 |
| `F2` | 全域 | 隱身擷取目前螢幕畫面並交由 AI 視覺分析（自動暫隱立繪） |
| `F3` | 全域 | 開啟／關閉滑鼠圓形局部虛化挖空效果 |
| `F4` | 全域 | 切換「極簡純角色模式」（隱藏介面／隨時呼出輸入框） |
| `F11` | 全域 | 無邊框全螢幕切換 |
| `Esc` / 動滑鼠 | AI 電腦操控期間 | 立即急停 AI 操控任務並釋放所有修飾鍵 |
| `Enter` | 聊天輸入框 | 傳送訊息（`Shift+Enter` 換行；`/控 任務` 直接啟動 AI 操控） |

---

## 核心模組架構

```text
desktop/
├── app/
│   ├── main.py             # 啟動入口（桌面 PyQt6 模式 / --browser 模式）
│   ├── desktop_window.py   # PyQt6 透明置頂視窗、Win32 選擇性穿透、全域快捷鍵、無邊框全螢幕、系統匣
│   ├── win32_helper.py     # Win32 API（64 位元 HWND_TOPMOST、WS_EX_TRANSPARENT、遊戲全螢幕偵測）
│   ├── win32_control.py    # 方案 B 電腦操控底層：ctypes SendInput、WH_KEYBOARD/MOUSE_LL 急停、Windows UIA
│   ├── computer_control.py # 跨模型 AI 電腦操控代理迴圈（視覺＋UIA 雙模、純文字自動降級、高風險二次確認）
│   ├── server.py           # 僅監聽 127.0.0.1 的 FastAPI 後端、WebSocket 與版本更新檢查 API
│   ├── security.py         # Windows DPAPI 憑證加密、日誌遮罩、資產白名單防路徑穿越
│   ├── config.py           # Pydantic 設定結構驗證與原子寫入備份
│   ├── memory.py           # SQLite FTS5 檢索式長期記憶、角色人設與每日日記
│   ├── ai_service.py       # Gemini 3.8 / DeepSeek V4 / OpenAI GPT-6 / OpenRouter / 本地 Ollama 統一介面
│   ├── vision.py           # 記憶體隱身截圖（WDA_EXCLUDEFROMCAPTURE，絕不落盤）
│   ├── stt_service.py      # Google 語音辨識 ＋ 離線 faster-whisper
│   ├── tts_service.py      # Fish Audio / 矽基流動 / MiniMax WebSocket 串流 ＋ GPT-SoVITS
│   └── watch_companion.py  # 陪看／陪玩主動螢幕變化感知
├── frontend/               # Three.js MMD / VRM / GLB 雙 Pass 舞台渲染、4 語系 i18n、Apple HIG / 經典主題 UI
├── requirements.txt        # 精簡執行期依賴（含輕量 comtypes 供 Windows UIA 使用）
└── build_exe.py            # 隔離虛擬環境 PyInstaller 打包與禁用套件稽核腳本
```

---

## 安全性、隱私與免責說明

1. **憑證安全**：所有 API Key 均透過 Windows DPAPI（`CryptProtectData`）加密儲存於 `data/secrets.vault`，不寫入明文程式碼或日誌。
2. **隱私保護**：螢幕截圖僅於記憶體即時壓縮傳送，絕不存檔；電腦操控強制遮罩密碼欄與密碼管理器，且嚴禁點擊助理自身視窗。
3. **AI 電腦操控免責聲明**：電腦操控功能預設關閉，須由使用者手動確認免責聲明後方可啟用；任何因自動化操作衍生之硬體、系統或資料損失，本專案概不負責。
4. **素材授權**：公開版僅內建原創 3D 示範角色 Lumi 與明確 `CC-BY 4.0` 授權 3D 舞台；使用者自行匯入之第三方 PMX / VMD / 語音檔案請遵守原素材授權規範。
