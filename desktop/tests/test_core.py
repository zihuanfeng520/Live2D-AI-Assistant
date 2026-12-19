"""Automated verification suite for Hanser Desktop Character Assistant."""
from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote

# Ensure project root is importable
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import httpx

from app.ai_service import parse_ai_response
from app.config import ConfigManager
from app.memory import MemoryManager
from app.model_manager import ModelManager
from app.security import SecretVault, redact_text, resolve_safe_asset
from app.server import AppState, create_app
from app.tts_service import split_tts_segments
from app.vision import capture_desktop_screenshot, encode_image_for_vision
from PIL import Image


class TestSecurityAndStorage(unittest.TestCase):
    def test_dpapi_vault_encrypts_secrets_at_rest(self):
        with tempfile.TemporaryDirectory() as td:
            vpath = Path(td) / "secrets.vault"
            vault = SecretVault(vpath)
            secret_val = "AIza" + "SyTestSecretKey1234567890ABCD"
            vault.set("gemini_api_key", secret_val)

            raw_bytes = vpath.read_bytes()
            self.assertNotIn(secret_val.encode("utf-8"), raw_bytes)

            vault2 = SecretVault(vpath)
            self.assertEqual(vault2.get("gemini_api_key"), secret_val)
            masked = vault2.masked_status()["gemini_api_key"]
            self.assertTrue(masked["configured"])
            self.assertNotEqual(masked["preview"], secret_val)

    def test_log_redaction(self):
        fake_gem = "AIza" + "Sy1234567890abcdefghijk"
        s = f"Error calling {fake_gem} with Bearer secretTokenXYZ and data:image/jpeg;base64," + "A" * 100
        redacted = redact_text(s)
        self.assertNotIn(fake_gem[:16], redacted)
        self.assertNotIn("secretTokenXYZ", redacted)
        self.assertNotIn("A" * 80, redacted)

    def test_safe_asset_allowlist_blocks_traversal(self):
        self.assertIsNotNone(resolve_safe_asset("pmx", "hanserdress/hanser.pmx"))
        self.assertIsNotNone(resolve_safe_asset("pmx", r"hansernormal\tex\face.png"))
        self.assertIsNotNone(resolve_safe_asset("pmx", "hansertan/tex/毛球.png"))
        self.assertIsNotNone(resolve_safe_asset("action", "idle.vmd"))
        self.assertIsNone(resolve_safe_asset("pmx", "../../app/server.py"))
        self.assertIsNone(resolve_safe_asset("app", "server.py"))
        self.assertIsNone(resolve_safe_asset("pmx", "hanserdress/readme.txt"))


class TestConfigAndMemory(unittest.TestCase):
    def test_config_persistence_and_editions(self):
        with tempfile.TemporaryDirectory() as td:
            mgr = ConfigManager(Path(td) / "settings.json")
            self.assertEqual(mgr.config.edition, "cloud-voice")
            self.assertEqual(mgr.config.tts.mode, "fish_audio")

            mgr.apply_edition("desktop-text")
            self.assertFalse(mgr.config.stt.enabled)
            self.assertEqual(mgr.config.tts.mode, "off")

            mgr.apply_edition("full-local")
            self.assertTrue(mgr.config.stt.enabled)
            self.assertEqual(mgr.config.stt.engine, "faster-whisper")
            self.assertEqual(mgr.config.tts.mode, "local_only")

            mgr.update({"ghost": {"enabled": True, "radius": 120}})
            mgr2 = ConfigManager(Path(td) / "settings.json")
            self.assertTrue(mgr2.config.ghost.enabled)
            self.assertEqual(mgr2.config.ghost.radius, 120)

    def test_memory_crud_and_compaction(self):
        with tempfile.TemporaryDirectory() as td:
            mm = MemoryManager(Path(td) / "memory.json")
            mm.update_persona({"user_nickname": "測試毛怪"})
            f1 = mm.add_fact("喜歡喝無糖紅茶", "preference")
            mm.add_fact("喜歡喝無糖紅茶", "preference")  # dedup
            self.assertEqual(len(mm.data.long_term_facts), 1)

            for i in range(10):
                mm.add_message("user", f"訊息 {i}")
                mm.add_message("assistant", f"回覆 {i}", emotion="confident")

            mm.apply_compaction("聊了很多開心的日常", ["住在新竹"], keep_recent_messages=6)
            self.assertEqual(len(mm.data.short_term), 6)
            self.assertEqual(len(mm.data.summaries), 1)
            self.assertEqual(len(mm.data.long_term_facts), 2)

            prompt = mm.build_system_prompt(True)
            self.assertIn("測試毛怪", prompt)
            self.assertIn("喜歡喝無糖紅茶", prompt)
            self.assertIn("聊了很多開心的日常", prompt)
            self.assertTrue(mm.delete_fact(f1.id))


