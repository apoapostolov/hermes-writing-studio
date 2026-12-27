import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PromptRun, ZoneGeneration } from '../api/studio-api.ts';
import type { ZoneItem } from '../hooks/useZones.ts';
import { CloseIcon, HistoryIcon, RedoIcon, ResetIcon, UndoIcon, WandIcon } from './Icons.tsx';
import type { ZoneTemplates } from '../shared/zoneTemplates.ts';

interface FloatingPromptPanelProps {
  open: boolean;
  zones: ZoneItem[];
  templates: ZoneTemplates;
  focusedZoneId: string | null;
  onClose: () => void;
  onFocusZone: (zoneId: string) => void;
  onGenerateZone: (zone: ZoneItem) => void;
  onGenerateAll: () => void;
  onUndoZone: (zoneId: string) => void;
  onRedoZone: (zoneId: string) => void;
  onResetZone: (zoneId: string) => void;
  onEditZone: (zoneId: string, instruction: string, text: string) => void;
  onTemplateChange: (zoneId: string, sizeId: string, styleId: string) => void;
  onSelectGeneration: (zoneId: string, generationId: string) => void;
  promptRuns: PromptRun[];
  onCopyPrompt: (text: string) => void;
  onInsertPrompt: (text: string) => void;
}

function formatClock(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function previewText(text: string, max = 64): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

interface ZoneCardProps {
  zone: ZoneItem;
  templates: ZoneTemplates;
  focused: boolean;
  onFocus: () => void;
  onGenerate: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onReset: () => void;
  onEditText: (text: string) => void;
  onTemplateChange: (sizeId: string, styleId: string) => void;
  onSelectGeneration: (generationId: string) => void;
}

const ZoneCard: React.FC<ZoneCardProps> = ({
  zone,
  templates,
  focused,
  onFocus,
  onGenerate,
  onUndo,
  onRedo,
  onReset,
  onEditText,
  onTemplateChange,
  onSelectGeneration,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [draft, setDraft] = useState(zone.text);
  const editingRef = useRef(false);
  const editTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (focused) {
      cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [focused]);

  useEffect(() => {
    if (!editingRef.current) setDraft(zone.text);
  }, [zone.text]);

  useEffect(() => {
    return () => {
      if (editTimerRef.current) window.clearTimeout(editTimerRef.current);
    };
  }, []);

  const scheduleEdit = (value: string) => {
    if (editTimerRef.current) window.clearTimeout(editTimerRef.current);
    editTimerRef.current = window.setTimeout(() => {
      editTimerRef.current = null;
      onEditText(value);
    }, 260);
  };

  const flushEdit = () => {
    if (editTimerRef.current) {
      window.clearTimeout(editTimerRef.current);
      editTimerRef.current = null;
    }
    if (draft !== zone.text) onEditText(draft);
  };

  const pending = zone.phase !== 'generated';
  const generations = zone.generations;
  const currentGenId = zone.record?.currentGenerationId ?? null;

  return (
    <div
      ref={cardRef}
      className={`hws-zone-card${focused ? ' is-focused' : ''}${pending ? ' is-pending' : ''}`}
      data-zone-color={zone.color % 6}
      data-zone-id={zone.zoneId}
      onClick={onFocus}
      role="group"
      aria-label={`AI zone: ${zone.instruction}`}
    >
      <div className="hws-zone-card-head">
        <span className="hws-zone-chip" aria-hidden="true">
          ✦
        </span>
        <div className="hws-zone-title">
          <span className="hws-zone-instruction">{zone.instruction}</span>
          <span className="hws-zone-meta">
            {pending
              ? 'Pending — generate this inline zone'
              : `AI zone · ${generations.length} generation${generations.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <span className={`hws-zone-state${zone.busy ? ' is-busy' : ''}`}>
          {zone.busy ? 'Working…' : pending ? 'Draft' : `v${zone.record?.currentIndex !== undefined && zone.record.currentIndex >= 0 ? zone.record.currentIndex + 1 : generations.length}`}
        </span>
      </div>

      {zone.error && (
        <p className="hws-fp-error" role="alert">
          {zone.error}
        </p>
      )}

      <div className="hws-zone-template-row">
        <label className="hws-zone-template-field">
          <span className="hws-zone-template-label">Size</span>
          <select
            className="hws-zone-template-select"
            aria-label={`Size template for ${zone.instruction}`}
            value={zone.sizeId}
            onChange={(e) => onTemplateChange(e.target.value, zone.styleId)}
          >
            <option value="">Auto</option>
            {templates.sizes.map((tpl) => (
              <option key={tpl.id} value={tpl.id} title={tpl.instruction}>
                {tpl.label}
              </option>
            ))}
          </select>
        </label>
        <label className="hws-zone-template-field">
          <span className="hws-zone-template-label">Style</span>
          <select
            className="hws-zone-template-select"
            aria-label={`Style template for ${zone.instruction}`}
            value={zone.styleId}
            onChange={(e) => onTemplateChange(zone.sizeId, e.target.value)}
          >
            <option value="">Default</option>
            {templates.styles.map((tpl) => (
              <option key={tpl.id} value={tpl.id} title={tpl.instruction}>
                {tpl.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {pending ? (
        <div className="hws-zone-placeholder">
          <code>{`{${zone.instruction}}`}</code>
        </div>
      ) : (
        <label className="hws-zone-edit-label">
          <span className="hws-visually-hidden">{`Edit AI zone: ${zone.instruction}`}</span>
          <textarea
            className="hws-zone-textarea"
            rows={Math.min(8, Math.max(3, Math.ceil(draft.length / 42)))}
            value={draft}
            placeholder="Generated text appears here — edit manually at any time..."
            onFocus={() => {
              editingRef.current = true;
            }}
            onBlur={() => {
              editingRef.current = false;
              flushEdit();
            }}
            onChange={(e) => {
              const value = e.target.value;
              setDraft(value);
              scheduleEdit(value);
            }}
          />
        </label>
      )}

      <div className="hws-zone-actions">
        <button
          type="button"
          className={`hws-btn hws-fp-btn ${pending ? 'hws-btn-primary' : 'hws-fp-tonal'}`}
          aria-disabled={zone.busy}
          onClick={(e) => {
            e.stopPropagation();
            if (!zone.busy) onGenerate();
          }}
        >
          <WandIcon />
          <span>{pending ? 'Generate' : 'Reroll'}</span>
        </button>
        <button
          type="button"
          className="hws-btn hws-fp-btn"
          aria-label="Reset zone to original instruction"
          title={`Reset to {${zone.instruction}}`}
          aria-disabled={zone.busy || pending}
          onClick={(e) => {
            e.stopPropagation();
            if (!zone.busy && !pending) onReset();
          }}
        >
          <ResetIcon />
          <span>Reset</span>
        </button>
        <button
          type="button"
          className="hws-btn hws-fp-btn"
          aria-label="Undo to previous generation"
          title="Undo to previous generation"
          aria-disabled={zone.busy || !zone.canUndo}
          onClick={(e) => {
            e.stopPropagation();
            if (!zone.busy && zone.canUndo) onUndo();
          }}
        >
          <UndoIcon />
          <span>Undo</span>
        </button>
        <button
          type="button"
          className="hws-btn hws-fp-btn"
          aria-label="Redo to next generation"
          title="Redo to next generation"
          aria-disabled={zone.busy || !zone.canRedo}
          onClick={(e) => {
            e.stopPropagation();
            if (!zone.busy && zone.canRedo) onRedo();
          }}
        >
          <RedoIcon />
          <span>Redo</span>
        </button>
        <button
          type="button"
          className="hws-btn hws-fp-btn"
          aria-expanded={historyOpen}
          aria-label="Toggle generation history"
          title="Generation history"
          aria-disabled={generations.length === 0}
          onClick={(e) => {
            e.stopPropagation();
            if (generations.length > 0) setHistoryOpen((v) => !v);
          }}
        >
          <HistoryIcon />
          <span>{generations.length}</span>
        </button>
      </div>

      {historyOpen && generations.length > 0 && (
        <ol className="hws-zone-history" aria-label={`Generation history for ${zone.instruction}`}>
          {[...generations].reverse().map((gen: ZoneGeneration) => {
            const active = gen.id === currentGenId;
            return (
              <li key={gen.id} className={`hws-history-item${active ? ' is-active' : ''}`}>
                <div className="hws-history-meta">
                  <span className="hws-history-rev">v{gen.seq}</span>
                  <span className={`hws-history-source is-${gen.source}`}>{gen.source}</span>
                  <span className="hws-history-time">{formatClock(gen.createdAt)}</span>
                  {active ? (
                    <span className="hws-history-current">current</span>
                  ) : (
                    <button
                      type="button"
                      className="hws-btn hws-fp-mini"
                      aria-disabled={zone.busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!zone.busy) onSelectGeneration(gen.id);
                      }}
                    >
                      Restore
                    </button>
                  )}
                </div>
                <p className="hws-history-preview">{previewText(gen.text, 120)}</p>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
};

interface PromptCardProps {
  run: PromptRun;
  onCopy: (text: string) => void;
  onInsert: (text: string) => void;
}

const PromptCard: React.FC<PromptCardProps> = ({ run, onCopy, onInsert }) => {
  const [draft, setDraft] = useState(run.response || '');

  useEffect(() => {
    if (run.response && run.response !== draft) {
      setDraft((prev) => (prev.trim() ? prev : run.response || ''));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.response]);

  const running = run.status === 'running';
  const failed = run.status === 'error';
  return (
    <div className="hws-prompt-card" data-kind={run.kind}>
      <div className="hws-prompt-card-head">
        <span className="hws-prompt-kind">{run.kind || 'prompt'}</span>
        <span className="hws-prompt-time">{formatClock(run.completedAt || run.createdAt)}</span>
      </div>
      <p className="hws-prompt-request">{run.prompt}</p>
      {running && (
        <p className="hws-prompt-running" aria-live="polite">
          Running in background — no chat opened…
        </p>
      )}
      {failed && (
        <p className="hws-fp-error" role="alert">
          {run.error || 'Background prompt failed.'}
        </p>
      )}
      {!running && !failed && (
        <>
          <label className="hws-zone-edit-label">
            <span className="hws-visually-hidden">Background prompt response</span>
            <textarea
              className="hws-prompt-response"
              rows={Math.min(10, Math.max(3, Math.ceil(draft.length / 40)))}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <div className="hws-zone-actions">
            <button
              type="button"
              className="hws-btn hws-btn-primary hws-fp-btn"
              aria-disabled={!draft.trim()}
              onClick={() => draft.trim() && onInsert(draft)}
            >
              Insert into draft
            </button>
            <button
              type="button"
              className="hws-btn hws-fp-btn"
              aria-disabled={!draft.trim()}
              onClick={() => draft.trim() && onCopy(draft)}
            >
              Copy
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export const FloatingPromptPanel: React.FC<FloatingPromptPanelProps> = ({
  open,
  zones,
  templates,
  focusedZoneId,
  onClose,
  onFocusZone,
  onGenerateZone,
  onGenerateAll,
  onUndoZone,
  onRedoZone,
  onResetZone,
  onEditZone,
  onTemplateChange,
  onSelectGeneration,
  promptRuns,
  onCopyPrompt,
  onInsertPrompt,
}) => {
  if (!open) return null;

  const pendingCount = useMemo(() => zones.filter((z) => z.phase !== 'generated').length, [zones]);
  const activeRun = promptRuns.find((r) => r.status === 'running') ?? null;
  const latestRun = activeRun ?? promptRuns[0] ?? null;
  const olderRuns = promptRuns.filter((r) => r.id !== latestRun?.id);

  return (
    <aside className="hws-fp" aria-label="Studio assistant panel">
      <header className="hws-fp-head">
        <div className="hws-fp-title">
          <span className="hws-fp-icon" aria-hidden="true">
            <WandIcon />
          </span>
          <div>
            <strong>Studio Assistant</strong>
            <span className="hws-fp-sub">
              {zones.length} inline zone{zones.length === 1 ? '' : 's'} ·{' '}
              {promptRuns.length === 1 ? '1 background prompt' : `${promptRuns.length} background prompts`}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="hws-btn hws-btn-icon hws-fp-close"
          aria-label="Close assistant panel"
          title="Close assistant panel"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>

      <div className="hws-fp-scroll">
        {promptRuns.length > 0 && (
          <section className="hws-fp-section" aria-label="Background prompts">
            <div className="hws-fp-section-head">
              <span>Background prompt</span>
              <span className="hws-fp-count">{promptRuns.length}</span>
            </div>
            {latestRun && <PromptCard key={latestRun.id} run={latestRun} onCopy={onCopyPrompt} onInsert={onInsertPrompt} />}
            {olderRuns.length > 0 && (
              <details className="hws-fp-history-disclosure">
                <summary>Prompt history ({olderRuns.length})</summary>
                <div className="hws-fp-older">
                  {olderRuns.map((run) => (
                    <PromptCard key={run.id} run={run} onCopy={onCopyPrompt} onInsert={onInsertPrompt} />
                  ))}
                </div>
              </details>
            )}
          </section>
        )}

        <section className="hws-fp-section" aria-label="Inline AI zones">
          <div className="hws-fp-section-head">
            <span>Inline zones</span>
            <span className="hws-fp-section-actions">
              {pendingCount > 0 && (
                <button type="button" className="hws-btn hws-fp-mini" onClick={onGenerateAll}>
                  Generate all ({pendingCount})
                </button>
              )}
              <span className="hws-fp-count">{zones.length}</span>
            </span>
          </div>
          {zones.length === 0 ? (
            <div className="hws-fp-empty">
              <p>
                Type an instruction in braces inside your draft, e.g.{' '}
                <code>{'{explain hasbro stock valuations}'}</code>
              </p>
              <p>Each becomes a pastel AI zone with its own generation panel, reroll, undo, history, and manual edits.</p>
            </div>
          ) : (
            <div className="hws-zone-stack">
              {zones.map((zone) => (
                <ZoneCard
                  key={zone.zoneId}
                  zone={zone}
                  templates={templates}
                  focused={focusedZoneId === zone.zoneId}
                  onFocus={() => onFocusZone(zone.zoneId)}
                  onGenerate={() => onGenerateZone(zone)}
                  onUndo={() => onUndoZone(zone.zoneId)}
                  onRedo={() => onRedoZone(zone.zoneId)}
                  onReset={() => onResetZone(zone.zoneId)}
                  onEditText={(text) => onEditZone(zone.zoneId, zone.instruction, text)}
                  onTemplateChange={(sizeId, styleId) => onTemplateChange(zone.zoneId, sizeId, styleId)}
                  onSelectGeneration={(genId) => onSelectGeneration(zone.zoneId, genId)}
                />
              ))}
            </div>
          )}
        </section>

        {promptRuns.length === 0 && zones.length === 0 && (
          <section className="hws-fp-section hws-fp-tips" aria-label="How it works">
            <div className="hws-fp-section-head">
              <span>No chat windows</span>
            </div>
            <p>
              Prompts from the toolbar, voice polish, and the outline rail now run in the background and appear
              right here instead of opening a new chat.
            </p>
          </section>
        )}
      </div>
    </aside>
  );
};
