# Hermes Writing Studio

**Co-write long-form essays, articles, and books inside Hermes Desktop — with document templates, a special memory file, voice dictation, and verifiable three-tier authorship provenance (`AIP/0.1`).**

Most AI writing tools trap you in a chatbox. Every time you ask for an edit, you lose your place in the draft; every time you switch agents, the new agent starts blind; and once an AI touches your paragraph, there is no honest record of what came from your mind versus what the model invented.

**Hermes Writing Studio** docks a distraction-free editorial canvas right next to your Hermes chat — or expands into a full-screen studio — where **any** Hermes agent can read, edit, and reframe your draft live while preserving cryptographic and visual attribution of who authored what.

![Hermes Writing Studio split-pane co-writing with Human Reframed and AI Provenance](assets/studio-human-reframed.jpg)

---

## Screenshots

| Full-Screen Studio & Voice Dictation Corpus | `>800`-Character Approval Gate |
| :---: | :---: |
| ![Full-Screen Studio & Dictation](assets/studio-full-dictation.jpg) | ![Approval Gate in Split Pane](assets/studio-approval-gate.jpg) |
| *Dictate rough thoughts directly into the human corpus (`0% AI`), then click **Polish with Agent**.* | *Large replacements (`>800` chars) automatically pause as pending approvals instead of overwriting silently.* |

| Human Idea (Voice Reframed) | Non-Overridable `AIP/0.1` AI Provenance |
| :---: | :---: |
| ![Human Reframed Tooltip](assets/studio-human-reframed.jpg) | ![AI-Origin Tooltip](assets/studio-ai-provenance.jpg) |
| *Reframed dictated concepts keep human attribution with an emerald dotted underline and hover tooltip.* | *Net-new AI phrasing is stamped with non-overridable indigo `AI` badges and agent attribution.* |

---

## Why Writing Studio?