class TestAIAndTTSAndVision(unittest.TestCase):
    def test_emotion_and_memory_tag_parsing(self):
        raw = "[emotion:shy] 哎呀，別一直誇我啦，我會害羞的喔～ [remember:使用者喜歡聽我唱歌]"
        text, emotion, facts = parse_ai_response(raw)
        self.assertEqual(emotion, "shy")
        self.assertEqual(facts, ["使用者喜歡聽我唱歌"])
        self.assertNotIn("[emotion", text)
        self.assertNotIn("[remember", text)

    def test_tts_sentence_splitting(self):
        segs = split_tts_segments("嘿嘿，毛怪今天過得怎麼樣呀？記得要多喝水喔！不要一直熬夜打電動啦。")
        self.assertGreaterEqual(len(segs), 1)
        self.assertTrue(all(len(s) <= 48 for s in segs))

    def test_in_memory_screenshot(self):
        # Always test in-memory downscaling & JPEG encoding deterministically
        sample = Image.new("RGB", (1920, 1080), color=(255, 111, 165))
        shot = encode_image_for_vision(sample, max_width=640, jpeg_quality=70)
        self.assertGreater(shot.byte_size, 500)
        self.assertEqual(shot.width, 640)
        self.assertEqual(shot.height, 360)
        self.assertTrue(shot.jpeg_bytes.startswith(b"\xff\xd8"))

        # Also exercise live desktop grab if active desktop session allows it
        try:
            live = capture_desktop_screenshot(max_width=640, jpeg_quality=70)
            self.assertLessEqual(live.width, 640)
            self.assertTrue(live.jpeg_bytes.startswith(b"\xff\xd8"))
        except RuntimeError:
            pass


