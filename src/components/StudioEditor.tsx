import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { RemoveMarkStep } from '@tiptap/pm/transform';
import { atom, useValue } from '@hermes/plugin-sdk';
import {
  AiProvenance,
  AIP_MARK,
  BlockId,
  HumanReframed,
  PASTED_MARK,
  PastedProvenance,
  REFRAMED_MARK,
} from '../shared/aip.ts';
import {
  AiZone,
  ZONE_MARK,
  findZoneRange,
  findUnmarkedInstructionRanges,
  makeZoneAttrs,
  zoneColorIndex,
} from '../shared/zones.ts';
import type { ZonePatch } from '../hooks/useZones.ts';
import { outline as extractOutline, provenanceStats, type OutlineItem, type ProvenanceStats } from '../shared/blocks.ts';
import { useStudioVoice } from '../hooks/useStudioVoice.ts';
import { StudioToolbar } from './StudioToolbar.tsx';
import { ModalDialog } from './ModalDialog.tsx';
import { WandIcon } from './Icons.tsx';

export const $dictateTrigger = atom<number>(0);

export function triggerStudioDictation(): void {
  $dictateTrigger.set($dictateTrigger.get() + 1);
}

const nonOverridableAipKey = new PluginKey('nonOverridableAip');

export interface HeadingFocusRequest {
  id: string | null;
  text: string;
  seq: number;
}

export interface ZoneInsertRequest {
  seq: number;
  quote?: string;
  instruction?: string;
}

function findQuoteRangeInDoc(doc: PMNode, quote: string): { from: number; to: number } | null {
  const needle = quote
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|>)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!needle) return null;
  const chars: Array<{ pos: number | null }> = [];
  let norm = '';
  const push = (ch: string, pos: number | null) => {
    if (/\s/.test(ch)) {
      if (norm.endsWith(' ')) return;
      norm += ' ';
      chars.push({ pos: null });
      return;
    }
    norm += ch;
    chars.push({ pos });
  };
  doc.descendants((node, pos) => {
    if (node.isText) {
      if (norm.length && !norm.endsWith(' ')) {
        norm += ' ';
        chars.push({ pos: null });
      }
      const text = node.text || '';
      for (let i = 0; i < text.length; i += 1) push(text[i], pos + i);
    } else if (node.type.name === 'hardBreak') {
      push(' ', null);
    }
  });
  const idx = norm.indexOf(needle);
  if (idx < 0) return null;
  let first = -1;
  let last = -1;
  for (let i = idx; i < idx + needle.length && i < chars.length; i += 1) {
    const pos = chars[i]?.pos;
    if (pos !== null && pos !== undefined) {
      if (first < 0) first = pos;
      last = pos;
    }
  }
  if (first < 0 || last < 0 || last < first) return null;
  return { from: first, to: last + 1 };
}

interface StudioEditorProps {
  docId: string;
  title: string;
  content: Record<string, unknown>;
  stats: ProvenanceStats;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  focusHeadingRequest?: HeadingFocusRequest | null;
  zoneInsertRequest?: ZoneInsertRequest | null;
  onTitleChange: (title: string) => void;
  onChange: (content: Record<string, unknown>, stats: ProvenanceStats) => void;
  onOutlineChange: (outline: OutlineItem[]) => void;
  onSelectionChange?: (selectedText: string) => void;
  onDictationRecorded: (transcript: string) => void;
  onPolishDictated: (transcript: string) => void;
  zonePatches?: Record<string, ZonePatch>;
  onZoneClick?: (zoneId: string) => void;
}