- **Side-by-Side & Full-Screen Editorial Canvas:** Draft in a serif TipTap canvas (`H1–H3`, lists, blockquotes, tables, code, clean formatting) docked beside your active Hermes chat or expanded to full view.
- **Profile-Isolated by Default, Opt-In Cross-Profile Live Context:** By default, each Hermes profile stores its own isolated documents, voice dictations, and inline zone history under its active profile home (`<HERMES_HOME>/writing-studio/studio.db`, resolved via `get_hermes_home()`). When Writing Studio is open, `pre_llm_call` injects `<writing_studio_live_context>` (active draft, outline, current text selection, and recent activity) for the active profile. Turn on the per-profile `shared_profiles` plugin setting (`plugins.entries.writing-studio.settings.shared_profiles: true`, off by default) to explicitly opt in to sharing drafts and live context across profiles when switching agents mid-draft; `db_path` sets an explicit database path. Both are read per profile, never from process-wide environment variables.
- **Voice Dictation as First-Class Human Authorship:** Speak your rough thoughts directly into the studio (transcribed by Hermes' own speech-to-text; no third-party API). Every dictated utterance is stored in `SentenceCorpus` as a first-class human idea.
- **Agents Can Reframe Your Ideas Without Stealing Credit:** Agents aren't locked out of user blocks. Ask an agent to tighten, polish, or reframe your dictated thoughts into another voice — as long as the core concepts match your `SentenceCorpus`, the prose **stays human-attributed** and is subtly marked `humanReframed`.
- **Three-Tier `AIP/0.1` Provenance (Non-Overridable):**
  | Tier | Visual Marker | Attribution | How It Happens |
  | :--- | :--- | :--- | :--- |
  | **Human / Reframed** | Clean text (or emerald dotted underline when voice-reframed) | `humanWords` (`0% AI`) | Typed directly, dictated, or agent-reframed from your dictated/typed concepts |
  | **AI-Generated** | Indigo highlight + `AI` badge (`data-ai="true"`) | `aiWords` | Net-new prose, expansions, or filler introduced by an agent (non-overridable `RemoveMarkStep` guard + server-side anti-laundering) |
  | **Copy-Pasted** | Amber highlight + `Pasted` badge (`data-pasted="true"`) | `pastedWords` (excluded from `humanWords`) | External text pasted into the editor — flagged separately because its origin cannot be verified |
- **Fast Batch Edits & Safety Gates:** Agents can rewrite multiple blocks in a single `writing_studio_replace` batch call (`edits: [...]`), while replacements over `800` characters pause for your **Accept / Reject** approval. Every document mutation is recorded in a **SHA-256 hash-chained audit log** with full version snapshots.
- **Inline AI Zones (`{instructions}`):** Type instructions directly inside your prose, e.g. `I was thinking about buying Hasbro stocks. {explain hasbro stock valuations}{make a stupid Hasbro joke}`. Each `{...}` becomes a pastel-highlighted inline AI zone with its own assistant card: **Generate** on demand, **Reroll** for a new take, **Reset** to return the block to its original `{instruction}` placeholder, **Undo/Redo** through generation history, **Restore** any past generation from the history list, and **edit manually at any time** (inline in the draft or in the card's textarea). Every generation receives the whole document plus the containing paragraph as context, and generated text carries `AIP/0.1` AI provenance.
- **Size & Style Templates:** Each zone card has `Size` and `Style` dropdowns that add constraints to the next generation/reroll. Sizes: short sentence, long sentence, few sentences, short paragraph, long paragraph, multiple paragraphs, massive text. Styles ship with Formal, Informal, plus LinkedIn-oriented Thought leader, Storyteller, Contrarian, How-to, Data-driven, and Executive brief. Edit `zone-templates.json` in the plugin folder, or override it per profile with `~/.hermes/writing-studio/zone-templates.json`, or set the `zone_templates` plugin setting to a JSON object (`{ "sizes": [...], "styles": [...] }`); later layers replace the listed `sizes`/`styles` arrays. A template's `maxTokens` controls the generation budget.
- **Background Prompts in the Studio Assistant Sidebar:** Toolbar/rail prompts (review structure, draft next paragraph, **Verify claims**), voice **Polish with Agent**, and inline zone generations run in the background through the plugin's own LLM service — no chat window opens. Responses, inline zone cards, the Studio Assistant form, quick prompt actions, pending approvals, and the outline all live together in the single primary right sidebar (no floating secondary panel); responses are editable and insertable into the draft with one click, and zone undo/redo use compact glyph buttons. **Review structure** and **Draft next paragraph** sit side by side as equal half-width buttons, with **Suggest AI blocks** and **Verify claims** in the row below. Background review prompts receive a machine-readable `AI CONTENT BLOCKS` payload that marks `{instruction}` spans as ungenerated AI placeholders rather than literal prose.
- **Two-Click Delete on Prompt Cards:** Each background prompt card has an `×` control in its upper-right corner. The first click turns it red to ask for confirmation; the second click removes the card and deletes the stored prompt run. The confirmation resets after 3 seconds or when focus leaves the button.
- **Bounded Page Layout:** The full-page Writing Studio route is capped to the viewport with contained scrolling. Sidebar, canvas, and background panes scroll internally and stop at the canvas edge instead of letting the page scroll below it.
- **Relaxed, Serialized Autosave:** Edits are saved after a 2.2 second idle typing pause, not on every keystroke. Saves run one at a time, newer edits queue for the next idle save, and live-sync reloads or polling never overwrite pending typing; the editor also ignores stale local content echoes while focused.
- **Studio Assistant Form, Human Voice Profile, Facts & Template Presets:** The sidebar exposes **Provider**, **Model**, and **Thinking** selectors persisted per document. Provider/model overrides use the host plugin LLM with declared `llm.provider_override` / `llm.model_override` capabilities. Grant them by running `hermes plugins enable writing-studio` in a terminal and approving the capability prompts (review with `hermes plugins capabilities writing-studio`); the amber hint offers **Copy command** and **Retry permission** to re-check consent without reloading. Until granted, generation uses the active route. **Thinking** maps to plugin-owned `writing_studio_<level>` auxiliary tasks that set `reasoning_effort` on the call. **Template** opens a skill picker with an explicit **LinkedIn post** preset; no skill is selected by default, though the bundled `linkedin` skill is available. **Memories** edits a special per-document markdown file under `writing-studio/memories/<doc>.md` containing a **Voice profile** built from your own pasted posts and human-written paragraphs, style signals, generated-post continuity, and **ground-truth fact notes**. Manual edits to AI zones feed the voice profile; auto-refresh rebuilds it as you write. Pasted voice samples and verified facts stay separate from Hermes agent memories; `Verify claims` and every zone prompt use them as ground truth and are told never to invent numbers, dates, or sources.
- **Select → AI Content Block, Suggest AI Blocks & Compare/Constrain Zones:** Select any passage and press **AI block** in the toolbar to replace it with an inline `{instruction}` block (the selected text pre-fills the instruction modal). **Suggest AI blocks** scans the draft for lazy, generic, or unearned analysis and returns exact quotes with suggested instructions; one click converts a quote into a zone in place. Zone cards gain a **Keep / include** constraint field (facts, phrases, or points rerolls must preserve) and a **Compare** panel showing the current generation side by side with any earlier version, with a one-click restore.
- **LinkedIn-Native Output:** The header **LinkedIn** button opens a plain-text post preview with a 3,000-character counter, a **See more** hook preview, blank-line paragraph formatting, and **Copy for LinkedIn** that strips provenance/UI chrome. Ungenerated `{instruction}` blocks are omitted with a warning, while generated prose is included as ready copy. **Verify claims** runs a factual-claim review that labels each claim Supported, Needs source, or Unsupported/Overstated.

- **Portable Provenance Exports:** Export to **Markdown**, **HTML**, or **DOCX** with `AIP/0.1` metadata headers and inline human/reframed/AI/pasted provenance tags intact.

---

## How It Works

```mermaid
flowchart LR
  User["Writer (Type / Dictate / Paste)"] --> Canvas["Writing Studio Canvas (desktop/plugin.js)"]
  Canvas -->|"Live sync + Focus heartbeat"| API["Dashboard API (dashboard/plugin_api.py)"]
  API --> DB[("Profile SQLite Store (<HERMES_HOME>/writing-studio/studio.db)")]
  DB -->|"pre_llm_call (<writing_studio_live_context>)"| AgentA["Active Agent Profile"]
  DB -.->|"Opt-in (shared_profiles setting)"| AgentB["Other Agent Profiles"]
  AgentA -->|"writing_studio_read / replace (batch) / insert"| Authority["DocumentAuthority + AIP/0.1 Classifier"]
  Authority -->|"Human / Reframed / AI / Pasted + SHA-256 Audit"| DB
```

---

## Installation

### From the Hermes Plugin Catalog *(once PR #161605 is merged)*
```bash
hermes plugins install writing-studio
hermes plugins enable writing-studio
```

### From Source (Local or Remote SSH Gateway)
```bash
git clone https://github.com/apoapostolov/hermes-writing-studio.git
cd hermes-writing-studio
npm install
npm run build
npm run install:hermes
# Optional: deploy to a remote Hermes host over SSH
node scripts/install-local.mjs --ssh user@your-hermes-host
```

This repository's default branch is `next`, which carries the 1.0.2 release.

Then enable **Writing Studio** in Hermes Desktop (**Capabilities ▸ Plugins**) or run `hermes plugins enable writing-studio`.

---

## Agent Tools & Shortcuts

- **6 Native Tools:** `writing_studio_get_active`, `writing_studio_list_documents`, `writing_studio_read`, `writing_studio_insert`, `writing_studio_replace` (supports single or batch `edits`), `writing_studio_create_document`
- **1 Hook:** `pre_llm_call` (context injection only while Writing Studio is actively focused; zero overhead on unrelated chats)
- **Keyboard Shortcuts:**
  - `Mod+Alt+W` — Create a new document in Writing Studio
  - `Mod+Alt+D` — Toggle voice dictation in Writing Studio

---

## Development & Verification

```bash
npm run typecheck
npm test
npm run test:py
npm run lint:desktop
```

## License

MIT
