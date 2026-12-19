# Hanser 桌面角色助理 (Hanser Desktop Character Assistant)

Windows 3D MMD 桌面角色夥伴，結合透明桌面置頂穿透、即時滑鼠虛化挖空、雲端 AI 對話與視覺分析、繁體中文語音輸入、Hanser GPT-SoVITS 語音合成與嘴型同步、長期記憶管理與模型管理。

---

## 為什麼需要 `.exe`？（瀏覽器模式 vs 桌面 `.exe` 模式）

| 功能 | 桌面 `.exe` 模式（推薦） | 瀏覽器模式 (`--browser`) |
| --- | :---: | :---: |
| 3D MMD 角色顯示、鏡頭控制、4 套服裝切換 | ✅ | ✅ |
| AI 聊天、情緒動作、嘴型同步、待機語音 | ✅ | ✅ |
| 語音輸入、遠端／本機 GPT-SoVITS 語音輸出 | ✅ | ✅ |
| 設定、人設與長期記憶、版本與模型管理 | ✅ | ✅ |
| **透明背景直接浮在 Windows 桌面上（無邊框置頂）** | ✅ | ❌（受瀏覽器沙盒限制） |
| **F1 桌面滑鼠穿透（且輸入框仍可正常點擊打字）** | ✅ | ❌ |
| **F3 滑鼠局部挖空透出後方真實桌面** | ✅ | 僅透出網頁背景 |
| **全域快捷鍵 F1 / F2 / F3（他視窗前景也有效）** | ✅ | 僅分頁聚焦時有效 |

因此本專案同時支援兩種啟動方式：**日常使用直接執行 `HanserAssistant.exe` 享受完整桌面夥伴體驗**，同時也保留 `--browser` 瀏覽器開啟選項。

---

## 快速啟動

### 1. 直接執行已打包的 Windows 程式（推薦，零黑框）
- 直接雙擊根目錄的 **`Hanser桌面助理.exe`**（或 `dist\HanserAssistant\HanserAssistant.exe`），純 Windows GUI 啟動、完全不會彈出 CMD 黑框。
- 系統匣（右下角）會有粉色 `H` 圖示，可右鍵快速切換模式、截圖分析、開瀏覽器或結束程式。

### 2. 瀏覽器模式啟動
- 雙擊 `run_browser.bat`，或於終端機執行：
  ```powershell
  python -m app.main --browser
  ```
- 或於桌面版工具列點擊 `🌐` 圖示，即可同時在系統瀏覽器中開啟介面。

### 3. 開發環境啟動與重新打包 `.exe`
```powershell
python -m app.main          # 啟動桌面視窗版
python -m app.main --browser # 啟動瀏覽器版
python build_exe.py         # 重新打包 dist\HanserAssistant\HanserAssistant.exe
python -m unittest discover -s tests -v  # 執行自動化測試
```

---

## 快捷鍵一覽

| 快捷鍵 | 作用範圍 | 功能 |
| --- | --- | --- |
| `F1` | 全域 | 切換「桌面鎖定置頂穿透模式」與「一般視窗模式」 |
| `F2` | 全域 | 擷取目前螢幕畫面並交由 AI 視覺分析 |
| `F3` | 全域 | 開啟／關閉滑鼠圓形局部虛化挖空效果 |
| `F4` | 全域 | 切換「極簡純角色模式」（隱藏介面／隨時呼出並聚焦輸入框） |
| `Ctrl + 點擊` | 角色身上 | 摸頭（害羞／開心反應）或戳身體（小吐槽反應）並觸發語音 |
| `G` | 一般視窗模式 | 開啟／關閉滑鼠虛化挖空效果（非輸入框聚焦時） |
| `Enter` | 聊天輸入框 | 傳送訊息（`Shift+Enter` 換行，訊息含 `+截圖` 可附帶截圖） |

---

## 功能模組與架構

