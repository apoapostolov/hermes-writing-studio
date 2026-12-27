"""Document-level Studio Assistant settings: model route, skill templates, and memory file.

Each document can configure:
- provider / model / thinking selections for its studio assistant;
- a template made of one or more Hermes skills, one of which is the core soul of the
  document; a bundled ``linkedin`` skill is available in the picker but no template
  skill is selected by default;
- a special memory file derived from generated posts in that document.

The memory file lives beside the studio database under ``<studio dir>/memories/<doc>.md``
and is separate from the profile's regular agent memories.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

DEFAULT_TEMPLATE_SKILLS: list[str] = []
DEFAULT_CORE_SKILL = ""
_THINKING_LABELS = [
    ("", "Default"),
    ("none", "Off"),
    ("minimal", "Minimal"),
    ("low", "Low"),
    ("medium", "Medium"),
    ("high", "High"),
    ("xhigh", "X High"),
    ("max", "Max"),
    ("ultra", "Ultra"),
]
THINKING_VALUES = tuple(value for value, _label in _THINKING_LABELS if value)
ASSISTANT_PRESETS: list[dict[str, Any]] = [
    {
        "id": "linkedin-post",
        "name": "LinkedIn post",
        "description": "Bundled LinkedIn core soul skill for feed-ready posts: sharp hook, concrete insight, conversational professional voice.",
        "templateSkills": ["linkedin"],
        "coreSkill": "linkedin",
    }
]
_SKILL_BODY_MAX = 6000
_SKILL_CONTEXT_MAX = 11000
_MEMORY_CONTEXT_MAX = 5000


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _clip(text: str, limit: int) -> str:
    clean = (text or "").strip()
    if len(clean) <= limit:
        return clean
    return clean[: max(0, limit - 24)].rstrip() + "\n...[truncated]"


def thinking_levels() -> list[dict[str, str]]:
    return [{"id": value, "label": label} for value, label in _THINKING_LABELS]


def thinking_task_key(level: str) -> Optional[str]:
    clean = (level or "").strip().lower()
    return f"writing_studio_{clean}" if clean in THINKING_VALUES else None


def list_presets() -> list[dict[str, Any]]:
    return [dict(p) for p in ASSISTANT_PRESETS]


def route_capabilities() -> dict[str, bool]:
    """Whether the host has granted this plugin provider/model route overrides."""
    result = {"provider": False, "model": False}
    try:
        from hermes_cli.plugin_capabilities import plugin_capability_granted  # type: ignore

        result["provider"] = bool(plugin_capability_granted("writing-studio", "llm.provider_override"))
        result["model"] = bool(plugin_capability_granted("writing-studio", "llm.model_override"))
    except Exception:
        pass
    return result


def _plugin_dir() -> Path:
    return Path(__file__).resolve().parent.parent


def _bundled_skills_dir() -> Path:
    return _plugin_dir() / "skills"


def _hermes_skills_dir() -> Path:
    try:
        from hermes_constants import get_hermes_home  # type: ignore

        return Path(get_hermes_home()) / "skills"
    except Exception:
        import os

        raw = (os.environ.get("HERMES_HOME") or "").strip()
        return (Path(raw).expanduser() if raw else Path.home() / ".hermes") / "skills"


def _parse_skill_file(path: Path) -> dict[str, str]:
    """Read a SKILL.md: frontmatter name/description plus body content."""
    try:
        raw = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return {}
    name = path.parent.name
    description = ""
    body = raw
    if raw.startswith("---"):
        match = re.match(r"^---\s*\n(.*?)\n---\s*\n?", raw, re.DOTALL)
        if match:
            front = match.group(1)
            body = raw[match.end() :].strip()
            lines = front.splitlines()
            i = 0
            while i < len(lines):
                line = lines[i]
                m = re.match(r"^name:\s*(.+?)\s*$", line)
                if m:
                    name = m.group(1).strip().strip("\"'")
                    i += 1
                    continue
                m = re.match(r"^description:\s*(.*)$", line)
                if m:
                    val = m.group(1).strip()
                    if val in ("|", ">", "|-", ">-"):
                        parts: list[str] = []
                        i += 1
                        while i < len(lines) and (lines[i].startswith(" ") or lines[i].startswith("\t") or not lines[i].strip()):
                            parts.append(lines[i].strip())
                            i += 1
                        description = " ".join(p for p in parts if p).strip()
                        continue
                    description = val.strip("\"'")
                i += 1
    if not description:
        # first non-empty prose line fallback
        for line in body.splitlines():
            clean = line.strip().lstrip("#").strip()
            if clean:
                description = clean[:180]
                break
    return {"name": name, "description": description[:220], "content": body, "raw": raw}


def list_skills() -> list[dict[str, Any]]:
    """Available template skills: Hermes profile skills + plugin bundled skills."""
    rows: dict[str, dict[str, Any]] = {}
    roots: list[tuple[Path, str]] = [(_hermes_skills_dir(), "installed"), (_bundled_skills_dir(), "bundled")]
    for root, source in roots:
        if not root.is_dir():
            continue
        try:
            files = sorted(root.rglob("SKILL.md"))
        except OSError:
            continue
        for skill_md in files:
            parsed = _parse_skill_file(skill_md)
            if not parsed:
                continue
            name = str(parsed.get("name") or skill_md.parent.name).strip()
            if not name or name == "writing-studio" or name in rows:
                continue
            rel = skill_md.parent.relative_to(root)
            category = rel.parts[0] if len(rel.parts) > 1 else ""
            rows[name] = {
                "name": name,
                "description": parsed.get("description") or "",
                "category": category,
                "source": source,
                "path": str(skill_md),
            }
    return sorted(rows.values(), key=lambda r: (0 if r["source"] == "bundled" and r["name"] == "linkedin" else 1, r["name"].lower()))


def resolve_skill(name: str) -> Optional[dict[str, Any]]:
    wanted = (name or "").strip()
    if not wanted:
        return None
    for row in list_skills():
        if row["name"] == wanted or row["name"].lower() == wanted.lower():
            parsed = _parse_skill_file(Path(row["path"]))
            if not parsed:
                return None
            return {**row, "description": parsed.get("description") or row["description"], "content": parsed.get("content") or ""}
    return None


def _safe_doc_id(doc_id: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9_.-]+", "_", (doc_id or "").strip())
    return clean[:120] or "doc_default"


def memory_path(doc_id: str) -> Path:
    try:
        from . import storage as _storage  # package import
    except ImportError:
        import storage as _storage  # type: ignore  # standalone sibling import

    return _storage.resolve_studio_db_path().parent / "memories" / f"{_safe_doc_id(doc_id)}.md"


def _normalize_skills(raw: Any, fallback: list[str]) -> list[str]:
    if raw is None:
        return list(fallback)
    out: list[str] = []
    if isinstance(raw, str):
        raw = [raw]
    if isinstance(raw, list):
        for item in raw:
            name = str(item or "").strip()
            if name and name not in out:
                out.append(name)
    return out


def _memory_meta(
    doc_id: str,
    content: str,
    *,
    auto: bool,
    updated_at: str,
    generated_count: int = 0,
    voice_count: int = 0,
) -> dict[str, Any]:
    path = memory_path(doc_id)
    clean = content or ""
    preview = ""
    for section in ("## Voice profile (from your writing)", "## Information from generated posts"):
        idx = clean.find(section)
        if idx >= 0:
            for line in clean[idx + len(section) :].splitlines():
                stripped = line.strip()
                if stripped.startswith("## "):
                    break
                if stripped and not stripped.startswith("#") and not stripped.startswith(">") and not stripped.startswith("_"):
                    if not stripped.startswith("- Document:") and not stripped.startswith("- Core soul:") and not stripped.startswith("- Template skills:") and not stripped.startswith("- Updated:") and not stripped.startswith("- Generated posts"):
                        preview = stripped.lstrip("- ").strip()
                        break
            if preview:
                break
    if not preview:
        for line in clean.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith(("#", ">", "_")) and not stripped.startswith("- Document:"):
                preview = stripped.lstrip("- ").strip()
                break
    return {
        "path": str(path),
        "filename": path.name,
        "relativePath": f"memories/{path.name}",
        "content": clean,
        "preview": preview[:240],
        "updatedAt": updated_at,
        "auto": bool(auto),
        "generatedCount": generated_count,
        "voiceCount": voice_count,
    }


def _walk_generated_text(doc: Optional[dict[str, Any]]) -> list[str]:
    """Generated prose in the draft: generated zones + text marked aiProvenance."""
    segments: list[str] = []
    if not isinstance(doc, dict):
        return segments

    def add(text: str) -> None:
        clean = re.sub(r"\s+", " ", (text or "")).strip()
        if clean and clean not in segments and not re.fullmatch(r"\{[^{}]+\}", clean):
            segments.append(clean)

    try:
        from . import zone_engine as _zone_mod
    except ImportError:
        try:
            import zone_engine as _zone_mod  # type: ignore
        except Exception:
            _zone_mod = None  # type: ignore
    if _zone_mod is not None:
        for span in _zone_mod.extract_zone_spans(doc):
            if str(span.get("phase") or "") == "generated":
                add(str(span.get("text") or ""))

    def linear(node: Any) -> str:
        if not isinstance(node, dict):
            return ""
        if node.get("type") == "text":
            marks = node.get("marks") or []
            if any(isinstance(m, dict) and m.get("type") == "aiProvenance" for m in marks):
                return str(node.get("text") or "")
            return ""
        if node.get("type") in ("hardBreak",):
            return " "
        return "".join(linear(child) for child in (node.get("content") or []))

    def walk(node: Any) -> None:
        if not isinstance(node, dict):
            return
        if node.get("type") in ("paragraph", "heading", "blockquote", "listItem"):
            ai_text = linear(node).strip()
            if ai_text:
                add(ai_text)
            # nested blocks under listItem/blockquote continue below
        for child in node.get("content") or []:
            walk(child)

    walk(doc)
    return segments


def _generated_zone_texts(storage: Any, doc_id: str) -> list[str]:
    out: list[str] = []
    try:
        zones = storage.list_zones(doc_id)
    except Exception:
        return out
    for zone in zones or []:
        rec = zone.get("record") if isinstance(zone.get("record"), dict) else zone
        text = str((rec or {}).get("currentText") or "").strip()
        if text and text not in out and not re.fullmatch(r"\{[^{}]+\}", text):
            out.append(re.sub(r"\s+", " ", text))
    return out


def _walk_human_text(doc: Optional[dict[str, Any]]) -> list[str]:
    """The writer's own prose in the draft (typed/human/dictated, not AI or pasted)."""
    segments: list[str] = []
    if not isinstance(doc, dict):
        return segments

    def collect(node: Any) -> str:
        if not isinstance(node, dict):
            return ""
        if node.get("type") == "text":
            marks = node.get("marks") or []
            names = {str(m.get("type") or "") for m in marks if isinstance(m, dict)}
            if names & {"aiProvenance", "pastedProvenance", "aiZone"}:
                return ""
            return str(node.get("text") or "")
        if node.get("type") == "hardBreak":
            return " "
        return "".join(collect(child) for child in (node.get("content") or []))

    def walk(node: Any) -> None:
        if not isinstance(node, dict):
            return
        if node.get("type") in ("paragraph", "heading", "blockquote", "listItem"):
            text = re.sub(r"\s+", " ", collect(node)).strip()
            if text and not re.fullmatch(r"\{[^{}]+\}", text) and text not in segments:
                segments.append(text)
        for child in node.get("content") or []:
            walk(child)

    walk(doc)
    return segments


