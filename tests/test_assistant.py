"""Tests for Studio Assistant settings: route, template skills, and special memory file."""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

PLUGIN_DIR = Path(__file__).resolve().parent.parent
API_PATH = PLUGIN_DIR / "dashboard" / "plugin_api.py"


def _load_api_module():
    spec = importlib.util.spec_from_file_location("test_ws_assistant_api", API_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["test_ws_assistant_api"] = mod
    spec.loader.exec_module(mod)
    return mod


def _write_settings(home: Path, **settings) -> None:
    home.mkdir(parents=True, exist_ok=True)
    lines = ["plugins:", "  entries:", "    writing-studio:", "      settings:"]
    for key, value in settings.items():
        scalar = ("true" if value else "false") if isinstance(value, bool) else f'"{value}"'
        lines.append(f"        {key}: {scalar}")
    (home / "config.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _skill_md(name: str, description: str, body: str) -> str:
    return f"---\nname: {name}\ndescription: {description}\n---\n\n{body}\n"


class TestStudioAssistant(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "studio.db"
        self.hermes_home = Path(self.tmp.name) / "hermes-home"
        self.hermes_home.mkdir(parents=True, exist_ok=True)
        _write_settings(self.hermes_home, db_path=str(self.db_path))
        os.environ["HERMES_HOME"] = str(self.hermes_home)

        skill_dir = self.hermes_home / "skills" / "writing" / "voice-craft"
        skill_dir.mkdir(parents=True)
        (skill_dir / "SKILL.md").write_text(
            _skill_md("voice-craft", "Write in a crisp, voice-first style.", "VOICE CRAFT BODY: Use short lines and concrete verbs."),
            encoding="utf-8",
        )

        self.api_mod = _load_api_module()
        self.api_mod._STORES.clear()
        self.llm_calls: list[tuple[list[dict], dict]] = []
        self.llm_reply = "Generated paragraph with a clear position."

        def fake_llm(messages, **kwargs):
            self.llm_calls.append((messages, kwargs))
            return self.llm_reply

        self._orig_llm_complete = self.api_mod._llm_complete
        self.api_mod._llm_complete = fake_llm

        app = FastAPI()
        app.include_router(self.api_mod.router, prefix="/api/plugins/writing-studio")
        self.client = TestClient(app)

    def tearDown(self) -> None:
        for storage, _, _ in self.api_mod._STORES.values():
            storage.close()
        self.api_mod._STORES.clear()
        os.environ.pop("HERMES_HOME", None)
        self.tmp.cleanup()

    def _create_doc(self, doc_id: str = "doc_assistant", title: str = "Quarterly Notes") -> None:
        r = self.client.post(
            "/api/plugins/writing-studio/documents", json={"id": doc_id, "title": title}
        )
        self.assertEqual(r.status_code, 200)

    def test_skills_list_includes_bundled_linkedin_and_installed_skill(self) -> None:
        r = self.client.get("/api/plugins/writing-studio/skills")
        self.assertEqual(r.status_code, 200)
        skills = {row["name"]: row for row in r.json()["skills"]}
        self.assertIn("linkedin", skills)
        self.assertEqual(skills["linkedin"]["source"], "bundled")
        self.assertGreater(len(skills["linkedin"]["description"]), 10)
        self.assertIn("voice-craft", skills)
        self.assertEqual(skills["voice-craft"]["source"], "installed")

    def test_default_template_and_memory_file(self) -> None:
        self._create_doc()
        r = self.client.get("/api/plugins/writing-studio/documents/doc_assistant/assistant")
        self.assertEqual(r.status_code, 200)
        assistant = r.json()["assistant"]
        self.assertEqual(assistant["templateSkills"], [])
        self.assertEqual(assistant["coreSkill"], "")
        self.assertTrue(assistant["memory"]["relativePath"].startswith("memories/"))
        self.assertTrue(Path(assistant["memory"]["path"]).is_file())
        self.assertEqual(assistant["memory"]["generatedCount"], 0)
        self.assertTrue(assistant["memory"]["auto"])

    def test_update_route_and_template_persists(self) -> None:
        self._create_doc()
        r = self.client.put(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant",
            json={
                "provider": "opencode-go",
                "model": "gpt-6.2-sol",
                "thinking": "high",
                "templateSkills": ["linkedin", "voice-craft"],
                "coreSkill": "voice-craft",
            },
        )
        self.assertEqual(r.status_code, 200)
        assistant = r.json()["assistant"]
        self.assertEqual(assistant["provider"], "opencode-go")
        self.assertEqual(assistant["model"], "gpt-6.2-sol")
        self.assertEqual(assistant["thinking"], "high")
        self.assertEqual(assistant["templateSkills"], ["linkedin", "voice-craft"])
        self.assertEqual(assistant["coreSkill"], "voice-craft")

        stored = self.client.get("/api/plugins/writing-studio/documents/doc_assistant/assistant").json()["assistant"]
        self.assertEqual(stored["provider"], "opencode-go")
        self.assertEqual(stored["coreSkill"], "voice-craft")

        # Core skill is added to the template when selected without being in the list.
        r2 = self.client.put(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant",
            json={"templateSkills": ["linkedin"], "coreSkill": "voice-craft"},
        )
        self.assertEqual(r2.status_code, 200)
        self.assertIn("voice-craft", r2.json()["assistant"]["templateSkills"])
        self.assertEqual(r2.json()["assistant"]["coreSkill"], "voice-craft")

        # Clearing the template removes all chosen skills and the core soul.
        r3 = self.client.put(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant",
            json={"templateSkills": [], "coreSkill": ""},
        )
        self.assertEqual(r3.status_code, 200)
        self.assertEqual(r3.json()["assistant"]["templateSkills"], [])
        self.assertEqual(r3.json()["assistant"]["coreSkill"], "")

    def test_zone_and_prompt_use_template_core_memory_and_route(self) -> None:
        self._create_doc()
        self.client.put(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant",
            json={
                "provider": "opencode-go",
                "model": "gpt-6.2-sol",
                "thinking": "high",
                "templateSkills": ["linkedin", "voice-craft"],
                "coreSkill": "voice-craft",
            },
        )
        zone = self.client.post(
            "/api/plugins/writing-studio/documents/doc_assistant/zones/zone_1/generate",
            json={
                "instruction": "explain the quarter",
                "paragraphText": "The quarter did well. {explain the quarter}",
                "docText": "The quarter did well. {explain the quarter}",
                "title": "Quarterly Notes",
            },
        )
        self.assertEqual(zone.status_code, 200)
        messages, kwargs = self.llm_calls[-1]
        serialized = json.dumps(messages)
        self.assertIn("CORE SOUL: voice-craft", serialized)
        self.assertIn("VOICE CRAFT BODY", serialized)
        self.assertIn("TEMPLATE SKILL: linkedin", serialized)
        self.assertIn("ASSISTANT TEMPLATE & MEMORY", serialized)
        self.assertEqual(kwargs.get("provider"), "opencode-go")
        self.assertEqual(kwargs.get("model"), "gpt-6.2-sol")
        self.assertEqual(kwargs.get("thinking"), "high")

        # Generated zone prose lands in the special memory file.
        assistant = self.client.get(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant"
        ).json()["assistant"]
        self.assertIn("Generated paragraph with a clear position.", assistant["memory"]["content"])
        self.assertGreaterEqual(assistant["memory"]["generatedCount"], 1)

        prompt = self.client.post(
            "/api/plugins/writing-studio/prompts",
            json={"docId": "doc_assistant", "prompt": "Suggest a stronger closing.", "kind": "review"},
        )
        self.assertEqual(prompt.status_code, 200)
        pmessages, pkwargs = self.llm_calls[-1]
        pserialized = json.dumps(pmessages)
        self.assertIn("CORE SOUL: voice-craft", pserialized)
        self.assertIn("Generated paragraph with a clear position.", pserialized)
        self.assertEqual(pkwargs.get("provider"), "opencode-go")
        self.assertEqual(pkwargs.get("model"), "gpt-6.2-sol")

    def test_memory_edit_and_refresh_from_generated_posts(self) -> None:
        self._create_doc()
        before = self.client.get(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant"
        ).json()["assistant"]
        self.assertEqual(before["memory"]["generatedCount"], 0)

        # Generating a zone stores generated prose which refresh reads.
        self.client.post(
            "/api/plugins/writing-studio/documents/doc_assistant/zones/zone_1/generate",
            json={
                "instruction": "add detail",
                "paragraphText": "{add detail}",
                "docText": "{add detail}",
                "title": "Quarterly Notes",
            },
        )

        manual = self.client.put(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant/memory",
            json={"content": "# My custom studio memory\n\nPrefer short declarative lines.\n"},
        )
        self.assertEqual(manual.status_code, 200)
        mem = manual.json()["assistant"]["memory"]
        self.assertFalse(mem["auto"])
        self.assertEqual(mem["content"], "# My custom studio memory\n\nPrefer short declarative lines.\n")

        # Auto refresh skips manual edits (zone generation above happened before manual edit).
        refreshed = self.client.post(
            "/api/plugins/writing-studio/documents/doc_assistant/assistant/memory/refresh"
        )
        self.assertEqual(refreshed.status_code, 200)
        mem2 = refreshed.json()["assistant"]["memory"]
        self.assertTrue(mem2["auto"])
        self.assertIn("Generated paragraph with a clear position.", mem2["content"])
        self.assertGreaterEqual(mem2["generatedCount"], 1)
        self.assertTrue(Path(mem2["path"]).read_text(encoding="utf-8").startswith("# Studio Memory"))

    def test_presets_and_voice_fact_memory_and_constraint(self) -> None:
        doc_id = "doc_voice"
        self._create_doc(doc_id, "LinkedIn Draft")
        self.client.put(
            f"/api/plugins/writing-studio/documents/{doc_id}",
            json={
                "title": "LinkedIn Draft",
                "content": {
                    "type": "doc",
                    "content": [
                        {
                            "type": "paragraph",
                            "content": [{"type": "text", "text": "I build boring software that ships."}],
                        },
                        {
                            "type": "paragraph",
                            "content": [
                                {
                                    "type": "text",
                                    "text": "{explain the market}",
                                    "marks": [
                                        {"type": "aiZone", "attrs": {"zoneId": "zone_market", "instruction": "explain the market", "phase": "pending"}}
                                    ],
                                }
                            ],
                        },
                    ],
                },
            },
        )
        presets = self.client.get("/api/plugins/writing-studio/assistant/presets").json()["presets"]
        self.assertEqual(presets[0]["id"], "linkedin-post")
        self.assertEqual(presets[0]["coreSkill"], "linkedin")

        r = self.client.put(
            f"/api/plugins/writing-studio/documents/{doc_id}/assistant",
            json={
                "voiceSamples": "I ship boring software. No hype, no fluff.\n\nMost AI demos are theater.",
                "factNotes": "ARR is $400k; 12 customers; source: internal ledger 2026-12-01.",
            },
        )
        self.assertEqual(r.status_code, 200)
        assistant = r.json()["assistant"]
        self.assertIn("Voice profile (from your writing)", assistant["memory"]["content"])
        self.assertIn("No hype, no fluff", assistant["memory"]["content"])
        self.assertIn("I build boring software that ships.", assistant["memory"]["content"])
        self.assertIn("$400k", assistant["memory"]["content"])
        self.assertGreaterEqual(assistant["memory"]["voiceCount"], 2)
        self.assertEqual(assistant["voiceSamples"], "I ship boring software. No hype, no fluff.\n\nMost AI demos are theater.")

        constraint = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_market/constraint",
            json={"constraint": "keep the $400k ARR and 12 customers"},
        )
        self.assertEqual(constraint.status_code, 200)
        self.assertEqual(constraint.json()["zone"]["constraint"], "keep the $400k ARR and 12 customers")

        gen = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_market/generate",
            json={
                "instruction": "explain the market",
                "paragraphText": "I build boring software that ships. {explain the market}",
                "docText": "I build boring software that ships. {explain the market}",
                "title": "LinkedIn Draft",
            },
        )
        self.assertEqual(gen.status_code, 200)
        messages, _kwargs = self.llm_calls[-1]
        serialized = json.dumps(messages)
        self.assertIn("ZONE CONSTRAINT", serialized)
        self.assertIn("keep the $400k ARR", serialized)
        self.assertIn("Never invent numbers", serialized)
        self.assertIn("VOICE PROFILE", serialized)
        self.assertIn("No hype, no fluff", serialized)
        self.assertIn("Ground-truth notes", serialized)

    def test_suggest_blocks_returns_validated_quotes(self) -> None:
        doc_id = "doc_suggest"
        self._create_doc(doc_id, "Draft")
        self.client.put(
            f"/api/plugins/writing-studio/documents/{doc_id}",
            json={
                "title": "Draft",
                "content": {
                    "type": "doc",
                    "content": [
                        {
                            "type": "paragraph",
                            "content": [
                                {"type": "text", "text": "The market is huge and everything will grow fast."}
                            ],
                        }
                    ],
                },
            },
        )
        self.llm_reply = json.dumps(
            {
                "suggestions": [
                    {
                        "quote": "# The market is huge and everything will grow fast.",
                        "instruction": "explain why the market is growing using one concrete mechanism",
                        "reason": "vague unsupported analysis",
                    },
                    {
                        "quote": "This sentence does not exist in the draft.",
                        "instruction": "nope",
                        "reason": "bad quote",
                    },
                ]
            }
        )
        r = self.client.post(f"/api/plugins/writing-studio/documents/{doc_id}/suggest-blocks")
        self.assertEqual(r.status_code, 200)
        suggestions = r.json()["suggestions"]
        self.assertEqual(len(suggestions), 1)
        self.assertEqual(suggestions[0]["quote"], "The market is huge and everything will grow fast.")
        self.assertIn("concrete mechanism", suggestions[0]["instruction"])

    def test_llm_route_maps_thinking_task_and_falls_back(self) -> None:
        from types import SimpleNamespace

        self.api_mod._llm_complete = self._orig_llm_complete
        calls: list[dict] = []

        class TrustError(Exception):
            pass

        class FakeLlm:
            def __init__(self, fail_overrides: bool):
                self.fail_overrides = fail_overrides

            def complete(self, messages, **kwargs):
                calls.append(kwargs)
                if self.fail_overrides and any(k in kwargs for k in ("task", "provider", "model")):
                    raise type("PluginLlmTrustError", (Exception,), {})(f"cannot override {kwargs}")
                return SimpleNamespace(text="ok")

        class FakeCtx:
            def __init__(self, fail_overrides: bool):
                self.llm = FakeLlm(fail_overrides)

        orig_ctx = self.api_mod._storage_mod.plugin_context
        try:
            self.api_mod._storage_mod.plugin_context = lambda: FakeCtx(False)
            out = self.api_mod._llm_complete(
                [{"role": "user", "content": "hi"}],
                provider="openai-codex",
                model="gpt-6.2-sol",
                thinking="high",
            )
            self.assertEqual(out, "ok")
            self.assertEqual(calls[-1]["task"], "writing_studio_high")
            self.assertEqual(calls[-1]["provider"], "openai-codex")
            self.assertEqual(calls[-1]["model"], "gpt-6.2-sol")

            calls.clear()
            self.api_mod._storage_mod.plugin_context = lambda: FakeCtx(True)
            out2 = self.api_mod._llm_complete(
                [{"role": "user", "content": "hi"}],
                provider="openai-codex",
                model="gpt-6.2-sol",
                thinking="high",
            )
            self.assertEqual(out2, "ok")
            self.assertEqual(calls[0]["task"], "writing_studio_high")
            self.assertNotIn("task", calls[-1])
            self.assertNotIn("provider", calls[-1])
        finally:
            self.api_mod._storage_mod.plugin_context = orig_ctx

    def test_delete_document_removes_memory_file(self) -> None:
        self._create_doc("doc_delete")
        path = Path(
            self.client.get(
                "/api/plugins/writing-studio/documents/doc_delete/assistant"
            ).json()["assistant"]["memory"]["path"]
        )
        self.assertTrue(path.is_file())
        r = self.client.delete("/api/plugins/writing-studio/documents/doc_delete")
        self.assertEqual(r.status_code, 200)
        self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()