```text
ai hanser/
├── pmx/                  # 原有 4 套 PMX 角色模型（保留原始授權，不打包進二進位）
├── action/               # 原有 6 個 VMD 情緒與待機動作
├── idle_voices/          # 原有 10 段 Hanser 待機語音 (.wav)
├── voice/                # GPT-SoVITS 參考音檔 (ref.wav, wake up.wav)
├── app/
│   ├── main.py           # 啟動入口（桌面 PyQt6 模式 / --browser 模式）
│   ├── desktop_window.py # PyQt6 透明置頂視窗、Win32 選擇性滑鼠穿透、全域 F1/F2/F3、系統匣
│   ├── win32_helper.py   # Win32 API (WS_EX_TRANSPARENT / RegisterHotKey)
│   ├── server.py         # 僅綁定 127.0.0.1 的 FastAPI 後端與白名單靜態資源服務
│   ├── security.py       # Windows DPAPI 憑證加密保存、Log 敏感資訊遮罩、路徑穿越防護
│   ├── config.py         # Pydantic 設定驗證、原子寫入備份、三種功能版本方案
│   ├── memory.py         # 角色人設、短期對話、長期事實記憶、安全摘要壓縮
│   ├── ai_service.py     # Gemini / DeepSeek / OpenAI / 自訂端點 + 情緒標籤解析
│   ├── vision.py         # 記憶體即時截圖縮放壓縮（絕不寫入硬碟或日誌）
│   ├── stt_service.py    # Google 繁中語音辨識（優先）+ 離線 faster-whisper
│   ├── tts_service.py    # 遠端 GPT-SoVITS 優先、失敗自動備援本機 GPT-SoVITS
│   └── model_manager.py  # 版本切換、素材檢查、Whisper 離線模型下載／驗證／依賴檢查移除
├── frontend/
│   ├── index.html        # 主介面、歷史抽屜、視覺確認對話框、設定中心
│   ├── css/style.css     # 一般模式與透明桌面模式樣式
│   ├── js/mmd_stage.js   # Three.js MMDLoader、4x MSAA 虛化挖空 Shader、VMD 融合、嘴型同步
│   ├── js/audio_engine.js# 單聲道順序語音佇列（防重疊）+ Web Audio 即時 RMS 嘴型分析
│   ├── js/voice_input.js # 麥克風錄音（瀏覽器 MediaRecorder + Windows PyAudio 備援）
│   ├── js/settings_ui.js # 完整分頁設定、人設記憶管理、版本與模型管理介面
│   ├── js/desktop_bridge.js # 互動區域回報（確保穿透模式下輸入框仍可正常點擊）
│   └── vendor/three/     # 離線封裝 Three.js r168 MMD 模組（無 CDN 依賴）
├── data/                 # 執行期使用者設定、DPAPI 加密憑證、記憶與日誌（請勿提交至公開倉庫）
├── tests/test_core.py    # 自動化單元與 API 整合測試
└── build_exe.py          # PyInstaller Windows .exe 打包腳本
```

---

## 安全性與素材授權說明

1. **憑證安全**：所有 API Key（Gemini / DeepSeek / OpenAI / 自訂 / 遠端 TTS Token）皆透過 Windows DPAPI（`CryptProtectData`）加密儲存於 `data/secrets.vault`，絕不以明文寫入程式碼或日誌。
2. **隱私保護**：螢幕截圖僅於記憶體即時縮放為 JPEG 傳送，絕不額外存檔或寫入 Log；傳送前皆會明確標示目標 AI 服務，並可在設定中開啟「傳送前二次確認」。
3. **本機網路邊界**：後端伺服器僅監聽 `127.0.0.1`，且僅允許白名單路徑存取角色素材，防止任意檔案讀取。
4. **角色資產授權**：`pmx/` 與 `voice/` 內模型及音檔均保留原始授權與 `readme` 檔案，打包 `.exe` 時不將受版權保護之資產嵌入執行檔，請勿擅自二次散布角色素材。