export const StudioEditor: React.FC<StudioEditorProps> = ({
  docId,
  title,
  content,
  stats,
  saveState,
  focusHeadingRequest,
  zoneInsertRequest,
  onTitleChange,
  onChange,
  onOutlineChange,
  onSelectionChange,
  onDictationRecorded,
  onPolishDictated,
  zonePatches,
  onZoneClick,
}) => {
  const editorId = useId();
  const titleInputId = useId();
  const dictateSignal = useValue($dictateTrigger);
  const [provenanceLens, setProvenanceLens] = useState(false);
  const [lastDictated, setLastDictated] = useState('');
  const [aiBlockOpen, setAiBlockOpen] = useState(false);
  const [aiBlockInstruction, setAiBlockInstruction] = useState('');
  const aiBlockRangeRef = useRef<{ from: number; to: number; text: string } | null>(null);
  const appliedZoneInsertSeqRef = useRef(0);
  const selectionCbRef = useRef(onSelectionChange);
  selectionCbRef.current = onSelectionChange;
  const zoneClickCbRef = useRef(onZoneClick);
  zoneClickCbRef.current = onZoneClick;
  const appliedZonePatchesRef = useRef<Record<string, number>>({});
  const recentEmittedJsonRef = useRef<string[]>([]);

  const notifyEditorChange = useCallback(
    (ed: NonNullable<ReturnType<typeof useEditor>>) => {
      const json = ed.getJSON() as Record<string, unknown>;
      const nextStats = provenanceStats(ed.state.doc);
      const serialized = JSON.stringify(json);
      const recent = recentEmittedJsonRef.current;
      if (recent[recent.length - 1] !== serialized) {
        recent.push(serialized);
        if (recent.length > 8) recent.shift();
      }
      onChange(json, nextStats);
      onOutlineChange(extractOutline(ed.state.doc));
    },
    [onOutlineChange, onChange]
  );

  const normalizePendingZones = useCallback(
    (ed: NonNullable<ReturnType<typeof useEditor>>) => {
      const markType = ed.state.schema.marks[ZONE_MARK];
      if (!markType) return;
      const ranges = findUnmarkedInstructionRanges(ed.state.doc);
      if (ranges.length === 0) return;
      let tr = ed.state.tr;
      for (const range of ranges) {
        tr = tr.addMark(range.from, range.to, markType.create(makeZoneAttrs(range.instruction)));
      }
      ed.view.dispatch(tr.setMeta('zoneNormalize', true));
      // onCreate/appendTransaction normalization must persist marks immediately (no user keystroke yet).
      notifyEditorChange(ed);
    },
    [notifyEditorChange]
  );

  const editor = useEditor({
    extensions: [
      AiProvenance,
      AiZone,
      HumanReframed,
      PastedProvenance,
      BlockId,
      StarterKit.configure({
        link: { openOnClick: false, autolink: true },
      }),
      TableKit.configure({ table: { resizable: false } }),
    ],
    content: content || '',
    onCreate: ({ editor: ed }) => {
      normalizePendingZones(ed);
    },
    editorProps: {
      attributes: {
        id: editorId,
        'aria-label': 'Document editor',
      },
      handleClick(view, pos) {
        const mark = view.state.doc
          .resolve(pos)
          .marks()
          .find((m) => m.type.name === ZONE_MARK);
        if (mark && mark.attrs.zoneId) {
          zoneClickCbRef.current?.(String(mark.attrs.zoneId));
        }
        return false;
      },
      handlePaste(view, _event, slice) {
        const pastedMarkType = view.state.schema.marks[PASTED_MARK];
        if (!pastedMarkType) return false;
        const pastedMark = pastedMarkType.create({
          ts: new Date().toISOString(),
          chars: slice.content.textBetween(0, slice.content.size, ' ').length,
        });
        const stampNode = (node: PMNode): PMNode => {
          if (node.isText) {
            const hasProtected = node.marks.some(
              (m) => m.type.name === AIP_MARK || m.type.name === PASTED_MARK
            );
            if (hasProtected) return node;
            return node.mark([...node.marks, pastedMark]);
          }
          if (node.content.size > 0) {
            const children: PMNode[] = [];
            node.content.forEach((child) => children.push(stampNode(child)));
            return node.copy(Fragment.fromArray(children));
          }
          return node;
        };
        const children: PMNode[] = [];
        slice.content.forEach((child) => children.push(stampNode(child)));
        const stampedSlice = new Slice(Fragment.fromArray(children), slice.openStart, slice.openEnd);
        view.dispatch(view.state.tr.replaceSelection(stampedSlice).scrollIntoView());
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      notifyEditorChange(ed);
      normalizePendingZones(ed);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to } = ed.state.selection;
      const text = from < to ? ed.state.doc.textBetween(from, to, ' ').slice(0, 600) : '';
      selectionCbRef.current?.(text);
    },
  });

  // Non-overridable ProseMirror guard: rejects any RemoveMarkStep targeting aiProvenance or pastedProvenance
  useEffect(() => {
    if (!editor || nonOverridableAipKey.get(editor.state)) return;
    const guard = new Plugin({
      key: nonOverridableAipKey,
      filterTransaction(tr) {
        for (const step of tr.steps) {
          if (
            step instanceof RemoveMarkStep &&
            (step.mark.type.name === AIP_MARK || step.mark.type.name === PASTED_MARK)
          ) {
            return false;
          }
        }
        return true;
      },
    });
    const newState = editor.state.reconfigure({
      plugins: [...editor.state.plugins, guard],
    });
    editor.view.updateState(newState);
  }, [editor]);

  // Sync external document updates (initial load, backend restoration, agent edits).
  // While the user is typing, ignore a parent content prop that merely echoes an older
  // local editor snapshot: a lagging render must never reset ProseMirror over fresh keys.
  useEffect(() => {
    if (!editor || !content) return;
    const cur = JSON.stringify(editor.getJSON());
    const next = JSON.stringify(content);
    if (cur !== next) {
      const staleLocalEcho = editor.isFocused && recentEmittedJsonRef.current.includes(next);
      if (!staleLocalEcho) {
        editor.commands.setContent(content, { emitUpdate: false });
        onOutlineChange(extractOutline(editor.state.doc));
      }
    }
    normalizePendingZones(editor);
  }, [content, editor, onOutlineChange, normalizePendingZones]);

  // Apply explicit zone generation / history / panel-edit patches into the editor.
  useEffect(() => {
    if (!editor || !zonePatches) return;
    for (const [zoneId, patch] of Object.entries(zonePatches)) {
      if (appliedZonePatchesRef.current[zoneId] === patch.seq) continue;
      const range = findZoneRange(editor.state.doc, zoneId);
      if (!range) continue;
      appliedZonePatchesRef.current[zoneId] = patch.seq;
      const currentText = editor.state.doc.textBetween(range.from, range.to, ' ');
      if (currentText === patch.text) continue;
      const zoneMarkType = editor.state.schema.marks[ZONE_MARK];
      const aiMarkType = editor.state.schema.marks[AIP_MARK];
      if (!zoneMarkType) continue;
      const existingAttrs = range.mark.attrs || {};
      const existingAi = editor.state.doc
        .resolve(range.from)
        .marks()
        .find((m) => m.type.name === AIP_MARK) ?? null;
      const zoneAttrs = {
        zoneId,
        instruction: patch.instruction || existingAttrs.instruction || '',
        phase: patch.phase || 'generated',
        color:
          typeof existingAttrs.color === 'number' ? existingAttrs.color : zoneColorIndex(zoneId),
        ts: patch.ts,
      };
      const marks = [];
      const resetToPlaceholder = patch.reason === 'reset' || patch.phase === 'pending';
      if (aiMarkType && !resetToPlaceholder) {
        marks.push(
          existingAi ??
            aiMarkType.create({
              agent: 'background',
              action: patch.reason === 'manual' ? 'zone.edit' : 'zone.generate',
              ts: patch.ts,
            })
        );
      }
      marks.push(zoneMarkType.create(zoneAttrs));
      const tr = editor.state.tr.replaceWith(
        range.from,
        range.to,
        editor.state.schema.text(patch.text, marks)
      );
      editor.view.dispatch(tr);
      notifyEditorChange(editor);
    }
  }, [editor, zonePatches, notifyEditorChange]);

  // Scroll/focus requested outline heading inside TipTap
  useEffect(() => {
    if (!editor || !focusHeadingRequest) return;
    let targetPos: number | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'heading') return true;
      if (focusHeadingRequest.id && node.attrs.id === focusHeadingRequest.id) {
        targetPos = pos + 1;
        return false;
      }
      if (targetPos === null && node.textContent === focusHeadingRequest.text) {
        targetPos = pos + 1;
      }
      return true;
    });
    if (targetPos !== null) {
      editor.chain().focus().setTextSelection(targetPos).scrollIntoView().run();
    }
  }, [editor, focusHeadingRequest]);

  const handleVoiceFinal = useCallback(
    (transcript: string) => {
      if (editor) {
        const { from } = editor.state.selection;
        const prevChar = from > 1 ? editor.state.doc.textBetween(from - 1, from, '\n') : '';
        const needsSpace = prevChar.length > 0 && !/\s/.test(prevChar);
        editor
          .chain()
          .focus()
          .insertContent(needsSpace ? ` ${transcript}` : transcript)
          .run();
      }
      setLastDictated((prev) => (prev ? `${prev} ${transcript}` : transcript));
      onDictationRecorded(transcript);
    },
    [editor, onDictationRecorded]
  );

  const voice = useStudioVoice({ onFinalTranscript: handleVoiceFinal });

  // Respond to global command palette / keybind dictation trigger
  useEffect(() => {
    if (dictateSignal > 0) {
      voice.toggle();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dictateSignal]);

  // Reset voice dictation preview on document switch
  useEffect(() => {
    setLastDictated('');
  }, [docId]);

  const clearFormattingSafe = useCallback(() => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    let tr = editor.state.tr;
    editor.state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isText) {
        for (const mark of node.marks) {
          if (
            mark.type.name !== AIP_MARK &&
            mark.type.name !== PASTED_MARK &&
            mark.type.name !== REFRAMED_MARK &&
            mark.type.name !== ZONE_MARK
          ) {
            tr = tr.removeMark(pos, pos + node.nodeSize, mark);
          }
        }
      }
    });
    editor.view.dispatch(tr);
  }, [editor]);

  const replaceRangeWithZone = useCallback(
    (from: number, to: number, instruction: string) => {
      if (!editor) return;
      const clean = instruction.replace(/\s+/g, ' ').trim().slice(0, 260);
      if (!clean) return;
      const docSize = editor.state.doc.content.size;
      const safeFrom = Math.max(0, Math.min(from, docSize));
      const safeTo = Math.max(safeFrom, Math.min(to, docSize));
      const zoneMarkType = editor.state.schema.marks[ZONE_MARK];
      if (!zoneMarkType) return;
      const placeholder = `{${clean}}`;
      const attrs = makeZoneAttrs(clean);
      const tr = editor.state.tr.replaceWith(
        safeFrom,
        safeTo,
        editor.state.schema.text(placeholder, [zoneMarkType.create(attrs)])
      );
      editor.view.dispatch(tr);
      editor.commands.focus();
    },
    [editor]
  );

  const openAiBlockPrompt = useCallback(() => {
    if (!editor) return;
    const { from, to, empty } = editor.state.selection;
    if (empty || to <= from) return;
    const text = editor.state.doc.textBetween(from, to, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return;
    aiBlockRangeRef.current = { from, to, text };
    setAiBlockInstruction(text.slice(0, 220));
    setAiBlockOpen(true);
  }, [editor]);

  const confirmAiBlock = () => {
    const range = aiBlockRangeRef.current;
    if (!range) return;
    replaceRangeWithZone(range.from, range.to, aiBlockInstruction.trim() || range.text);
    aiBlockRangeRef.current = null;
    setAiBlockOpen(false);
    setAiBlockInstruction('');
  };

  useEffect(() => {
    if (!editor || !zoneInsertRequest) return;
    if (zoneInsertRequest.seq === appliedZoneInsertSeqRef.current) return;
    appliedZoneInsertSeqRef.current = zoneInsertRequest.seq;
    let range: { from: number; to: number } | null = null;
    if (zoneInsertRequest.quote) {
      range = findQuoteRangeInDoc(editor.state.doc, zoneInsertRequest.quote);
    } else {
      const { from, to, empty } = editor.state.selection;
      if (!empty && to > from) range = { from, to };
    }
    if (!range) return;
    replaceRangeWithZone(
      range.from,
      range.to,
      zoneInsertRequest.instruction || zoneInsertRequest.quote || 'expand this analysis'
    );
  }, [editor, zoneInsertRequest, replaceRangeWithZone]);

  if (!editor) return null;

  const showVoiceStrip = voice.isListening || voice.isTranscribing || Boolean(voice.error) || Boolean(lastDictated);
  const saveLabel = saveState === 'saving' ? 'Saving...' : saveState === 'error' ? 'Offline' : 'Saved';
  const hasSelection = !editor.state.selection.empty;

  return (
    <div className="hws-main">
      <StudioToolbar
        editor={editor}
        editorId={editorId}
        provenanceLens={provenanceLens}
        onToggleProvenanceLens={() => setProvenanceLens((v) => !v)}
        onClearFormattingSafe={clearFormattingSafe}
        hasSelection={hasSelection}
        onConvertSelection={openAiBlockPrompt}
        voiceSupported={voice.isSupported}
        voiceListening={voice.isListening}
        voiceTranscribing={voice.isTranscribing}
        onToggleVoice={voice.toggle}
      />

      {showVoiceStrip && (
        <div className="hws-voice-strip">
          <div className="hws-voice-text">
            {voice.error ? (
              <span role="alert" style={{ color: 'var(--hws-danger)', fontWeight: 500 }}>
                {voice.error}
              </span>
            ) : voice.isTranscribing ? (
              <span aria-live="polite" style={{ color: 'var(--hws-fg-muted)' }}>
                Transcribing recording...
              </span>
            ) : voice.isListening ? (
              <>
                <span className="hws-voice-dot" aria-hidden="true" />
                <span
                  aria-live="polite"
                  style={{
                    color: voice.interimTranscript ? 'var(--hws-fg)' : 'var(--hws-fg-muted)',
                    fontStyle: voice.interimTranscript ? 'italic' : 'normal',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {voice.interimTranscript ||
                    (voice.engine === 'hermes-relay' ? 'Recording audio for transcription...' : 'Listening live — speak now...')}
                </span>
              </>
            ) : (
              <span style={{ color: 'var(--hws-fg-muted)' }}>Dictation saved to human corpus</span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexShrink: 0 }}>
            {voice.isListening && (
              <button type="button" className="hws-btn" onClick={voice.stop}>
                Stop
              </button>
            )}
            {!voice.isListening && !voice.isTranscribing && lastDictated && (
              <button
                type="button"
                className="hws-btn hws-btn-primary"
                onClick={() => {
                  const text = lastDictated;
                  setLastDictated('');
                  onPolishDictated(text);
                }}
              >
                <WandIcon />
                <span>Polish with Agent</span>
              </button>
            )}
            {!voice.isListening && (lastDictated || voice.error) && (
              <button
                type="button"
                className="hws-btn hws-btn-ghost"
                onClick={() => {
                  setLastDictated('');
                  voice.clearError();
                }}
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      <div className="hws-canvas-scroll hws-tiptap-wrap" data-provenance-lens={provenanceLens ? 'true' : 'false'}>
        <div className="hws-page-header">
          <label htmlFor={titleInputId} className="hws-visually-hidden">
            Document title
          </label>
          <input
            id={titleInputId}
            type="text"
            className="hws-page-title"
            value={title}
            placeholder="Untitled draft"
            onChange={(e) => onTitleChange(e.target.value)}
          />
          <div className="hws-page-meta">
            <span>{stats.words} words</span>
            <span aria-hidden="true">&middot;</span>
            <span>{stats.humanWords} human / {stats.aiWords} AI ({stats.aiPercent}%)</span>
            {stats.pastedWords > 0 && (
              <>
                <span aria-hidden="true">&middot;</span>
                <span>{stats.pastedWords} pasted ({stats.pastedPercent}%)</span>
              </>
            )}
            <span aria-hidden="true">&middot;</span>
            <span>{saveLabel}</span>
          </div>
        </div>

        <EditorContent editor={editor} />
      </div>

      <ModalDialog isOpen={aiBlockOpen} onClose={() => setAiBlockOpen(false)} titleId="hws-ai-block-dialog-title">
        <div className="hws-dialog-header">
          <h3 id="hws-ai-block-dialog-title">Convert selection to AI content block</h3>
          <button type="button" className="hws-btn" onClick={() => setAiBlockOpen(false)}>
            Close
          </button>
        </div>
        <div className="hws-dialog-body">
          <p className="hws-template-help">
            Replace the selected passage with an inline <code>{'{instruction}'}</code> block. Keep your sentence if
            you want it; the selected text becomes the starting instruction—tighten it to say what the AI should write.
          </p>
          <p className="hws-ai-block-selected">
            “{aiBlockRangeRef.current?.text.slice(0, 240) || ''}”
          </p>
          <label className="hws-memory-field">
            <span className="hws-assistant-label">Instruction for the AI block</span>
            <textarea
              className="hws-memory-textarea"
              aria-label="Instruction for the AI content block"
              rows={4}
              value={aiBlockInstruction}
              onChange={(e) => setAiBlockInstruction(e.target.value)}
              placeholder="e.g. explain the valuation logic in my voice with one concrete example"
            />
          </label>
        </div>
        <div className="hws-dialog-footer">
          <button type="button" className="hws-btn" onClick={() => setAiBlockOpen(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="hws-btn hws-btn-primary"
            disabled={!aiBlockInstruction.trim()}
            onClick={confirmAiBlock}
          >
            Convert to AI block
          </button>
        </div>
      </ModalDialog>
    </div>
  );
};