def _manual_zone_edits(storage: Any, doc_id: str) -> list[str]:
    """User-edited zone generations: accepted manual rewrites are voice samples."""
    out: list[str] = []
    try:
        zones = storage.list_zones(doc_id)
    except Exception:
        return out
    for zone in zones or []:
        rec = zone.get("record") if isinstance(zone.get("record"), dict) else zone
        for generation in (rec or {}).get("generations") or []:
            if str(generation.get("source") or "") != "manual":
                continue
            text = re.sub(r"\s+", " ", str(generation.get("text") or "")).strip()
            if text and not re.fullmatch(r"\{[^{}]+\}", text) and text not in out:
                out.append(text)
    return out


def _sample_chunks(raw: str) -> list[str]:
    chunks = []
    for chunk in re.split(r"\n\s*\n", raw or ""):
        clean = re.sub(r"\s+", " ", chunk).strip()
        if clean and clean not in chunks:
            chunks.append(clean)
    return chunks


def _style_signals(samples: list[str]) -> list[str]:
    text = "\n".join(samples).strip()
    if not text:
        return ["- No human voice samples yet. Add past posts in Memories or write human paragraphs in the draft."]
    words = re.findall(r"[A-Za-z0-9’']+", text)
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    sent_count = max(1, len(sentences))
    word_count = max(1, len(words))
    short_sentences = sum(1 for s in sentences if len(re.findall(r"[A-Za-z0-9’']+", s)) < 8)
    contractions = len(re.findall(r"\b\w+['’](?:t|re|ve|ll|d|m)\b", text, flags=re.IGNORECASE))
    questions = text.count("?")
    first_person = len(re.findall(r"\b(?:I|I'm|I've|I'd|I'll|me|my|we|our)\b", text))
    emojis = len(re.findall(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]", text))
    return [
        f"- Rhythm: about {word_count / sent_count:.1f} words per sentence across {len(samples)} sample(s).",
        f"- Short-sentence share: {round(short_sentences / sent_count * 100)}% under 8 words; questions: {questions}.",
        f"- Contractions: {contractions} ({round(contractions / word_count * 100, 1)} per 100 words); first-person references: {first_person}.",
        f"- Emoji: {emojis} across samples.",
        "- Use these samples as the voice target: borrow rhythm, vocabulary, bluntness, and formatting; never copy their exact claims into new analysis.",
    ]


def _voice_profile_parts(
    *,
    doc: Optional[dict[str, Any]],
    storage: Any,
    doc_id: str,
    voice_samples: str,
) -> tuple[list[str], list[str], list[str]]:
    pasted = _sample_chunks(voice_samples)
    human_doc = _walk_human_text(doc)
    manual = _manual_zone_edits(storage, doc_id)
    combined: list[str] = []
    for item in [*pasted, *human_doc, *manual]:
        if item and item not in combined:
            combined.append(item)
    samples_for_file = combined[:8]
    return samples_for_file, _style_signals(combined), combined


def build_memory_content(
    *,
    doc_id: str,
    title: str,
    doc: Optional[dict[str, Any]],
    storage: Any,
    template_skills: list[str],
    core_skill: str,
    voice_samples: str = "",
    fact_notes: str = "",
) -> tuple[str, int, int]:
    segments = _walk_generated_text(doc)
    for text in _generated_zone_texts(storage, doc_id):
        if text not in segments:
            segments.append(text)
    segments = segments[:8]
    voice_items, signals, all_voice = _voice_profile_parts(
        doc=doc, storage=storage, doc_id=doc_id, voice_samples=voice_samples
    )
    now = _utc_now()
    lines = [
        "# Studio Memory",
        "",
        "> Special Writing Studio memory file. The voice profile is derived from your own writing; the generated-post section is continuity context only and must not drive your style.",
        "",
        f"- Document: {title or doc_id}",
        f"- Core soul: {core_skill or 'none'}",
        f"- Template skills: {', '.join(template_skills) if template_skills else 'none'}",
        f"- Updated: {now}",
        f"- Voice samples captured: {len(all_voice)}",
        f"- Generated posts captured: {len(segments)}",
        "",
        "## Voice profile (from your writing)",
        "### Style signals",
        *signals,
        "### Voice samples (your words)",
    ]
    if voice_items:
        for sample in voice_items:
            lines.append(f"- {_clip(sample, 520)}")
    else:
        lines.append("- No human voice samples yet. Add past posts in Memories or write human paragraphs here.")
    lines += [
        "",
        "## Information from generated posts",
        "Use these for continuity and facts only; do not imitate AI phrasing.",
    ]
    if segments:
        for seg in segments:
            lines.append(f"- {_clip(seg, 420)}")
    else:
        lines.append("- No generated posts yet. Generate an inline AI zone or draft a section to populate this section.")
    lines += ["", "## Ground-truth notes"]
    notes = (fact_notes or "").strip()
    if notes:
        for line in notes.splitlines():
            lines.append(f"- {line.strip()}" if line.strip() else "")
    else:
        lines.append("- No fact notes yet. Add verified facts, figures, and sources in Memories.")
    lines.append("")
    return "\n".join(lines), len(segments), len(all_voice)


def _default_row() -> dict[str, Any]:
    return {
        "doc_id": "",
        "provider": "",
        "model": "",
        "thinking": "",
        "template_skills": list(DEFAULT_TEMPLATE_SKILLS),
        "core_skill": DEFAULT_CORE_SKILL,
        "voice_samples": "",
        "fact_notes": "",
        "memory_text": "",
        "memory_updated_at": "",
        "memory_auto": 1,
        "updated_at": "",
    }


def _row_from_storage(storage: Any, doc_id: str) -> dict[str, Any]:
    row = None
    try:
        row = storage.get_document_assistant(doc_id)
    except Exception:
        row = None
    base = _default_row()
    base["doc_id"] = doc_id
    if isinstance(row, dict):
        for key in (
            "provider", "model", "thinking", "template_skills", "core_skill",
            "voice_samples", "fact_notes", "memory_text", "memory_updated_at",
            "memory_auto", "updated_at",
        ):
            if key in row and row[key] is not None:
                base[key] = row[key]
    skills = base.get("template_skills")
    if isinstance(skills, str):
        try:
            skills = json.loads(skills)
        except Exception:
            skills = []
    skills = _normalize_skills(skills, DEFAULT_TEMPLATE_SKILLS)
    core = str(base.get("core_skill") or "").strip()
    if skills and core not in skills:
        core = skills[0]
    if not skills and not core:
        core = ""
    base["template_skills"] = skills
    base["core_skill"] = core
    base["memory_auto"] = bool(base.get("memory_auto", 1))
    return base


def _public_config(doc_id: str, row: dict[str, Any], memory: dict[str, Any]) -> dict[str, Any]:
    return {
        "docId": doc_id,
        "provider": str(row.get("provider") or ""),
        "model": str(row.get("model") or ""),
        "thinking": str(row.get("thinking") or ""),
        "templateSkills": list(row.get("template_skills") or []),
        "coreSkill": str(row.get("core_skill") or ""),
        "voiceSamples": str(row.get("voice_samples") or ""),
        "factNotes": str(row.get("fact_notes") or ""),
        "memory": memory,
        "updatedAt": str(row.get("updated_at") or ""),
        "thinkingLevels": thinking_levels(),
        "routeCapabilities": route_capabilities(),
    }


def ensure_memory(
    storage: Any,
    doc_id: str,
    title: str,
    doc: Optional[dict[str, Any]],
    row: dict[str, Any],
    *,
    derive_if_missing: bool = True,
) -> dict[str, Any]:
    path = memory_path(doc_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_file():
        try:
            content = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            content = str(row.get("memory_text") or "")
    elif derive_if_missing:
        content, count, voice_count = build_memory_content(
            doc_id=doc_id,
            title=title,
            doc=doc,
            storage=storage,
            template_skills=list(row.get("template_skills") or []),
            core_skill=str(row.get("core_skill") or ""),
            voice_samples=str(row.get("voice_samples") or ""),
            fact_notes=str(row.get("fact_notes") or ""),
        )
        try:
            path.write_text(content, encoding="utf-8")
        except OSError:
            pass
        row["memory_text"] = content
        row["memory_updated_at"] = _utc_now()
        row["updated_at"] = row.get("updated_at") or row["memory_updated_at"]
    else:
        content = str(row.get("memory_text") or "")
    generated_count = _count_generated_posts(storage, doc_id, doc)
    _voice_items, _signals, all_voice = _voice_profile_parts(
        doc=doc,
        storage=storage,
        doc_id=doc_id,
        voice_samples=str(row.get("voice_samples") or ""),
    )
    return _memory_meta(
        doc_id,
        content,
        auto=bool(row.get("memory_auto", True)),
        updated_at=str(row.get("memory_updated_at") or ""),
        generated_count=generated_count,
        voice_count=len(all_voice),
    )


def _count_generated_posts(storage: Any, doc_id: str, doc: Optional[dict[str, Any]]) -> int:
    count = len(_walk_generated_text(doc))
    for text in _generated_zone_texts(storage, doc_id):
        # zone prose already in doc is counted once; include storage-only zones too
        if not any(text[:60] == existing[:60] for existing in _walk_generated_text(doc)):
            count += 1
    return count


def load_assistant(storage: Any, doc_id: str, doc: Optional[dict[str, Any]], title: str) -> dict[str, Any]:
    row = _row_from_storage(storage, doc_id)
    memory = ensure_memory(storage, doc_id, title, doc, row, derive_if_missing=True)
    # Persist auto-created empty/default row only when memory was created, so generated
    # posts can update it; reading never errors when the DB is read-only.
    try:
        storage.save_document_assistant(
            doc_id,
            provider=row["provider"],
            model=row["model"],
            thinking=row["thinking"],
            template_skills=row["template_skills"],
            core_skill=row["core_skill"],
            voice_samples=row["voice_samples"],
            fact_notes=row["fact_notes"],
            memory_text=memory["content"],
            memory_updated_at=memory["updatedAt"],
            memory_auto=memory["auto"],
        )
    except Exception:
        pass
    return _public_config(doc_id, row, memory)


def update_assistant(
    storage: Any,
    doc_id: str,
    doc: Optional[dict[str, Any]],
    title: str,
    patch: dict[str, Any],
) -> dict[str, Any]:
    row = _row_from_storage(storage, doc_id)
    if "provider" in patch and patch["provider"] is not None:
        row["provider"] = str(patch["provider"]).strip()[:120]
    if "model" in patch and patch["model"] is not None:
        row["model"] = str(patch["model"]).strip()[:200]
    if "thinking" in patch and patch["thinking"] is not None:
        row["thinking"] = str(patch["thinking"]).strip()[:40]
    if "templateSkills" in patch and patch["templateSkills"] is not None:
        row["template_skills"] = _normalize_skills(patch["templateSkills"], [])
    if "coreSkill" in patch and patch["coreSkill"] is not None:
        row["core_skill"] = str(patch["coreSkill"]).strip()[:200]
    if "voiceSamples" in patch and patch["voiceSamples"] is not None:
        row["voice_samples"] = str(patch["voiceSamples"])[:40000]
    if "factNotes" in patch and patch["factNotes"] is not None:
        row["fact_notes"] = str(patch["factNotes"])[:40000]
    skills = row["template_skills"]
    core = row["core_skill"]
    if core and core not in skills:
        skills = [core, *skills]
    if not core and skills:
        core = skills[0]
    row["template_skills"] = skills
    row["core_skill"] = core
    if row.get("memory_auto", True):
        memory = ensure_memory(storage, doc_id, title, doc, row, derive_if_missing=False)
        content, generated_count, voice_count = build_memory_content(
            doc_id=doc_id,
            title=title,
            doc=doc,
            storage=storage,
            template_skills=skills,
            core_skill=core,
            voice_samples=str(row.get("voice_samples") or ""),
            fact_notes=str(row.get("fact_notes") or ""),
        )
        path = memory_path(doc_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            path.write_text(content, encoding="utf-8")
        except OSError:
            pass
        now = _utc_now()
        row["memory_text"] = content
        row["memory_updated_at"] = now
        memory = _memory_meta(
            doc_id, content, auto=True, updated_at=now, generated_count=generated_count, voice_count=voice_count
        )
    else:
        memory = ensure_memory(storage, doc_id, title, doc, row, derive_if_missing=False)
    storage.save_document_assistant(
        doc_id,
        provider=row["provider"],
        model=row["model"],
        thinking=row["thinking"],
        template_skills=skills,
        core_skill=core,
        voice_samples=row["voice_samples"],
        fact_notes=row["fact_notes"],
        memory_text=memory["content"],
        memory_updated_at=memory["updatedAt"],
        memory_auto=memory["auto"],
    )
    return _public_config(doc_id, row, memory)


def set_memory_content(storage: Any, doc_id: str, content: str) -> dict[str, Any]:
    row = _row_from_storage(storage, doc_id)
    path = memory_path(doc_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    clean = content or ""
    try:
        path.write_text(clean, encoding="utf-8")
    except OSError:
        pass
    now = _utc_now()
    row["memory_text"] = clean
    row["memory_updated_at"] = now
    row["memory_auto"] = False
    storage.save_document_assistant(
        doc_id,
        provider=row["provider"],
        model=row["model"],
        thinking=row["thinking"],
        template_skills=row["template_skills"],
        core_skill=row["core_skill"],
        voice_samples=row["voice_samples"],
        fact_notes=row["fact_notes"],
        memory_text=clean,
        memory_updated_at=now,
        memory_auto=False,
    )
    return _public_config(
        doc_id,
        row,
        _memory_meta(doc_id, clean, auto=False, updated_at=now, generated_count=0, voice_count=0),
    )


def refresh_memory(
    storage: Any,
    doc_id: str,
    doc: Optional[dict[str, Any]],
    title: str,
    *,
    only_if_auto: bool = False,
) -> dict[str, Any]:
    row = _row_from_storage(storage, doc_id)
    if only_if_auto and not row.get("memory_auto", True):
        return ensure_memory(storage, doc_id, title, doc, row, derive_if_missing=False)
    content, count, voice_count = build_memory_content(
        doc_id=doc_id,
        title=title,
        doc=doc,
        storage=storage,
        template_skills=list(row.get("template_skills") or []),
        core_skill=str(row.get("core_skill") or ""),
        voice_samples=str(row.get("voice_samples") or ""),
        fact_notes=str(row.get("fact_notes") or ""),
    )
    path = memory_path(doc_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        path.write_text(content, encoding="utf-8")
    except OSError:
        pass
    now = _utc_now()
    row["memory_text"] = content
    row["memory_updated_at"] = now
    storage.save_document_assistant(
        doc_id,
        provider=row["provider"],
        model=row["model"],
        thinking=row["thinking"],
        template_skills=row["template_skills"],
        core_skill=row["core_skill"],
        voice_samples=row["voice_samples"],
        fact_notes=row["fact_notes"],
        memory_text=content,
        memory_updated_at=now,
        memory_auto=True,
    )
    return _public_config(
        doc_id,
        row,
        _memory_meta(doc_id, content, auto=True, updated_at=now, generated_count=count, voice_count=voice_count),
    )


def delete_memory_file(doc_id: str) -> None:
    try:
        memory_path(doc_id).unlink(missing_ok=True)
    except OSError:
        pass


def prompt_context(
    storage: Any,
    doc_id: str,
    doc: Optional[dict[str, Any]],
    title: str,
) -> dict[str, Any]:
    """Template skills + special memory file, compiled for generation prompts."""
    row = _row_from_storage(storage, doc_id)
    memory = ensure_memory(storage, doc_id, title, doc, row, derive_if_missing=True)
    skills = list(row.get("template_skills") or [])
    core = str(row.get("core_skill") or "")
    parts: list[str] = []
    if skills:
        parts.append(f"Core soul skill: {core or 'none'}")
        ordered = ([core] if core else []) + [s for s in skills if s != core]
        for skill_name in ordered:
            resolved = resolve_skill(skill_name)
            label = "CORE SOUL" if skill_name == core else "TEMPLATE SKILL"
            if resolved:
                body = _clip(resolved.get("content") or "", _SKILL_BODY_MAX)
                parts.append(f"--- {label}: {skill_name} ---\n{body}")
            else:
                parts.append(f"--- {label}: {skill_name} ---\n(Skill {skill_name!r} is not installed in this profile.)")
    if memory.get("content"):
        parts.append(
            "--- DOCUMENT MEMORY & VOICE PROFILE "
            + f"({memory.get('relativePath')}) ---\n"
            + "Treat the Voice profile (from the writer's own words) as the authoritative style target. "
            + "Use Information from generated posts for continuity/facts only, never as style imitation. "
            + "Treat Ground-truth notes as verified facts; do not invent numbers, sources, or quotes.\n"
            + _clip(memory["content"], _MEMORY_CONTEXT_MAX)
        )
    context = _clip("\n\n".join(parts), _SKILL_CONTEXT_MAX + _MEMORY_CONTEXT_MAX + 600)
    return {
        "promptContext": context,
        "provider": str(row.get("provider") or ""),
        "model": str(row.get("model") or ""),
        "thinking": str(row.get("thinking") or ""),
        "templateSkills": skills,
        "coreSkill": core,
        "memory": memory,
    }