class TestAssetsAndFastAPIServer(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["HANSER_DATA_DIR"] = self.tmp.name
        self.state = AppState()
        self.app = create_app(self.state)

    def tearDown(self):
        os.environ.pop("HANSER_DATA_DIR", None)
        self.tmp.cleanup()

    def _req(self, method: str, path: str, **kwargs):
        async def _go():
            transport = httpx.ASGITransport(app=self.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
                return await client.request(method, path, **kwargs)
        return asyncio.run(_go())

    def test_bootstrap_and_assets_discovered(self):
        r = self._req("GET", "/api/bootstrap")
        self.assertEqual(r.status_code, 200)
        data = r.json()
        self.assertGreaterEqual(len(data["pmx_models"]), 4)
        self.assertEqual(len(data["vmd_motions"]), 10)
        self.assertEqual(len(data["idle_voices"]), 10)

    def test_asset_routes_and_security(self):
        r1 = self._req("GET", "/assets/pmx/hanserdress/hanser.pmx")
        self.assertEqual(r1.status_code, 200)
        self.assertTrue(r1.content.startswith(b"PMX "))

        r2 = self._req("GET", f"/assets/pmx/hansertan/tex/{quote('毛球.png')}")
        self.assertEqual(r2.status_code, 200)

        r3 = self._req("GET", "/assets/action/idle.vmd")
        self.assertEqual(r3.status_code, 200)

        # Must block internal python files and traversal
        self.assertIn(self._req("GET", "/app/server.py").status_code, (403, 404))
        self.assertIn(self._req("GET", "/assets/pmx/../../app/server.py").status_code, (403, 404))

    def test_frontend_and_vendor_served(self):
        r_idx = self._req("GET", "/")
        self.assertEqual(r_idx.status_code, 200)
        self.assertIn("Hanser 桌面角色助理", r_idx.text)

        r_three = self._req("GET", "/vendor/three/build/three.module.js")
        self.assertEqual(r_three.status_code, 200)

        r_mmd = self._req("GET", "/vendor/three/examples/jsm/loaders/MMDLoader.js")
        self.assertEqual(r_mmd.status_code, 200)

        r_icons_js = self._req("GET", "/js/icons.js")
        self.assertEqual(r_icons_js.status_code, 200)
        r_icon_svg = self._req("GET", "/icons/pin.svg")
        self.assertEqual(r_icon_svg.status_code, 200)
        self.assertIn("image/svg+xml", r_icon_svg.headers.get("content-type", ""))

    def test_streaming_chat_sse_and_minimal_mode(self):
        # Mock streaming chunks returning emotion + 2 sentences + remember tag
        async def fake_stream(cfg, system_prompt, history, user_text, screenshot=None):
            for ch in ["[emotion:confident] ", "嘿嘿，第一句話先說出來！", "第二句接著講完喔。", " [remember:測試記憶]"]:
                yield ch

        self.state.ai_service.chat_stream = fake_stream
        r = self._req("POST", "/api/chat/stream", json={"message": "你好呀"})
        self.assertEqual(r.status_code, 200)
        body = r.text
        self.assertIn("event: emotion", body)
        self.assertIn('"confident"', body)
        self.assertIn("event: sentence", body)
        self.assertIn("嘿嘿，第一句話先說出來！", body)
        self.assertIn("event: done", body)
        self.assertEqual(len(self.state.memory_mgr.data.long_term_facts), 1)

        # Toggle minimal pure-character mode
        rm = self._req("POST", "/api/desktop/toggle-minimal")
        self.assertEqual(rm.status_code, 200)
        self.assertTrue(rm.json()["minimal_mode"])

    def test_config_secrets_memory_and_vision_confirm_api(self):
        # Update config + enable vision confirmation
        r_cfg = self._req("PATCH", "/api/config", json={"vision": {"confirm_before_send": True}})
        self.assertEqual(r_cfg.status_code, 200)
        self.assertTrue(r_cfg.json()["config"]["vision"]["confirm_before_send"])

        # Vision +截圖 returns confirmation disclosure before calling cloud API
        r_chat = self._req("POST", "/api/chat", json={"message": "看看這是什麼 +截圖"})
        self.assertEqual(r_chat.status_code, 200)
        body = r_chat.json()
        self.assertTrue(body.get("requires_vision_confirmation"))
        self.assertIn("Gemini", body["notice"])

        # Save encrypted secret via DPAPI endpoint
        r_sec = self._req("POST", "/api/secrets", json={"deepseek_api_key": "sk-test999888777666"})
        self.assertEqual(r_sec.status_code, 200)
        self.assertTrue(r_sec.json()["secrets"]["deepseek_api_key"]["configured"])

        # Memory fact add & delete
        r_add = self._req("POST", "/api/memory/facts", json={"content": "喜歡聽 Hanser 唱歌", "category": "preference"})
        self.assertEqual(r_add.status_code, 200)
        fid = r_add.json()["fact"]["id"]
        r_del = self._req("DELETE", f"/api/memory/facts/{fid}")
        self.assertEqual(r_del.status_code, 200)

        # Mute mode skips TTS synthesis completely (both remote & local)
        r_mute = self._req("PATCH", "/api/config", json={"tts": {"muted": True}})
        self.assertEqual(r_mute.status_code, 200)
        self.assertTrue(r_mute.json()["config"]["tts"]["muted"])
        r_tts = self._req("POST", "/api/tts/synthesize", json={"text": "測試靜音"})
        self.assertEqual(r_tts.status_code, 409)

    def test_model_manager_verify_and_protect(self):
        mm = ModelManager()
        inv = mm.get_inventory(self.state.config_mgr.config)
        self.assertGreaterEqual(len(inv["pmx_models"]), 4)
        r_ver = self._req("POST", "/api/models/verify", json={"model_id": "hanserdress"})
        self.assertEqual(r_ver.status_code, 200)
        self.assertTrue(r_ver.json()["ok"])

        # Licensed PMX model cannot be removed
        r_rem = self._req("POST", "/api/models/remove", json={"model_id": "hanserdress", "force": True})
        self.assertEqual(r_rem.status_code, 400)

    def test_cloud_tts_providers_and_open_url(self):
        from unittest.mock import AsyncMock, MagicMock, patch
        from app.tts_service import TTSService

        # 1. Encrypted secrets accept all 3 new TTS keys
        r_sec = self._req(
            "POST",
            "/api/secrets",
            json={
                "fish_api_key": "fish-test-secret-1234",
                "siliconflow_api_key": "sk-sf-test-5678",
                "minimax_api_key": "mm-test-key-9999",
            },
        )
        self.assertEqual(r_sec.status_code, 200)
        sec_status = r_sec.json()["secrets"]
        self.assertTrue(sec_status["fish_api_key"]["configured"])
        self.assertTrue(sec_status["siliconflow_api_key"]["configured"])
        self.assertTrue(sec_status["minimax_api_key"]["configured"])

        # 2. Mocked HTTP verification for Fish Audio, SiliconFlow, and MiniMax
        fake_mp3 = b"ID3" + (b"\xaa" * 256)
        tts_svc = self.state.tts_service

        # Fish Audio
        self._req(
            "PATCH",
            "/api/config",
            json={"tts": {"mode": "fish_audio", "fish_model": "s3-pro-free", "fish_reference_id": "ref-abc"}},
        )
        fish_resp = MagicMock(status_code=200, content=fake_mp3, headers={"content-type": "audio/mpeg"}, text="")
        mock_client = MagicMock()
        mock_client.__aenter__ = AsyncMock(return_value=mock_client)
        mock_client.__aexit__ = AsyncMock(return_value=False)
        mock_client.post = AsyncMock(return_value=fish_resp)
        with patch("app.tts_service.httpx.AsyncClient", return_value=mock_client):
            res_fish = asyncio.run(tts_svc.synthesize(self.state.config_mgr.config, "早安呀"))
        self.assertEqual(res_fish.source, "fish_audio")
        self.assertEqual(res_fish.audio_bytes, fake_mp3)
        call_kwargs = mock_client.post.call_args.kwargs
        self.assertEqual(call_kwargs["headers"]["model"], "s3-pro-free")
        self.assertEqual(call_kwargs["json"]["reference_id"], "ref-abc")

        # SiliconFlow CosyVoice 2
        self._req(
            "PATCH",
            "/api/config",
            json={"tts": {"mode": "siliconflow", "siliconflow_voice": "speech:hanser:123"}},
        )
        mock_client.post = AsyncMock(return_value=fish_resp)
        with patch("app.tts_service.httpx.AsyncClient", return_value=mock_client):
            res_sf = asyncio.run(tts_svc.synthesize(self.state.config_mgr.config, "測試矽基流動"))
        self.assertEqual(res_sf.source, "siliconflow")
        self.assertEqual(mock_client.post.call_args.kwargs["json"]["voice"], "speech:hanser:123")

        # MiniMax T2A v2 (hex-encoded MP3 payload)
        self._req(
            "PATCH",
            "/api/config",
            json={"tts": {"mode": "minimax", "minimax_group_id": "grp-42", "minimax_voice_id": "hanser_voice_1"}},
        )
        mm_resp = MagicMock(
            status_code=200,
            headers={"content-type": "application/json"},
            json=MagicMock(return_value={"base_resp": {"status_code": 0, "status_msg": "success"}, "data": {"audio": fake_mp3.hex()}}),
            text="",
        )
        mock_client.post = AsyncMock(return_value=mm_resp)
        with patch("app.tts_service.httpx.AsyncClient", return_value=mock_client):
            res_mm = asyncio.run(tts_svc.synthesize(self.state.config_mgr.config, "測試海螺"))
        self.assertEqual(res_mm.source, "minimax")
        self.assertEqual(res_mm.audio_bytes, fake_mp3)
        self.assertEqual(mock_client.post.call_args.kwargs["params"], {"GroupId": "grp-42"})

        # 3. External URL opener allowlist check
        r_bad = self._req("POST", "/api/desktop/open-url", json={"url": "https://evil.example.com/phish"})
        self.assertEqual(r_bad.status_code, 400)
        with patch("app.server.webbrowser.open") as mock_open:
            r_ok = self._req("POST", "/api/desktop/open-url", json={"url": "https://fish.audio/zh-CN/"})
            self.assertEqual(r_ok.status_code, 200)
            mock_open.assert_called_once_with("https://fish.audio/zh-CN/")


        # 4. Cloud-voice edition switches cleanly & preserves already-selected cloud provider
        r_ed1 = self._req("POST", "/api/config/edition", json={"edition": "cloud-voice"})
        self.assertEqual(r_ed1.status_code, 200)
        # Currently minimax was selected above -> cloud-voice MUST preserve minimax!
        self.assertEqual(r_ed1.json()["config"]["tts"]["mode"], "minimax")
        self.assertTrue(r_ed1.json()["config"]["tts"]["enabled"])

        # From desktop-text (off) -> cloud-voice defaults to fish_audio
        self._req("POST", "/api/config/edition", json={"edition": "desktop-text"})
        r_ed2 = self._req("POST", "/api/config/edition", json={"edition": "cloud-voice"})
        self.assertEqual(r_ed2.status_code, 200)
        self.assertEqual(r_ed2.json()["config"]["tts"]["mode"], "fish_audio")

        # 5. Portable webcache dir stays inside data/webcache
        from app.paths import get_data_dir, get_webcache_dir
        wc = get_webcache_dir()
        self.assertTrue(str(wc).startswith(str(get_data_dir())))

    def test_custom_hotkeys_and_ws_tts_bridges(self):
        import json
        import msgpack
        from unittest.mock import AsyncMock, MagicMock, patch
        from app.win32_helper import MOD_ALT, MOD_CONTROL, MOD_SHIFT, parse_hotkey_string

        # 1. Hotkey parser covers F-keys, Space, and multi-modifier combos
        self.assertEqual(parse_hotkey_string("F1"), (0, 0x70))
        self.assertEqual(parse_hotkey_string("Alt+Space"), (MOD_ALT, 0x20))
        self.assertEqual(parse_hotkey_string("Ctrl+Shift+H"), (MOD_CONTROL | MOD_SHIFT, ord("H")))
        self.assertIsNone(parse_hotkey_string(""))

        # 2. Hotkeys & onboarding flag persist via /api/config
        r_hk = self._req(
            "PATCH",
            "/api/config",
            json={
                "hotkeys": {"toggle_mode": "Alt+1", "toggle_minimal": "Alt+Space"},
                "system": {"onboarding_completed": True},
            },
        )
        self.assertEqual(r_hk.status_code, 200)
        self.assertEqual(r_hk.json()["config"]["hotkeys"]["toggle_minimal"], "Alt+Space")
        self.assertTrue(r_hk.json()["config"]["system"]["onboarding_completed"])

        # 3. Fish Audio WebSocket MessagePack bridge -> forwards raw PCM binary frames
        self._req("POST", "/api/secrets", json={"fish_api_key": "fish-ws-key", "minimax_api_key": "mm-ws-key"})
        self._req("PATCH", "/api/config", json={"tts": {"mode": "fish_audio", "ws_streaming": True, "fish_reference_id": "ref1"}})

        pcm_sample = b"\x01\x02\x03\x04" * 64
        client_in = [json.dumps({"type": "text", "text": "你好呀"}), json.dumps({"type": "finish"})]
        client_json_out = []
        client_bytes_out = []

        fake_client = MagicMock()
        fake_client.receive_text = AsyncMock(side_effect=client_in)
        fake_client.send_json = AsyncMock(side_effect=lambda d: client_json_out.append(d))
        fake_client.send_bytes = AsyncMock(side_effect=lambda b: client_bytes_out.append(b))

        fish_frames = [
            msgpack.packb({"event": "audio", "audio": pcm_sample}),
            msgpack.packb({"event": "finish", "reason": "stop"}),
        ]
        fish_sent = []

        class _FakeFishWS:
            async def __aenter__(self): return self
            async def __aexit__(self, *a): return False
            async def send(self, data): fish_sent.append(msgpack.unpackb(data, raw=False))
            def __aiter__(self): return self
            async def __anext__(self):
                if not fish_frames:
                    raise StopAsyncIteration
                return fish_frames.pop(0)

        with patch("websockets.connect", return_value=_FakeFishWS()):
            asyncio.run(self.state.tts_service.stream_websocket_bridge(self.state.config_mgr.config, fake_client))

        self.assertEqual(client_json_out[0]["type"], "ready")
        self.assertEqual(client_json_out[-1]["type"], "done")
        self.assertEqual(client_bytes_out, [pcm_sample])
        self.assertEqual([m["event"] for m in fish_sent], ["start", "text", "flush", "stop"])

        # 4. MiniMax WebSocket JSON + Hex PCM bridge -> decodes & forwards raw PCM binary frames
        self._req("PATCH", "/api/config", json={"tts": {"mode": "minimax", "ws_streaming": True, "minimax_voice_id": "female-shaonv"}})
        client_json_out.clear()
        client_bytes_out.clear()
        fake_client.receive_text = AsyncMock(side_effect=[json.dumps({"type": "text", "text": "早安"}), json.dumps({"type": "finish"})])

        mm_handshake = [
            json.dumps({"event": "connected_success", "base_resp": {"status_code": 0}}),
            json.dumps({"event": "task_started", "base_resp": {"status_code": 0}}),
        ]
        mm_stream = [
            json.dumps({"data": {"audio": pcm_sample.hex(), "status": 1}, "base_resp": {"status_code": 0}}),
            json.dumps({"event": "task_finished", "base_resp": {"status_code": 0}}),
        ]
        mm_sent = []

        class _FakeMiniMaxWS:
            async def __aenter__(self): return self
            async def __aexit__(self, *a): return False
            async def recv(self): return mm_handshake.pop(0)
            async def send(self, data): mm_sent.append(json.loads(data))
            def __aiter__(self): return self
            async def __anext__(self):
                if not mm_stream:
                    raise StopAsyncIteration
                return mm_stream.pop(0)

        with patch("websockets.connect", return_value=_FakeMiniMaxWS()):
            asyncio.run(self.state.tts_service.stream_websocket_bridge(self.state.config_mgr.config, fake_client))

        self.assertEqual(client_json_out[0]["type"], "ready")
        self.assertEqual(client_json_out[0]["sample_rate"], 32000)
        self.assertEqual(client_json_out[-1]["type"], "done")
        self.assertEqual(client_bytes_out, [pcm_sample])
        self.assertEqual([m["event"] for m in mm_sent], ["task_start", "task_continue", "task_finish"])

    def test_local_sovits_auto_weight_discovery_and_loading(self):
        from unittest.mock import AsyncMock, MagicMock, patch
        from app.local_sovits import discover_hansers_weights, resolve_hf_endpoint

        # 1. Auto-discovers hanser.ckpt & hanser.pth placed in project root!
        w = discover_hansers_weights(self.state.config_mgr.config)
        self.assertIsNotNone(w["gpt"])
        self.assertIsNotNone(w["sovits"])
        self.assertEqual(w["gpt"].name.lower(), "hanser.ckpt")
        self.assertEqual(w["sovits"].name.lower(), "hanser.pth")

        # 2. /api/sovits/status reports weights ready & installed=False (not bundled)
        r_st = self._req("GET", "/api/sovits/status")
        self.assertEqual(r_st.status_code, 200)
        st_json = r_st.json()
        self.assertTrue(st_json["weights"]["gpt_found"])
        self.assertTrue(st_json["weights"]["sovits_found"])
        self.assertTrue(st_json["weights"]["ref_found"])

        # 3. Mirror resolver returns China mirror vs official HuggingFace cleanly
        cn_ep, _ = asyncio.run(resolve_hf_endpoint("cn_mirror"))
        off_ep, _ = asyncio.run(resolve_hf_endpoint("official"))
        self.assertEqual(cn_ep, "https://hf-mirror.com")
        self.assertEqual(off_ep, "https://huggingface.co")

        # 4. Auto weight loader calls /set_gpt_weights and /set_sovits_weights with full paths
        called_urls = []

        async def fake_get(url, params=None):
            called_urls.append((url, params))
            return MagicMock(status_code=200, text="success")

        mock_client = MagicMock()
        mock_client.__aenter__ = AsyncMock(return_value=mock_client)
        mock_client.__aexit__ = AsyncMock(return_value=False)
        mock_client.get = AsyncMock(side_effect=fake_get)
        with patch("app.local_sovits.httpx.AsyncClient", return_value=mock_client):
            res = asyncio.run(
                self.state.local_sovits_mgr.ensure_weights_loaded(
                    self.state.config_mgr.config, "http://127.0.0.1:9880", force=True
                )
            )
        self.assertTrue(res["loaded"])
        self.assertEqual(len(called_urls), 2)
        self.assertTrue(called_urls[0][0].endswith("/set_gpt_weights"))
        self.assertTrue(called_urls[0][1]["weights_path"].lower().endswith("hanser.ckpt"))
        self.assertTrue(called_urls[1][0].endswith("/set_sovits_weights"))
        self.assertTrue(called_urls[1][1]["weights_path"].lower().endswith("hanser.pth"))

    def test_character_cards_unified_switching(self):
        # 1. Lists built-in Hanser and auto-discovered Silver Wolf cards
        r = self._req("GET", "/api/characters")
        self.assertEqual(r.status_code, 200)
        cards = r.json()["cards"]
        ids = [c["id"] for c in cards]
        self.assertIn("hanser", ids)
        self.assertIn("silver_wolf", ids)

        # 2. Switch to Silver Wolf -> model, persona, nickname & idle voices all switch atomically
        r_sw = self._req("POST", "/api/characters/activate", json={"card_id": "silver_wolf"})
        self.assertEqual(r_sw.status_code, 200)
        sw_data = r_sw.json()
        self.assertEqual(sw_data["active_character_id"], "silver_wolf")
        self.assertIn(sw_data["config"]["character"]["model_id"], ("wolf999", "wolf"))
        self.assertEqual(sw_data["persona"]["name"], "銀狼")
        self.assertEqual(sw_data["persona"]["user_nickname"], "開拓者")
        # Silver Wolf does not inherit Hanser's idle voices
        self.assertEqual(sw_data["idle_voices"], [])

        # 3. Switch back to Hanser -> restores Hanser persona & 10 idle voices
        r_h = self._req("POST", "/api/characters/activate", json={"card_id": "hanser"})
        self.assertEqual(r_h.status_code, 200)
        h_data = r_h.json()
        self.assertEqual(h_data["persona"]["name"], "Hanser")
        self.assertEqual(h_data["persona"]["user_nickname"], "毛怪")
        self.assertGreaterEqual(len(h_data["idle_voices"]), 10)

    def test_sqlite_fts5_memory_search_and_daily_journal(self):
        # Seed diverse long-term facts
        for text in [
            "使用者最喜歡吃濃厚豚骨拉麵加溏心蛋",
            "使用者平常喜歡玩星穹鐵道和 Apex Legends",
            "使用者的貓咪叫做布丁，是橘貓",
            "使用者習慣凌晨寫 Python 程式碼",
        ]:
            self.assertEqual(self._req("POST", "/api/memory/facts", json={"content": text}).status_code, 200)

        # FTS5 CJK bigram search accurately retrieves the matching fact
        r_search = self._req("GET", "/api/memory/search", params={"q": "我最愛吃的拉麵"})
        self.assertEqual(r_search.status_code, 200)
        hits = r_search.json()["results"]
        self.assertTrue(any("豚骨拉麵" in h["content"] for h in hits))

        # Generate daily journal (deterministic fallback works even without API key)
        r_gen = self._req("POST", "/api/memory/journal/generate")
        self.assertEqual(r_gen.status_code, 200)
        journal = r_gen.json()["journal"]
        self.assertTrue(journal["title"])
        self.assertTrue(journal["content"])

        r_list = self._req("GET", "/api/memory/journal")
        self.assertEqual(r_list.status_code, 200)
        self.assertEqual(len(r_list.json()["journals"]), 1)

        r_del = self._req("DELETE", f"/api/memory/journal/{journal['id']}")
        self.assertEqual(r_del.status_code, 200)

    def test_watch_companion_diff_and_toggle(self):
        from PIL import Image
        from app.vision import compute_signature_diff, compute_thumbnail_signature, encode_image_for_vision

        img_a = encode_image_for_vision(Image.new("RGB", (320, 180), (20, 20, 40)))
        img_b = encode_image_for_vision(Image.new("RGB", (320, 180), (20, 20, 40)))
        img_c = encode_image_for_vision(Image.new("RGB", (320, 180), (240, 180, 120)))

        sig_a = compute_thumbnail_signature(img_a.jpeg_bytes)
        sig_b = compute_thumbnail_signature(img_b.jpeg_bytes)
        sig_c = compute_thumbnail_signature(img_c.jpeg_bytes)
        self.assertLess(compute_signature_diff(sig_a, sig_b), 0.01)
        self.assertGreater(compute_signature_diff(sig_a, sig_c), 0.4)

        # Watch mode defaults OFF and toggles cleanly
        st0 = self._req("GET", "/api/vision/watch/status").json()
        self.assertFalse(st0["enabled"])
        t1 = self._req("POST", "/api/vision/watch/toggle").json()
        self.assertTrue(t1["enabled"])
        t2 = self._req("POST", "/api/vision/watch/toggle").json()
        self.assertFalse(t2["enabled"])

    def test_dance_manager_import_and_chat_tag(self):
        from app.ai_service import extract_dance_tag, parse_ai_response

        raw = "[emotion:confident] 好呀，這就跳一段給你看！[dance:builtin_showcase]"
        self.assertEqual(extract_dance_tag(raw), "builtin_showcase")
        cleaned, emotion, _ = parse_ai_response(raw)
        self.assertEqual(emotion, "confident")
        self.assertNotIn("[dance:", cleaned)
        self.assertEqual(cleaned, "好呀，這就跳一段給你看！")

        # Built-in showcase routine always listed
        r_list = self._req("GET", "/api/dances")
        self.assertEqual(r_list.status_code, 200)
        self.assertTrue(any(d["id"] == "builtin_showcase" for d in r_list.json()["dances"]))

        # Import a test dance VMD + MP3 and cleanly delete it afterwards
        files = [
            ("files", ("unit_test_dance.vmd", b"Vocaloid Motion Data 0002\x00" + b"\x00" * 64, "application/octet-stream")),
            ("files", ("unit_test_dance.mp3", b"ID3" + b"\x00" * 64, "audio/mpeg")),
        ]
        r_imp = self._req("POST", "/api/dances/import", files=files)
        self.assertEqual(r_imp.status_code, 200)
        did = r_imp.json()["id"]
        self.assertEqual(did, "unit_test_dance")
        self.assertTrue(any(d["id"] == did and d["audio_file"] for d in r_imp.json()["dances"]))

        r_del = self._req("DELETE", f"/api/dances/{did}")
        self.assertEqual(r_del.status_code, 200)

        # Verify camera preset, micro-motion, and hands-free VAD config fields persist cleanly
        r_cfg = self._req(
            "PATCH",
            "/api/config",
            json={
                "character": {"camera_preset": "half", "micro_motion_enabled": True},
                "stt": {"hands_free_enabled": True, "vad_silence_ms": 1200, "barge_in_enabled": True},
            },
        )
        self.assertEqual(r_cfg.status_code, 200)
        cfg = r_cfg.json()["config"]
        self.assertEqual(cfg["character"]["camera_preset"], "half")
        self.assertTrue(cfg["stt"]["hands_free_enabled"])
        self.assertEqual(cfg["stt"]["vad_silence_ms"], 1200)

    def test_vision_staged_freeze_frame_and_capture_timing(self):
        from unittest.mock import patch
        from PIL import Image
        from app.vision import encode_image_for_vision

        # Default capture timing is on_click (immediate freeze-frame)
        cfg0 = self._req("GET", "/api/config").json()["config"]
        self.assertEqual(cfg0["vision"]["capture_timing"], "on_click")

        # Can switch to on_send and back to on_click in Settings
        self.assertEqual(
            self._req("PATCH", "/api/config", json={"vision": {"capture_timing": "on_send"}}).json()["config"]["vision"]["capture_timing"],
            "on_send",
        )
        self.assertEqual(
            self._req("PATCH", "/api/config", json={"vision": {"capture_timing": "on_click"}}).json()["config"]["vision"]["capture_timing"],
            "on_click",
        )

        # Staging captures in RAM and returns thumbnail data URL
        fake_shot = encode_image_for_vision(Image.new("RGB", (640, 360), (90, 140, 220)))
        with patch("app.server.capture_desktop_screenshot", return_value=fake_shot):
            r_stage = self._req("POST", "/api/vision/stage")
        self.assertEqual(r_stage.status_code, 200)
        sd = r_stage.json()
        sid = sd["screenshot_id"]
        self.assertTrue(sd["thumbnail_data_url"].startswith("data:image/jpeg;base64,"))
        self.assertEqual(sd["width"], 640)
        self.assertIn(sid, self.state._staged_screenshots)

        # Unstaging immediately frees it from RAM
        r_del = self._req("DELETE", f"/api/vision/stage/{sid}")
        self.assertEqual(r_del.status_code, 200)
        self.assertTrue(r_del.json()["removed"])
        self.assertNotIn(sid, self.state._staged_screenshots)


if __name__ == "__main__":
    unittest.main(verbosity=2)
