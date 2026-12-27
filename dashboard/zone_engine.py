"""Inline AI zones and background prompt helpers for Writing Studio.

Zones are ``{instruction}`` spans inside the document.  The editor marks them
with an ``aiZone`` mark (attrs: zoneId, instruction, phase, color, ts); this
module extracts those spans from TipTap JSON, builds whole-document +
paragraph context for generation, and keeps the persisted zone history in sync
with document saves.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Optional

ZONE_MARK = "aiZone"
INSTRUCTION_RE = re.compile(r"\{([^{}\n]{1,280})\}")
MAX_DOC_CONTEXT_CHARS = 16_000
MAX_PARAGRAPH_CONTEXT_CHARS = 3_000
MAX_INSTRUCTION_CHARS = 500
TEXTBLOCK_TYPES = frozenset({"paragraph", "heading", "codeBlock"})
_TEMPLATE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
DEFAULT_ZONE_SIZES: list[dict[str, Any]] = [
    {
        "id": "short_sentence",
        "label": "Short sentence",
        "instruction": "Write exactly one short, crisp sentence (about 4–12 words).",
        "maxTokens": 80,
    },
    {
        "id": "long_sentence",
        "label": "Long sentence",
        "instruction": "Write one longer, flowing sentence (about 18–35 words) with a clear main clause.",
        "maxTokens": 160,
    },
    {
        "id": "few_sentences",
        "label": "Few sentences",
        "instruction": "Write two or three sentences.",
        "maxTokens": 220,
    },
    {
        "id": "short_paragraph",
        "label": "Short paragraph",
        "instruction": "Write one short paragraph of about three to five sentences.",
        "maxTokens": 340,
    },
    {
        "id": "long_paragraph",
        "label": "Long paragraph",
        "instruction": "Write one substantial paragraph of about six to ten sentences.",
        "maxTokens": 620,
    },
    {
        "id": "multiple_paragraphs",
        "label": "Multiple paragraphs",
        "instruction": "Write two to four short paragraphs separated by blank lines.",
        "maxTokens": 900,
    },
    {
        "id": "massive_text",
        "label": "Massive text",
        "instruction": "Write a thorough long-form passage of roughly 700–1200 words, organized into clear paragraphs.",
        "maxTokens": 2200,
    },
]
DEFAULT_ZONE_STYLES: list[dict[str, Any]] = [
    {
        "id": "formal",
        "label": "Formal",
        "instruction": "Write in a polished, formal professional tone: complete sentences, precise wording, measured confidence, and no slang or emoji.",
    },
    {
        "id": "informal",
        "label": "Informal",
        "instruction": "Write in a relaxed, conversational first-person voice: contractions are welcome, phrasing stays direct and human, and it reads like talking to a smart colleague.",
    },
    {
        "id": "thought_leader",
        "label": "Thought leader",
        "instruction": "Write like a LinkedIn thought leader: open with a sharp point of view, back it with one concrete observation or example, and end with a clear takeaway or question. Confident, not salesy.",
    },
    {
        "id": "storyteller",
        "label": "Storyteller",
        "instruction": "Tell a short first-person story with a concrete moment, a little tension, and a lesson that connects back to the reader’s work.",
    },
    {
        "id": "contrarian",
        "label": "Contrarian",
        "instruction": "Challenge a common assumption in this space, explain why the conventional wisdom misses something important, and offer a sharper alternative frame.",
    },
    {
        "id": "how_to",
        "label": "How-to",
        "instruction": "Write practical, scannable advice: a brief setup followed by concrete steps or tips the reader can apply today.",
    },
    {
        "id": "data_driven",
        "label": "Data-driven",
        "instruction": "Lead with a specific number or trend, explain what it means, and avoid unsupported claims; flag assumptions where the data is incomplete.",
    },
    {
        "id": "executive_brief",
        "label": "Executive brief",
        "instruction": "Lead with the bottom line, support it with two or three crisp points, and close with the implication or decision for a busy leader.",
    },
]


def _hermes_home_path() -> Path:
    try:
        from hermes_constants import get_hermes_home  # type: ignore

        return Path(get_hermes_home())
    except Exception:
        env = (os.environ.get("HERMES_HOME") or "").strip()
        return Path(env).expanduser() if env else (Path.home() / ".hermes")


def _normalize_template_list(raw: Any, kind: str) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        raise ValueError(f"zone templates '{kind}' must be a list")
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        tid = str(item.get("id") or "").strip().lower()
        if not tid or not _TEMPLATE_ID_RE.match(tid) or tid in seen:
            continue
        instruction = str(item.get("instruction") or item.get("prompt") or "").strip()
        if not instruction:
            continue
        label = str(item.get("label") or tid.replace("_", " ").title()).strip()[:80] or tid
        entry: dict[str, Any] = {
            "id": tid,
            "label": label,
            "instruction": instruction[:600],
        }
        max_tokens = item.get("maxTokens", item.get("max_tokens"))
        if isinstance(max_tokens, (int, float)) and max_tokens > 0:
            entry["maxTokens"] = max(32, min(int(max_tokens), 4000))
        seen.add(tid)
        out.append(entry)
    if not out:
        raise ValueError(f"zone templates '{kind}' has no usable entries")
    return out


def _apply_template_layer(base: dict[str, Any], raw: Any) -> None:
    if isinstance(raw, str):
        raw = raw.strip()
        if not raw:
            return
        raw = json.loads(raw)
    if not isinstance(raw, dict):
        raise ValueError("zone templates must be a JSON object with 'sizes' and/or 'styles'")
    for key in ("sizes", "styles"):
        if key in raw:
            base[key] = _normalize_template_list(raw[key], key)


def load_zone_templates(
    setting: Any = None,
    home: Optional[Path] = None,
    plugin_dir: Optional[Path] = None,
) -> dict[str, Any]:
    """Resolve zone size/style templates from built-ins, JSON files, and plugin settings.

    Layer order (later wins): built-in defaults → repo ``zone-templates.json`` →
    ``<hermes home>/writing-studio/zone-templates.json`` → ``zone_templates`` plugin
    setting (JSON string or mapping). Each layer may replace ``sizes`` and/or ``styles``.
    """
    base: dict[str, Any] = {
        "sizes": [dict(x) for x in DEFAULT_ZONE_SIZES],
        "styles": [dict(x) for x in DEFAULT_ZONE_STYLES],
    }
    warnings: list[str] = []
    root = plugin_dir if plugin_dir is not None else Path(__file__).resolve().parent.parent
    candidates: list[tuple[str, Any]] = [
        ("plugin zone-templates.json", root / "zone-templates.json"),
        ("user zone-templates.json", _hermes_home_path().joinpath("writing-studio", "zone-templates.json") if home is None else Path(home) / "writing-studio" / "zone-templates.json"),
    ]
    for label, path in candidates:
        try:
            text = Path(path).read_text(encoding="utf-8")
        except OSError:
            continue
        try:
            _apply_template_layer(base, text)
        except (ValueError, json.JSONDecodeError) as exc:
            warnings.append(f"Ignored {label}: {exc}")
    if setting is not None:
        try:
            _apply_template_layer(base, setting)
        except (ValueError, json.JSONDecodeError, TypeError) as exc:
            warnings.append(f"Ignored zone_templates setting: {exc}")
    result: dict[str, Any] = {"sizes": base["sizes"], "styles": base["styles"]}
    if warnings:
        result["warnings"] = warnings
    return result


def find_zone_template(templates: dict[str, Any], kind: str, template_id: str) -> Optional[dict[str, Any]]:
    tid = (template_id or "").strip().lower()
    if not tid:
        return None
    return next((t for t in templates.get(kind) or [] if t["id"] == tid), None)


def _inline_text(block: dict[str, Any]) -> str:
    parts: list[str] = []
    for child in block.get("content") or []:
        if isinstance(child, dict) and child.get("type") == "text":
            parts.append(str(child.get("text") or ""))
        else:
            parts.append(" ")
    return "".join(parts)


def _textblocks(node: dict[str, Any]) -> list[dict[str, Any]]:
    ntype = node.get("type")
    if ntype in TEXTBLOCK_TYPES:
        return [node]
    out: list[dict[str, Any]] = []
    for child in node.get("content") or []:
        if isinstance(child, dict):
            out.extend(_textblocks(child))
    return out


def _block_text(node: dict[str, Any], indent: str = "") -> str:
    ntype = node.get("type")
    if ntype == "paragraph":
        return indent + _inline_text(node)
    if ntype == "heading":
        level = int((node.get("attrs") or {}).get("level") or 1)
        return ("#" * level) + " " + _inline_text(node)
    if ntype == "codeBlock":
        return "```" + str((node.get("attrs") or {}).get("language") or "") + "\n" + _inline_text(node) + "\n```"
    if ntype == "horizontalRule":
        return "---"
    if ntype == "blockquote":
        inner = [_block_text(c) for c in (node.get("content") or []) if isinstance(c, dict)]
        return "\n>\n".join("\n".join(f"> {line}" for line in blk.split("\n")) for blk in inner)
    if ntype in ("bulletList", "orderedList"):
        lines: list[str] = []
        num = int((node.get("attrs") or {}).get("start") or 1)
        for item in node.get("content") or []:
            bullet = "- " if ntype == "bulletList" else f"{num}. "
            num += 1
            first = True
            for child in item.get("content") or []:
                if not isinstance(child, dict):
                    continue
                if child.get("type") in ("bulletList", "orderedList"):
                    lines.append(_block_text(child, indent + "  "))
                else:
                    prefix = indent + bullet if first else indent + "  "
                    lines.append(prefix + _block_text(child).lstrip())
                    first = False
        return "\n".join(lines)
    if ntype == "table":
        rows: list[str] = []
        for idx, row in enumerate(node.get("content") or []):
            cells = [
                " ".join(_inline_text(tb) for tb in _textblocks(cell)).replace("|", "\\|")
                for cell in (row.get("content") or [])
                if isinstance(cell, dict)
            ]
            rows.append("| " + " | ".join(cells) + " |")
            if idx == 0:
                rows.append("|" + "|".join(" --- " for _ in cells) + "|")
        return "\n".join(rows)
    return _inline_text(node)


def document_plain_text(doc: Optional[dict[str, Any]]) -> str:
    """Readable plain text of the whole TipTap document (blocks separated by blank lines)."""
    if not isinstance(doc, dict):
        return ""
    blocks = [b for b in (doc.get("content") or []) if isinstance(b, dict)]
    return "\n\n".join(_block_text(b).strip() for b in blocks if _block_text(b).strip())


def _zone_mark_of(child: dict[str, Any]) -> Optional[dict[str, Any]]:
    for mark in child.get("marks") or []:
        if isinstance(mark, dict) and mark.get("type") == ZONE_MARK:
            return mark
    return None


def extract_zone_spans(doc: Optional[dict[str, Any]]) -> list[dict[str, Any]]:
    """Ordered zones found in a TipTap document (marks with ``aiZone``)."""
    if not isinstance(doc, dict):
        return []
    order: list[str] = []
    zones: dict[str, dict[str, Any]] = {}
    for block in _textblocks(doc):
        if block.get("type") == "codeBlock":
            continue
        paragraph_text = _inline_text(block).strip()
        block_id = (block.get("attrs") or {}).get("id")
        for child in block.get("content") or []:
            if not isinstance(child, dict) or child.get("type") != "text":
                continue
            mark = _zone_mark_of(child)
            if not mark:
                continue
            attrs = mark.get("attrs") or {}
            zone_id = str(attrs.get("zoneId") or "").strip()
            if not zone_id:
                continue
            text = str(child.get("text") or "")
            if zone_id not in zones:
                order.append(zone_id)
                zones[zone_id] = {
                    "zoneId": zone_id,
                    "instruction": str(attrs.get("instruction") or "").strip()[:MAX_INSTRUCTION_CHARS],
                    "phase": str(attrs.get("phase") or "pending"),
                    "color": attrs.get("color", 0),
                    "text": text,
                    "paragraphText": paragraph_text,
                    "blockId": block_id,
                    "ts": attrs.get("ts"),
                }
            else:
                zones[zone_id]["text"] += text
    return [zones[z] for z in order]


def extract_raw_instructions(block_text: str) -> list[str]:
    return [m.group(1).strip() for m in INSTRUCTION_RE.finditer(block_text or "") if m.group(1).strip()]


def clean_zone_text(raw: str) -> str:
    """Normalize a model response into inline prose suitable for a paragraph zone.

    Single-line output collapses to one line; responses with blank-line paragraph
    breaks keep those breaks (used by the multiple-paragraphs / massive-text sizes).
    """
    text = (raw or "").strip()
    fence = re.match(r"^```[a-zA-Z0-9_-]*\s*\n?(.*?)\n?```$", text, re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    if re.search(r"\n\s*\n", text):
        paras = [re.sub(r"[ \t]+", " ", p).strip() for p in re.split(r"\n\s*\n+", text)]
        return "\n\n".join(p for p in paras if p)
    return re.sub(r"\s+", " ", text).strip()


def clean_prompt_response(raw: str) -> str:
    """Keep paragraph breaks for the floating prompt-response panel."""
    text = (raw or "").strip()
    fence = re.match(r"^```[a-zA-Z0-9_-]*\s*\n?(.*?)\n?```$", text, re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    return text


def _clip(text: str, max_chars: int) -> str:
    clean = (text or "").strip()
    if len(clean) <= max_chars:
        return clean
    head = max(0, max_chars - 64)
    return clean[:head].rstrip() + "\n...[truncated for context budget]...\n" + clean[-48:].lstrip()


def build_zone_messages(
    *,
    title: str,
    doc_text: str,
    paragraph_text: str,
    instruction: str,
    previous_text: Optional[str] = None,
    size_instruction: Optional[str] = None,
    style_instruction: Optional[str] = None,
    constraint: Optional[str] = None,
    assistant_context: Optional[str] = None,
) -> list[dict[str, str]]:
    """Prompt for one inline zone: uses the whole document plus its containing paragraph.

    ``assistant_context`` carries the document template skills (including its core
    soul skill) and the document's special memory file derived from generated posts.
    """
    clean_instruction = (instruction or "").strip()[:MAX_INSTRUCTION_CHARS]
    clean_size = (size_instruction or "").strip()
    clean_style = (style_instruction or "").strip()
    clean_constraint = (constraint or "").strip()
    system = (
        "You are the inline AI zone engine inside Hermes Writing Studio. "
        "Replace one {instruction} placeholder in a draft with finished prose that reads "
        "seamlessly inside the containing paragraph. Use the whole document for context, "
        "facts, terminology, and voice, and match its tone and tense. "
        "Return only the replacement text for the zone: no braces, no instruction label, "
        "no markdown code fences, and no commentary. "
        "By default keep it concise and self-contained because it sits inline in the paragraph; "
        "if a SIZE CONSTRAINT or STYLE CONSTRAINT is given below, obey it strictly even when "
        "it asks for multiple paragraphs or a long passage (separate paragraphs with blank lines). "
        "Never invent numbers, dates, benchmarks, names, quotes, or causal claims: rely on the draft, "
        "voice samples, generated-post memory, and ground-truth notes; if evidence is missing, write "
        "qualitative analysis or name the gap instead of fabricating a precise fact."
    )
    if (assistant_context or "").strip():
        system += (
            " The draft has a Studio Assistant context: match the VOICE PROFILE from the writer's "
            "own words as the authoritative style target, use template skills as guidance, use "
            "generated-post memory only for continuity/facts, and respect ground-truth notes."
        )
    parts: list[str] = [
        f"DOCUMENT TITLE:\n{title.strip() or 'Untitled Draft'}",
        f"WHOLE DOCUMENT (context):\n{_clip(doc_text, MAX_DOC_CONTEXT_CHARS) or '(empty document)'}",
        f"CONTAINING PARAGRAPH (the zone sits inline here):\n{_clip(paragraph_text, MAX_PARAGRAPH_CONTEXT_CHARS) or '(empty paragraph)'}",
        f"ZONE INSTRUCTION (replace this zone):\n{{{clean_instruction}}}",
    ]
    if (assistant_context or "").strip():
        parts.append(
            "ASSISTANT TEMPLATE & MEMORY (apply this document's core soul, template skills, and memory):\n"
            + _clip(assistant_context or "", 14000)
        )
    if clean_size:
        parts.append(f"SIZE CONSTRAINT (apply to this replacement):\n{clean_size}")
    if clean_style:
        parts.append(f"STYLE CONSTRAINT (apply to this replacement):\n{clean_style}")
    if clean_constraint:
        parts.append(
            "ZONE CONSTRAINT (must keep/include; never drop or contradict this):\n" + _clip(clean_constraint, 700)
        )
    if previous_text and previous_text.strip():
        parts.append(
            "CURRENT ZONE TEXT (this is a regeneration/reroll; produce a noticeably "
            "different or improved alternative, not a verbatim repeat):\n"
            + _clip(previous_text, 1200)
        )
    parts.append("Write only the replacement text for this zone now.")
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": "\n\n".join(parts)},
    ]


def build_zone_payload(doc: Optional[dict[str, Any]]) -> dict[str, Any]:
    """Machine-readable description of the draft's inline AI content blocks.

    Ungenerated blocks appear inline in the draft as ``{instruction}``; the
    payload tells reviewers that those braces are placeholders awaiting
    generation rather than literal prose. Generated blocks carry their current
    text and instruction for context.
    """
    spans = extract_zone_spans(doc)
    zones: list[dict[str, Any]] = []
    pending_count = 0
    for idx, span in enumerate(spans[:60], start=1):
        instruction = str(span.get("instruction") or "").strip()
        phase = str(span.get("phase") or "pending")
        is_pending = phase == "pending"
        if is_pending:
            pending_count += 1
        item: dict[str, Any] = {
            "index": idx,
            "instruction": instruction,
            "placeholder": f"{{{instruction}}}",
            "status": "ungenerated" if is_pending else "generated",
        }
        if is_pending:
            item["meaning"] = (
                "Ungenerated AI content block: {instruction} is a placeholder awaiting generation, "
                "not literal prose, not a typo, and not text to rewrite or remove."
            )
        else:
            item["currentText"] = str(span.get("text") or "").strip()[:500]
        zones.append(item)
    return {
        "zoneCount": len(zones),
        "pendingCount": pending_count,
        "generatedCount": len(zones) - pending_count,
        "zones": zones,
    }


def build_prompt_messages(
    *,
    title: str,
    doc_text: str,
    prompt: str,
    kind: str = "general",
    zone_payload: Optional[dict[str, Any]] = None,
    assistant_context: Optional[str] = None,
) -> list[dict[str, str]]:
    """Prompt for a background editorial request shown in the assistant sidebar."""
    system = (
        "You are Hermes Writing Studio's background editorial assistant. "
        "You can read the user's draft but cannot edit it directly; the user will review "
        "your response in a side panel and can insert it into the draft themselves. "
        "Answer the request directly in clean prose or concise editorial notes. "
        "Do not ask to use tools and do not wrap the whole reply in code fences. "
        "Writing Studio AI content blocks: the draft may contain inline `{instruction}` spans. "
        "These curly-brace spans are UNGENERATED AI content blocks — instructions waiting to be "
        "generated later, NOT literal prose, NOT typos, and NOT braces to rewrite or delete. "
        "When reviewing, do not critique an ungenerated `{instruction}` as if it were finished "
        "writing; evaluate its placement and whether the instruction is clear enough. "
        "Generated AI blocks are already-written prose produced from such an instruction; "
        "comment on how they fit without treating the instruction label itself as draft prose. "
        "The AI CONTENT BLOCKS payload (when present) lists each block with its status."
    )
    if (kind or "").strip().lower() == "verify":
        system += (
            " This is a factual verification request: quote each factual claim (numbers, dates, "
            "benchmarks, names, quotes, causal statements) and classify it as Supported by the "
            "draft/ground-truth notes, Needs source, or Unsupported/Overstated. Never invent a "
            "source or URL; if a claim has no support, say what evidence would be needed."
        )
    if (assistant_context or "").strip():
        system += (
            " Follow the document's Studio Assistant context: the VOICE PROFILE from the writer's "
            "own words is the authoritative style target; template skills add guidance; generated-post "
            "memory and ground-truth notes are factual continuity, not style targets."
        )
    parts = [
        f"DOCUMENT TITLE:\n{title.strip() or 'Untitled Draft'}",
        f"WHOLE DOCUMENT (context):\n{_clip(doc_text, MAX_DOC_CONTEXT_CHARS) or '(empty document)'}",
    ]
    if (assistant_context or "").strip():
        parts.append(
            "ASSISTANT TEMPLATE & MEMORY (document core soul, template skills, and memory file):\n"
            + _clip(assistant_context or "", 14000)
        )
    if zone_payload and zone_payload.get("zoneCount"):
        parts.append(
            "AI CONTENT BLOCKS (machine-readable; status=ungenerated means the inline "
            "{instruction} placeholder is not prose yet):\n"
            + json.dumps(zone_payload, ensure_ascii=False, indent=2)
        )
    parts.append(f"REQUEST ({kind}):\n{prompt.strip()}")
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": "\n\n".join(parts)},
    ]


def sync_document_zones(storage: Any, doc_id: str, doc: Optional[dict[str, Any]]) -> list[dict[str, Any]]:
    """Persist zone metadata from a saved document and record inline manual edits.

    Pending ``{instruction}`` placeholders only register their zone row. Once a
    zone is generated (or has a current generation), any text that differs from
    the stored current generation is recorded as a manual edit generation, which
    keeps undo history intact for inline typing.
    """
    spans = extract_zone_spans(doc)
    for span in spans:
        zone_id = span["zoneId"]
        instruction = span["instruction"]
        storage.upsert_zone(doc_id, zone_id, instruction)
        if span.get("phase") == "pending":
            continue
        zone = storage.get_zone(zone_id)
        if not zone:
            continue
        text = span.get("text") or ""
        current = next((g for g in zone["generations"] if g["id"] == zone["currentGenerationId"]), None)
        if current is None:
            if text.strip():
                storage.record_manual_zone_edit(doc_id, zone_id, instruction, text)
        elif current["text"] != text.strip():
            # A save carrying an existing generation's text is a history switch or a
            # stale in-flight save from before an undo/redo — never a new manual edit.
            if any(gen["text"] == text.strip() for gen in zone["generations"]):
                continue
            storage.record_manual_zone_edit(doc_id, zone_id, instruction, text)
    return storage.list_zones(doc_id)
