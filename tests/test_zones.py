"""Tests for inline AI zones, generation history, and background prompts."""

from __future__ import annotations

import importlib.util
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
    spec = importlib.util.spec_from_file_location("test_ws_zone_api", API_PATH)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["test_ws_zone_api"] = mod
    spec.loader.exec_module(mod)
    return mod


def _write_settings(home: Path, **settings) -> None:
    home.mkdir(parents=True, exist_ok=True)
    lines = ["plugins:", "  entries:", "    writing-studio:", "      settings:"]
    for key, value in settings.items():
        scalar = ("true" if value else "false") if isinstance(value, bool) else f'"{value}"'
        lines.append(f"        {key}: {scalar}")
    (home / "config.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _zone_mark(zone_id: str, instruction: str, phase: str = "pending", color: int = 0) -> dict:
    return {
        "type": "aiZone",
        "attrs": {
            "zoneId": zone_id,
            "instruction": instruction,
            "phase": phase,
            "color": color,
            "ts": "2026-12-27T00:00:00Z",
        },
    }


class TestZonesAndBackgroundPrompts(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "studio.db"
        self.hermes_home = Path(self.tmp.name) / "hermes-home"
        _write_settings(self.hermes_home, db_path=str(self.db_path))
        os.environ["HERMES_HOME"] = str(self.hermes_home)

        self.api_mod = _load_api_module()
        self.api_mod._STORES.clear()
        self._llm_calls: list[list[dict]] = []
        self._llm_reply = "A friendly generated reply."

        def fake_llm(messages, **_kwargs):
            self._llm_calls.append(messages)
            if callable(self._llm_reply):
                return self._llm_reply(messages)
            return self._llm_reply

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

    def _create_doc(self, doc_id: str = "doc_zones", title: str = "Hasbro Notes") -> None:
        r = self.client.post(
            "/api/plugins/writing-studio/documents",
            json={"id": doc_id, "title": title},
        )
        self.assertEqual(r.status_code, 200)

    def _put_doc(self, doc_id: str, paragraphs: list[list[dict]], title: str = "Hasbro Notes"):
        content = {"type": "doc", "content": paragraphs}
        return self.client.put(
            f"/api/plugins/writing-studio/documents/{doc_id}",
            json={"title": title, "content": content},
        )

    def test_generate_context_uses_whole_document_and_paragraph(self) -> None:
        doc_id = "doc_hasbro"
        self._create_doc(doc_id)
        paragraphs = [
            {
                "type": "heading",
                "attrs": {"id": "blk_h", "level": 1},
                "content": [{"type": "text", "text": "Weekend investing notes"}],
            },
            {
                "type": "paragraph",
                "attrs": {"id": "blk_p1"},
                "content": [
                    {"type": "text", "text": "I was thinking about buying Hasbro stocks. "},
                    {"type": "text", "text": "{explain hasbro stock valuations}", "marks": [_zone_mark("zone_a", "explain hasbro stock valuations")]},
                    {"type": "text", "text": "{make a stupid Hasbro joke}", "marks": [_zone_mark("zone_b", "make a stupid Hasbro joke", color=1)]},
                ],
            },
            {
                "type": "paragraph",
                "attrs": {"id": "blk_p2"},
                "content": [{"type": "text", "text": "A distant paragraph about toy sales."}],
            },
        ]
        self.assertEqual(self._put_doc(doc_id, paragraphs).status_code, 200)

        self._llm_reply = "Hasbro trades at a moderate multiple relative to its toy peers."
        r = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_a/generate",
            json={
                "instruction": "explain hasbro stock valuations",
                "paragraphText": "I was thinking about buying Hasbro stocks. {explain hasbro stock valuations}{make a stupid Hasbro joke}",
                "docText": "Weekend investing notes\n\nI was thinking about buying Hasbro stocks. {explain hasbro stock valuations}{make a stupid Hasbro joke}\n\nA distant paragraph about toy sales.",
                "title": "Weekend investing notes",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["generation"]["text"], "Hasbro trades at a moderate multiple relative to its toy peers.")
        self.assertEqual(body["zone"]["generations"][0]["source"], "generated")
        self.assertFalse(body["zone"]["canUndo"])
        self.assertFalse(body["zone"]["canRedo"])

        prompt_text = "\n".join(m["content"] for m in self._llm_calls[-1])
        self.assertIn("Weekend investing notes", prompt_text)
        self.assertIn("A distant paragraph about toy sales.", prompt_text)
        self.assertIn("I was thinking about buying Hasbro stocks.", prompt_text)
        self.assertIn("{explain hasbro stock valuations}", prompt_text)
        # The containing paragraph context includes its sibling zone; the target instruction is explicit.
        self.assertIn("CONTAINING PARAGRAPH", prompt_text)
        self.assertIn("ZONE INSTRUCTION (replace this zone):\n{explain hasbro stock valuations}", prompt_text)

        self.assertTrue(body["zone"]["canUndo"] is False)
        zones = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}/zones").json()["zones"]
        self.assertEqual({z["zoneId"] for z in zones}, {"zone_a", "zone_b"})
        zone_b = next(z for z in zones if z["zoneId"] == "zone_b")
        self.assertIsNone(zone_b["currentGenerationId"])

    def test_regenerate_undo_redo_manual_edit_and_history(self) -> None:
        doc_id = "doc_history"
        self._create_doc(doc_id)
        replies = iter(
            [
                "First valuation take.",
                "```text\nSecond valuation take.\n```",
                "Fresh child generation.",
            ]
        )
        self._llm_reply = lambda _messages: next(replies)
        url = f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_a"

        g1 = self.client.post(
            "/api/plugins/writing-studio/documents/doc_history/zones/zone_a/generate",
            json={"instruction": "explain hasbro stock valuations"},
        ).json()
        gen1 = g1["zone"]["currentGenerationId"]
        self.assertEqual(g1["generation"]["text"], "First valuation take.")

        # Regenerate appends a new generation and cleans code fences
        g2 = self.client.post(
            "/api/plugins/writing-studio/documents/doc_history/zones/zone_a/generate",
            json={"instruction": "explain hasbro stock valuations"},
        ).json()
        gen2 = g2["zone"]["currentGenerationId"]
        self.assertEqual(g2["generation"]["text"], "Second valuation take.")
        self.assertTrue(g2["zone"]["canUndo"])
        self.assertFalse(g2["zone"]["canRedo"])
        self.assertEqual(len(g2["zone"]["generations"]), 2)

        # Undo -> generation 1, redo available
        u = self.client.post(f"{url}/undo", json={}).json()
        self.assertEqual(u["zone"]["currentGenerationId"], gen1)
        self.assertEqual(u["generation"]["text"], "First valuation take.")
        self.assertFalse(u["zone"]["canUndo"])
        self.assertTrue(u["zone"]["canRedo"])

        # Undo again is refused at the oldest generation
        again = self.client.post(f"{url}/undo", json={})
        self.assertEqual(again.status_code, 409)

        # Redo -> generation 2
        rd = self.client.post(f"{url}/redo", json={}).json()
        self.assertEqual(rd["zone"]["currentGenerationId"], gen2)

        # Manual edit becomes a new generation parented to generation 2
        ed = self.client.post(f"{url}/text", json={"text": "Manually revised take."}).json()
        manual = ed["generation"]
        self.assertEqual(manual["source"], "manual")
        self.assertEqual(manual["parentId"], gen2)
        self.assertEqual(manual["text"], "Manually revised take.")
        self.assertTrue(ed["zone"]["canUndo"])

        # Further manual typing updates the same manual generation, not a new row
        ed2 = self.client.post(f"{url}/text", json={"text": "Manually revised take, tightened."}).json()
        self.assertEqual(len(ed2["zone"]["generations"]), 3)
        self.assertEqual(ed2["generation"]["id"], manual["id"])

        # Undo manual edit -> generation 2
        u2 = self.client.post(f"{url}/undo", json={}).json()
        self.assertEqual(u2["zone"]["currentGenerationId"], gen2)
        # Redo -> manual edit
        r2 = self.client.post(f"{url}/redo", json={}).json()
        self.assertEqual(r2["generation"]["id"], manual["id"])

        # Undo back to gen1, then regenerate: branches from gen1 but keeps full history
        self.client.post(f"{url}/undo", json={})
        self.client.post(f"{url}/undo", json={})
        g3 = self.client.post(
            "/api/plugins/writing-studio/documents/doc_history/zones/zone_a/generate",
            json={"instruction": "explain hasbro stock valuations"},
        ).json()
        gen3 = g3["generation"]
        self.assertEqual(gen3["text"], "Fresh child generation.")
        self.assertEqual(gen3["parentId"], gen1)
        self.assertEqual(len(g3["zone"]["generations"]), 4)
        # Undo returns to the parent (gen1), not the abandoned branch
        u3 = self.client.post(f"{url}/undo", json={}).json()
        self.assertEqual(u3["zone"]["currentGenerationId"], gen1)

        # Select an older generation from history, then undo follows its parent chain
        sel = self.client.post(f"{url}/select", json={"generationId": gen2}).json()
        self.assertEqual(sel["zone"]["currentGenerationId"], gen2)
        self.assertFalse(sel["zone"]["canRedo"])
        self.assertEqual(sel["zone"]["currentIndex"], 1)

    def test_inline_manual_edit_sync_and_pending_placeholder(self) -> None:
        doc_id = "doc_sync"
        self._create_doc(doc_id)
        self._llm_reply = "Generated zone text."
        g = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_x/generate",
            json={"instruction": "explain hasbro stock valuations"},
        ).json()
        gen_id = g["zone"]["currentGenerationId"]

        # Save document with the generated text inline (as the editor patch does)
        synced = self._put_doc(
            doc_id,
            [
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_p1"},
                    "content": [
                        {"type": "text", "text": "Generated zone text.", "marks": [_zone_mark("zone_x", "explain hasbro stock valuations", "generated")]},
                    ],
                }
            ],
        ).json()
        zone = next(z for z in synced["zones"] if z["zoneId"] == "zone_x")
        self.assertEqual(len(zone["generations"]), 1)
        self.assertEqual(zone["currentGenerationId"], gen_id)

        # Inline manual edit changes the text in the saved doc -> new manual generation
        edited = self._put_doc(
            doc_id,
            [
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_p1"},
                    "content": [
                        {"type": "text", "text": "Inline hand edit.", "marks": [_zone_mark("zone_x", "explain hasbro stock valuations", "generated")]},
                    ],
                }
            ],
        ).json()
        zone = next(z for z in edited["zones"] if z["zoneId"] == "zone_x")
        self.assertEqual(len(zone["generations"]), 2)
        self.assertEqual(zone["generations"][-1]["source"], "manual")
        self.assertEqual(zone["generations"][-1]["text"], "Inline hand edit.")
        self.assertEqual(zone["generations"][-1]["parentId"], gen_id)

        # A save carrying an older generation's text (undo/redo or stale save) never creates a manual generation
        g2 = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_x/generate",
            json={"instruction": "explain hasbro stock valuations"},
        ).json()
        self.assertEqual(len(g2["zone"]["generations"]), 3)
        stale = self._put_doc(
            doc_id,
            [
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_p1"},
                    "content": [
                        {"type": "text", "text": "Generated zone text.", "marks": [_zone_mark("zone_x", "explain hasbro stock valuations", "generated")]},
                    ],
                }
            ],
        ).json()
        zone = next(z for z in stale["zones"] if z["zoneId"] == "zone_x")
        self.assertEqual(len(zone["generations"]), 3)
        self.assertEqual(zone["generations"][-1]["source"], "generated")
        self.assertEqual(zone["currentGenerationId"], g2["zone"]["currentGenerationId"])
        # Restore current to g1 text for the remaining assertions using an explicit manual edit later
        self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_x/select",
            json={"generationId": gen_id},
        )

        # A pending placeholder registers the zone but does not create a generation
        pending = self._put_doc(
            doc_id,
            [
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_p2"},
                    "content": [
                        {"type": "text", "text": "{make a stupid Hasbro joke}", "marks": [_zone_mark("zone_pending", "make a stupid Hasbro joke")]},
                    ],
                }
            ],
        ).json()
        pz = next(z for z in pending["zones"] if z["zoneId"] == "zone_pending")
        self.assertEqual(pz["generations"], [])
        self.assertIsNone(pz["currentGenerationId"])

    def test_background_prompt_uses_document_and_records_history(self) -> None:
        doc_id = "doc_prompt"
        self._create_doc(doc_id)
        self._put_doc(
            doc_id,
            [
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_p1"},
                    "content": [{"type": "text", "text": "Human paragraph about Hasbro dividends."}],
                }
            ],
            title="Dividend memo",
        )
        self._llm_reply = "Tighten the opening claim and cite the payout ratio."
        r = self.client.post(
            "/api/plugins/writing-studio/prompts",
            json={
                "docId": doc_id,
                "prompt": "Review my current draft structure and suggest tighter transitions.",
                "kind": "review",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        run = r.json()["run"]
        self.assertEqual(run["status"], "done")
        self.assertEqual(run["response"], "Tighten the opening claim and cite the payout ratio.")
        self.assertEqual(run["kind"], "review")
        prompt_text = "\n".join(m["content"] for m in self._llm_calls[-1])
        self.assertIn("Dividend memo", prompt_text)
        self.assertIn("Human paragraph about Hasbro dividends.", prompt_text)
        self.assertIn("Review my current draft structure", prompt_text)

        history = self.client.get(
            f"/api/plugins/writing-studio/prompts?docId={doc_id}"
        ).json()["runs"]
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["id"], run["id"])

        # Failure records an error run and returns 503 with readable detail
        def boom(_messages, **_kwargs):
            raise RuntimeError("model offline")

        self.api_mod._llm_complete = boom
        failed = self.client.post(
            "/api/plugins/writing-studio/prompts",
            json={"docId": doc_id, "prompt": "Draft next paragraph"},
        )
        self.assertEqual(failed.status_code, 503)
        self.assertIn("Background prompt failed", failed.json()["detail"])
        history = self.client.get(
            f"/api/plugins/writing-studio/prompts?docId={doc_id}"
        ).json()["runs"]
        self.assertEqual(history[0]["status"], "error")
        self.assertIn("model offline", history[0]["error"])

    def test_background_review_receives_ungenerated_ai_block_payload(self) -> None:
        doc_id = "doc_review_zones"
        self._create_doc(doc_id)
        doc_content = [
            {
                "type": "paragraph",
                "attrs": {"id": "blk_p1"},
                "content": [
                    {"type": "text", "text": "I was thinking about buying Hasbro stocks. "},
                    {
                        "type": "text",
                        "text": "{explain hasbro stock valuations}",
                        "marks": [_zone_mark("zone_pending", "explain hasbro stock valuations", "pending")],
                    },
                    {"type": "text", "text": " "},
                    {
                        "type": "text",
                        "text": "Generated joke.",
                        "marks": [_zone_mark("zone_gen", "make a stupid Hasbro joke", "generated")],
                    },
                ],
            }
        ]
        self._put_doc(doc_id, doc_content, title="Hasbro draft")
        payload = self.api_mod._zone_mod.build_zone_payload({"type": "doc", "content": doc_content})
        self.assertEqual(payload["zoneCount"], 2)
        self.assertEqual(payload["pendingCount"], 1)
        self.assertEqual(payload["generatedCount"], 1)
        self.assertEqual(payload["zones"][0]["status"], "ungenerated")
        self.assertEqual(payload["zones"][0]["placeholder"], "{explain hasbro stock valuations}")
        self.assertIn("not literal prose", payload["zones"][0]["meaning"])
        self.assertEqual(payload["zones"][1]["status"], "generated")
        self.assertEqual(payload["zones"][1]["currentText"], "Generated joke.")
        self.assertNotIn("meaning", payload["zones"][1])

        self._llm_reply = "Tighten the opening flow; generate the valuation block before review."
        r = self.client.post(
            "/api/plugins/writing-studio/prompts",
            json={
                "docId": doc_id,
                "prompt": "Review my current draft structure and suggest tighter transitions.",
                "kind": "review",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        run = r.json()["run"]
        messages = self._llm_calls[-1]
        system = messages[0]["content"]
        user = messages[1]["content"]
        self.assertIn("UNGENERATED AI content blocks", system)
        self.assertIn("NOT literal prose", system)
        self.assertIn("AI CONTENT BLOCKS (machine-readable", user)
        self.assertIn('"placeholder": "{explain hasbro stock valuations}"', user)
        self.assertIn('"instruction": "explain hasbro stock valuations"', user)
        self.assertIn('"status": "ungenerated"', user)
        self.assertIn('"status": "generated"', user)
        self.assertIn('"currentText": "Generated joke."', user)
        self.assertIn("awaiting generation", user)
        self.assertIn("not literal prose", user.lower())
        self.assertEqual(run["context"]["zoneCount"], 2)

    def test_generation_empty_instruction_is_rejected(self) -> None:
        self._create_doc("doc_bad")
        r = self.client.post(
            "/api/plugins/writing-studio/documents/doc_bad/zones/z1/generate",
            json={"instruction": "   "},
        )
        self.assertEqual(r.status_code, 400)

    def test_zone_templates_defaults_and_config_layers(self) -> None:
        engine = self.api_mod._zone_mod
        defaults = engine.load_zone_templates(home=Path(self.tmp.name) / "empty-home")
        size_ids = [s["id"] for s in defaults["sizes"]]
        self.assertEqual(
            size_ids,
            [
                "short_sentence",
                "long_sentence",
                "few_sentences",
                "short_paragraph",
                "long_paragraph",
                "multiple_paragraphs",
                "massive_text",
            ],
        )
        style_ids = [s["id"] for s in defaults["styles"]]
        self.assertIn("formal", style_ids)
        self.assertIn("informal", style_ids)

        # User JSON file overrides lists; plugin setting JSON overrides the file
        user_home = Path(self.tmp.name) / "user-home"
        ws_dir = user_home / "writing-studio"
        ws_dir.mkdir(parents=True)
        (ws_dir / "zone-templates.json").write_text(
            '{"styles":[{"id":"formal","label":"Boardroom","instruction":"Sound like a CFO memo."}]}',
            encoding="utf-8",
        )
        from_file = engine.load_zone_templates(home=user_home)
        self.assertEqual([s["id"] for s in from_file["styles"]], ["formal"])
        self.assertEqual(from_file["styles"][0]["label"], "Boardroom")
        # Sizes untouched in that layer stay from defaults
        self.assertEqual(len(from_file["sizes"]), 7)

        from_setting = engine.load_zone_templates(
            home=user_home,
            setting='{"styles":[{"id":"casual","label":"Casual","instruction":"Write like a DM."}]}',
        )
        self.assertEqual([s["id"] for s in from_setting["styles"]], ["casual"])

        # Malformed setting is ignored with a warning instead of breaking generation
        broken = engine.load_zone_templates(home=user_home, setting="{not json")
        self.assertTrue(broken.get("warnings"))
        self.assertEqual([s["id"] for s in broken["styles"]], ["formal"])

        # Multi-paragraph responses keep blank-line breaks instead of flattening
        self.assertEqual(
            engine.clean_zone_text("First paragraph.\n\nSecond paragraph."),
            "First paragraph.\n\nSecond paragraph.",
        )
        self.assertEqual(engine.clean_zone_text(" one   line\nwrapped"), "one line wrapped")

    def test_zone_templates_endpoint_and_generation_constraints(self) -> None:
        doc_id = "doc_templates"
        self._create_doc(doc_id)
        self._llm_reply = "Concise formal valuation take."
        r = self.client.get("/api/plugins/writing-studio/zone-templates")
        self.assertEqual(r.status_code, 200, r.text)
        data = r.json()
        self.assertIn("short_sentence", [s["id"] for s in data["sizes"]])
        self.assertIn("formal", [s["id"] for s in data["styles"]])

        gen = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_t/generate",
            json={
                "instruction": "explain hasbro stock valuations",
                "sizeId": "short_sentence",
                "styleId": "formal",
            },
        )
        self.assertEqual(gen.status_code, 200, gen.text)
        zone = gen.json()["zone"]
        self.assertEqual(zone["sizeId"], "short_sentence")
        self.assertEqual(zone["styleId"], "formal")
        self.assertEqual(zone["generations"][0]["context"]["sizeId"], "short_sentence")

        prompt_text = "\n".join(m["content"] for m in self._llm_calls[-1])
        self.assertIn("SIZE CONSTRAINT (apply to this replacement):", prompt_text)
        self.assertIn("Write exactly one short, crisp sentence", prompt_text)
        self.assertIn("STYLE CONSTRAINT (apply to this replacement):", prompt_text)
        self.assertIn("polished, formal professional tone", prompt_text)
        self.assertEqual(self._llm_calls[-1][0]["role"], "system")
        self.assertIn("obey it strictly", self._llm_calls[-1][0]["content"])

        # Explicit selection persists through template endpoint and is used by next generate
        upd = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_t/template",
            json={"sizeId": "short_paragraph", "styleId": "informal"},
        )
        self.assertEqual(upd.status_code, 200, upd.text)
        self.assertEqual(upd.json()["zone"]["sizeId"], "short_paragraph")
        self.assertEqual(upd.json()["zone"]["styleId"], "informal")
        self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_t/generate",
            json={"instruction": "explain hasbro stock valuations"},
        )
        prompt_text = "\n".join(m["content"] for m in self._llm_calls[-1])
        self.assertIn("one short paragraph of about three to five sentences", prompt_text)
        self.assertIn("relaxed, conversational first-person voice", prompt_text)

        # Empty strings explicitly clear the stored template constraints
        self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_t/generate",
            json={"instruction": "explain hasbro stock valuations", "sizeId": "", "styleId": ""},
        )
        cleared = self._llm_calls[-1]
        cleared_text = "\n".join(m["content"] for m in cleared)
        self.assertNotIn("SIZE CONSTRAINT (apply to this replacement):", cleared_text)
        self.assertNotIn("STYLE CONSTRAINT (apply to this replacement):", cleared_text)
        self.assertEqual(self._llm_calls[-1][0]["role"], "system")

        # Unknown template id is rejected
        bad = self.client.post(
            f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_t/generate",
            json={"instruction": "anything", "sizeId": "nonexistent"},
        )
        self.assertEqual(bad.status_code, 400)

    def test_reset_returns_to_pending_placeholder_and_keeps_history(self) -> None:
        doc_id = "doc_reset"
        self._create_doc(doc_id)
        replies = iter(["First take.", "Second take."])
        self._llm_reply = lambda _messages: next(replies)
        url = f"/api/plugins/writing-studio/documents/{doc_id}/zones/zone_r"
        self.client.post(f"{url}/generate", json={"instruction": "explain hasbro stock valuations"})
        g2 = self.client.post(
            f"{url}/generate", json={"instruction": "explain hasbro stock valuations", "sizeId": "few_sentences"}
        ).json()
        self.assertEqual(len(g2["zone"]["generations"]), 2)
        gen_ids = [g["id"] for g in g2["zone"]["generations"]]

        rst = self.client.post(f"{url}/reset", json={})
        self.assertEqual(rst.status_code, 200, rst.text)
        zone = rst.json()["zone"]
        self.assertIsNone(zone["currentGenerationId"])
        self.assertIsNone(zone["currentText"])
        self.assertEqual(zone["currentIndex"], -1)
        self.assertFalse(zone["canUndo"])
        self.assertFalse(zone["canRedo"])
        self.assertEqual([g["id"] for g in zone["generations"]], gen_ids)
        self.assertEqual(zone["sizeId"], "few_sentences")

        # Pending placeholder save keeps history intact (does not register manual edit)
        self._put_doc(
            doc_id,
            [
                {
                    "type": "paragraph",
                    "attrs": {"id": "blk_p1"},
                    "content": [
                        {
                            "type": "text",
                            "text": "{explain hasbro stock valuations}",
                            "marks": [_zone_mark("zone_r", "explain hasbro stock valuations", "pending")],
                        }
                    ],
                }
            ],
        )
        zones = self.client.get(f"/api/plugins/writing-studio/documents/{doc_id}/zones").json()["zones"]
        z = next(x for x in zones if x["zoneId"] == "zone_r")
        self.assertEqual(len(z["generations"]), 2)
        self.assertIsNone(z["currentGenerationId"])

        # Restoring a previous generation from history still works after reset
        sel = self.client.post(f"{url}/select", json={"generationId": gen_ids[0]}).json()
        self.assertEqual(sel["zone"]["currentGenerationId"], gen_ids[0])

        # Generating after reset appends fresh history
        self._llm_reply = "Third take."
        self.client.post(f"{url}/reset", json={})
        g3 = self.client.post(f"{url}/generate", json={"instruction": "explain hasbro stock valuations"}).json()
        self.assertEqual(g3["zone"]["sizeId"], "few_sentences")
        self.assertEqual(len(g3["zone"]["generations"]), 3)
        self.assertEqual(g3["generation"]["seq"], 3)
        self.assertIsNone(g3["generation"]["parentId"])

    def test_delete_background_prompt_run(self) -> None:
        doc_id = "doc_prompt_delete"
        self._create_doc(doc_id)
        run = self.client.post(
            "/api/plugins/writing-studio/prompts",
            json={"docId": doc_id, "prompt": "Suggest a tighter ending.", "kind": "review"},
        ).json()["run"]
        run_id = run["id"]
        self.assertEqual(
            len(self.client.get(f"/api/plugins/writing-studio/prompts?docId={doc_id}").json()["runs"]),
            1,
        )

        deleted = self.client.delete(f"/api/plugins/writing-studio/prompts/{run_id}")
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json(), {"ok": True, "id": run_id})
        self.assertEqual(
            self.client.get(f"/api/plugins/writing-studio/prompts?docId={doc_id}").json()["runs"],
            [],
        )
        self.assertEqual(
            self.client.get(f"/api/plugins/writing-studio/prompts/{run_id}").status_code,
            404,
        )
        self.assertEqual(
            self.client.delete(f"/api/plugins/writing-studio/prompts/{run_id}").status_code,
            404,
        )


if __name__ == "__main__":
    unittest.main()
