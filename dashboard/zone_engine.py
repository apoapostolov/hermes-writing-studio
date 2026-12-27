"""Inline AI zones and background prompt helpers for Writing Studio.

Zones are ``{instruction}`` spans inside the document.  The editor marks them
with an ``aiZone`` mark (attrs: zoneId, instruction, phase, color, ts); this
module extracts those spans from TipTap JSON, builds whole-document +
paragraph context for generation, and keeps the persisted zone history in sync
with document saves.
"""

from __future__ import annotations

import re
from typing import Any, Optional

ZONE_MARK = "aiZone"
INSTRUCTION_RE = re.compile(r"\{([^{}\n]{1,280})\}")
MAX_DOC_CONTEXT_CHARS = 16_000
MAX_PARAGRAPH_CONTEXT_CHARS = 3_000
MAX_INSTRUCTION_CHARS = 500
TEXTBLOCK_TYPES = frozenset({"paragraph", "heading", "codeBlock"})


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
    """Normalize a model response into inline prose suitable for a paragraph zone."""
    text = (raw or "").strip()
    fence = re.match(r"^```[a-zA-Z0-9_-]*\s*\n?(.*?)\n?```$", text, re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    text = re.sub(r"\s+", " ", text).strip()
    return text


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
) -> list[dict[str, str]]:
    """Prompt for one inline zone: uses the whole document plus its containing paragraph."""
    clean_instruction = (instruction or "").strip()[:MAX_INSTRUCTION_CHARS]
    system = (
        "You are the inline AI zone engine inside Hermes Writing Studio. "
        "Replace one {instruction} placeholder in a draft with finished prose that reads "
        "seamlessly inside the containing paragraph. Use the whole document for context, "
        "facts, terminology, and voice, and match its tone and tense. "
        "Return only the replacement text for the zone: no braces, no instruction label, "
        "no markdown code fences, and no commentary. Keep it concise and self-contained "
        "because it sits inline in the paragraph."
    )
    parts: list[str] = [
        f"DOCUMENT TITLE:\n{title.strip() or 'Untitled Draft'}",
        f"WHOLE DOCUMENT (context):\n{_clip(doc_text, MAX_DOC_CONTEXT_CHARS) or '(empty document)'}",
        f"CONTAINING PARAGRAPH (the zone sits inline here):\n{_clip(paragraph_text, MAX_PARAGRAPH_CONTEXT_CHARS) or '(empty paragraph)'}",
        f"ZONE INSTRUCTION (replace this zone):\n{{{clean_instruction}}}",
    ]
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


def build_prompt_messages(
    *,
    title: str,
    doc_text: str,
    prompt: str,
    kind: str = "general",
) -> list[dict[str, str]]:
    """Prompt for a background editorial request shown in the floating panel."""
    system = (
        "You are Hermes Writing Studio's background editorial assistant. "
        "You can read the user's draft but cannot edit it directly; the user will review "
        "your response in a side panel and can insert it into the draft themselves. "
        "Answer the request directly in clean prose or concise editorial notes. "
        "Do not ask to use tools and do not wrap the whole reply in code fences."
    )
    parts = [
        f"DOCUMENT TITLE:\n{title.strip() or 'Untitled Draft'}",
        f"WHOLE DOCUMENT (context):\n{_clip(doc_text, MAX_DOC_CONTEXT_CHARS) or '(empty document)'}",
        f"REQUEST ({kind}):\n{prompt.strip()}",
    ]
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
