import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { atom, host, useValue } from '@hermes/plugin-sdk';
import {
  clearStudioFocus,
  deletePromptRun,
  fetchPromptRuns,
  runBackgroundPrompt,
  sendStudioFocus,
  suggestAiBlocks,
  type BlockSuggestion,
  type PromptRun,
} from '../api/studio-api.ts';
import { useDocumentState } from '../hooks/useDocumentState.ts';
import { useZones } from '../hooks/useZones.ts';
import { ApprovalsAuditDialog } from './ApprovalsAuditDialog.tsx';
import { ExportDialog } from './ExportDialog.tsx';
import {
  ColumnsIcon,
  DownloadIcon,
  HistoryIcon,
  MaximizeIcon,
  PanelRightIcon,
  PlusIcon,
  ShieldIcon,
} from './Icons.tsx';
import { NoctowlRail } from './NoctowlRail.tsx';
import { LinkedInDialog } from './LinkedInDialog.tsx';
import { ModalDialog } from './ModalDialog.tsx';
import { StudioEditor, type HeadingFocusRequest, type ZoneInsertRequest } from './StudioEditor.tsx';
import { VersionsDialog } from './VersionsDialog.tsx';

export const $exportDialogSignal = atom<number>(0);

export function triggerExportDialog(): void {
  $exportDialogSignal.set($exportDialogSignal.get() + 1);
}

interface WritingStudioSurfaceProps {
  mode: 'page' | 'pane';
  onOpenFull: () => void;
  onOpenSplit: () => void;
}

export const WritingStudioSurface: React.FC<WritingStudioSurfaceProps> = ({
  mode,
  onOpenFull,
  onOpenSplit,
}) => {
  const docSelectId = useId();
  const exportSignal = useValue($exportDialogSignal);
  const activeProfile = useValue(host.state.profile);

  const state = useDocumentState();
  const zoneState = useZones(state.docId, state.title, state.content, state.savedTick);
  const [auditOpen, setAuditOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [linkedinOpen, setLinkedinOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(mode === 'page');
  const [selectionText, setSelectionText] = useState('');
  const [focusHeading, setFocusHeading] = useState<HeadingFocusRequest | null>(null);
  const [zoneInsertRequest, setZoneInsertRequest] = useState<ZoneInsertRequest | null>(null);
  const zoneInsertSeqRef = useRef(0);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestError, setSuggestError] = useState('');
  const [suggestions, setSuggestions] = useState<BlockSuggestion[]>([]);
  const [focusedZoneId, setFocusedZoneId] = useState<string | null>(null);
  const [promptRuns, setPromptRuns] = useState<PromptRun[]>([]);
  const knownZoneIdsRef = useRef<Set<string>>(new Set());
  const promptRunsDocRef = useRef(state.docId);
  const discardedPromptIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (exportSignal > 0) {
      setExportOpen(true);
    }
  }, [exportSignal]);

  // Publish live focus state + selection to shared backend so any agent immediately sees this document
  useEffect(() => {
    const publish = () => {
      void sendStudioFocus({
        docId: state.docId,
        title: state.title,
        mode,
        selectionText,
        activeProfile: activeProfile || '',
      }).catch(() => undefined);
    };

    const debounce = window.setTimeout(publish, 300);
    const heartbeat = window.setInterval(publish, 25_000);
    return () => {
      window.clearTimeout(debounce);
      window.clearInterval(heartbeat);
    };
  }, [state.docId, state.title, mode, selectionText, activeProfile]);

  useEffect(() => {
    return () => {
      void clearStudioFocus().catch(() => undefined);
    };
  }, []);

  // Load background prompt history for this document
  useEffect(() => {
    promptRunsDocRef.current = state.docId;
    knownZoneIdsRef.current = new Set();
    const target = state.docId;
    let cancelled = false;
    setPromptRuns([]);
    void fetchPromptRuns(target)
      .then((res) => {
        if (cancelled || promptRunsDocRef.current !== target) return;
        setPromptRuns((prev) => {
          const pendingLocal = prev.filter((r) => r.id.startsWith('local_') && r.status === 'running');
          return [...pendingLocal, ...res.runs];
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [state.docId]);

  // Open the floating panel when a new inline zone appears or a document already has zones
  useEffect(() => {
    const currentIds = new Set(zoneState.zones.map((z) => z.zoneId));
    const added = zoneState.zones.filter((z) => !knownZoneIdsRef.current.has(z.zoneId));
    knownZoneIdsRef.current = currentIds;
    if (added.length > 0) {
      setRailOpen(true);
      setFocusedZoneId(added[added.length - 1].zoneId);
    }
  }, [zoneState.zones]);

  const openAssistantForZone = (zoneId: string) => {
    setRailOpen(true);
    setFocusedZoneId(zoneId);
  };

  const handleRunBackgroundPrompt = (
    instruction: string,
    kind = 'general',
    notice = 'Running background prompt...'
  ) => {
    const prompt = instruction.trim();
    if (!prompt) return;
    setRailOpen(true);
    setFocusedZoneId(null);
    state.setStatusMessage(notice);
    const targetDoc = state.docId;
    const localId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const localRun: PromptRun = {
      id: localId,
      docId: targetDoc,
      kind,
      prompt,
      status: 'running',
      createdAt: new Date().toISOString(),
    };
    setPromptRuns((prev) => [localRun, ...prev]);
    void runBackgroundPrompt(targetDoc, prompt, kind)
      .then((res) => {
        if (discardedPromptIdsRef.current.has(localId)) {
          if (res.run?.id) {
            void deletePromptRun(res.run.id).catch(() => undefined);
          }
          return;
        }
        if (promptRunsDocRef.current !== targetDoc) return;
        if (!res.run) return;
        setPromptRuns((prev) => [
          res.run,
          ...prev.filter((r) => r.id !== localId && r.id !== res.run.id),
        ]);
        state.setStatusMessage('Background prompt complete — response ready in the assistant panel.');
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : 'Background prompt failed';
        setPromptRuns((prev) =>
          prev.map((r) => (r.id === localId ? { ...r, status: 'error', error: message } : r))
        );
        state.setStatusMessage(message);
      });
  };

  const handleDeletePromptRun = (runId: string) => {
    if (runId.startsWith('local_')) {
      discardedPromptIdsRef.current.add(runId);
      setPromptRuns((prev) => prev.filter((r) => r.id !== runId));
      return;
    }
    setPromptRuns((prev) => prev.filter((r) => r.id !== runId));
    void deletePromptRun(runId)
      .then(() => {
        state.setStatusMessage('Background prompt deleted.');
      })
      .catch((err) => {
        state.setStatusMessage(err instanceof Error ? err.message : 'Could not delete background prompt.');
      });
  };

  const handleSuggestBlocks = async () => {
    setSuggestLoading(true);
    setSuggestError('');
    setSuggestOpen(true);
    setSuggestions([]);
    try {
      const res = await suggestAiBlocks(state.docId);
      setSuggestions(res.suggestions || []);
    } catch (err) {
      setSuggestError(err instanceof Error ? err.message : 'Could not analyze the draft for AI blocks.');
    } finally {
      setSuggestLoading(false);
    }
  };

  const handleConvertSuggestion = (suggestion: BlockSuggestion) => {
    zoneInsertSeqRef.current += 1;
    setZoneInsertRequest({
      seq: zoneInsertSeqRef.current,
      quote: suggestion.quote,
      instruction: suggestion.instruction,
    });
    setSuggestOpen(false);
    state.setStatusMessage('Converted the proposed passage into an inline AI block. Generate it when ready.');
  };

  const handlePolishDictated = (transcript: string) => {
    const prompt = [
      `Polish this freshly dictated passage from "${state.title}" while preserving my exact ideas:`,
      '',
      `"${transcript}"`,
      '',
      'Fix grammar or light phrasing only where needed. Return only the polished passage, ready to place back into the draft.',
    ].join('\n');
    handleRunBackgroundPrompt(prompt, 'polish', 'Polishing dictated passage in background...');
  };

  const handleInsertPromptResponse = (text: string) => {
    const body = text.trim();
    if (!body) return;
    void state
      .handleAgentAction('doc.insert', { text: body })
      .then((res) => {
        if (res.ok) {
          state.setStatusMessage('Inserted assistant response into the draft with AI provenance.');
        } else if (res.requires_approval) {
          state.setStatusMessage('Insertion queued for approval.');
        } else {
          state.setStatusMessage(res.error || 'Could not insert response.');
        }
      })
      .catch((err) => {
        state.setStatusMessage(err instanceof Error ? err.message : 'Could not insert response.');
      });
  };

  const handleCopyPrompt = (text: string) => {
    const clip = text.trim();
    if (!clip) return;
    void navigator.clipboard
      ?.writeText(clip)
      .then(() => state.setStatusMessage('Copied assistant response.'))
      .catch(() => state.setStatusMessage('Could not copy response.'));
  };

  return (
    <div className="hws-root" data-mode={mode}>
      <header className="hws-header">
        <div className="hws-header-left">
          <label htmlFor={docSelectId} className="hws-visually-hidden">
            Active document
          </label>
          <select
            id={docSelectId}
            className="hws-doc-select"
            value={state.docId}
            onChange={(e) => state.selectDoc(e.target.value)}
          >
            {state.documents.length === 0 ? (
              <option value={state.docId}>{state.title || 'Untitled Draft'}</option>
            ) : (
              state.documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title || 'Untitled Draft'}
                </option>
              ))
            )}
          </select>

          <button
            type="button"
            className="hws-btn hws-btn-icon"
            aria-label="New document"
            title="New document"
            onClick={() => void state.handleNewDocument()}
          >
            <PlusIcon />
          </button>

          <span className="hws-stat-pill" title="AIP/0.1 Provenance Ratio">
            {state.stats.words}w &middot; {state.stats.aiPercent}% AI
            {state.stats.pastedWords > 0 ? ` · ${state.stats.pastedPercent}% pasted` : ''}
          </span>
        </div>

        <div className="hws-header-actions">
          {state.pendingApprovals.length > 0 && (
            <button
              type="button"
              className="hws-btn"
              style={{ borderColor: 'rgba(245, 158, 11, 0.55)', color: '#f59e0b' }}
              title="Review pending agent approvals"
              onClick={() => setAuditOpen(true)}
            >
              <ShieldIcon />
              <span>{state.pendingApprovals.length} pending</span>
            </button>
          )}

          <button
            type="button"
            className="hws-btn"
            aria-label="Snapshots"
            title="Snapshots"
            onClick={() => setVersionsOpen(true)}
          >
            <HistoryIcon />
            <span className="hws-btn-label">Snapshots</span>
          </button>

          <button type="button" className="hws-btn" aria-label="Audit log" title="Audit log" onClick={() => setAuditOpen(true)}>
            <ShieldIcon />
            <span className="hws-btn-label">Audit</span>
          </button>

          <button type="button" className="hws-btn" aria-label="LinkedIn preview" title="LinkedIn post preview and copy" onClick={() => setLinkedinOpen(true)}>
            <span className="hws-btn-label">LinkedIn</span>
          </button>

          <button type="button" className="hws-btn hws-btn-primary" aria-label="Export" title="Export" onClick={() => setExportOpen(true)}>
            <DownloadIcon />
            <span className="hws-btn-label">Export</span>
          </button>

          <button
            type="button"
            className="hws-btn hws-btn-icon"
            aria-pressed={railOpen}
            aria-label="Toggle agent & outline sidebar"
            title="Toggle agent & outline sidebar"
            onClick={() => setRailOpen((v) => !v)}
          >
            <PanelRightIcon />
          </button>

          {mode === 'page' ? (
            <button
              type="button"
              className="hws-btn"
              title="Open Writing Studio side-by-side with agent chat"
              onClick={onOpenSplit}
            >
              <ColumnsIcon />
              <span className="hws-btn-label">Split with chat</span>
            </button>
          ) : (
            <button
              type="button"
              className="hws-btn"
              title="Expand Writing Studio to full screen"
              onClick={onOpenFull}
            >
              <MaximizeIcon />
              <span className="hws-btn-label">Full screen</span>
            </button>
          )}
        </div>
      </header>

      <div className="hws-body">
        <StudioEditor
          docId={state.docId}
          title={state.title}
          content={state.content}
          stats={state.stats}
          saveState={state.saveState}
          focusHeadingRequest={focusHeading}
          zoneInsertRequest={zoneInsertRequest}
          onTitleChange={state.handleTitleChange}
          onChange={state.handleEditorChange}
          onOutlineChange={state.setOutline}
          onSelectionChange={setSelectionText}
          onDictationRecorded={(t) => void state.handleDictationRecorded(t)}
          onPolishDictated={handlePolishDictated}
          zonePatches={zoneState.patches}
          onZoneClick={openAssistantForZone}
        />

        {railOpen && (
          <NoctowlRail
            docId={state.docId}
            savedTick={state.savedTick}
            outline={state.outline}
            pendingApprovals={state.pendingApprovals}
            onResolveApproval={state.handleResolveApproval}
            onSelectHeading={(item) =>
              setFocusHeading({ id: item.id, text: item.text, seq: Date.now() })
            }
            onRunPrompt={handleRunBackgroundPrompt}
            zones={zoneState.zones}
            templates={zoneState.templates}
            focusedZoneId={focusedZoneId}
            promptRuns={promptRuns}
            onDeletePromptRun={handleDeletePromptRun}
            onFocusZone={(zoneId) => setFocusedZoneId(zoneId)}
            onGenerateZone={(zone) => {
              setFocusedZoneId(zone.zoneId);
              void zoneState.generate(zone);
            }}
            onGenerateAll={() => void zoneState.generateAllPending()}
            onUndoZone={(zoneId) => {
              setFocusedZoneId(zoneId);
              void zoneState.undo(zoneId);
            }}
            onRedoZone={(zoneId) => {
              setFocusedZoneId(zoneId);
              void zoneState.redo(zoneId);
            }}
            onResetZone={(zoneId) => {
              setFocusedZoneId(zoneId);
              void zoneState.reset(zoneId);
            }}
            onEditZone={(zoneId, instruction, text) => zoneState.editText(zoneId, instruction, text)}
            onTemplateChange={(zoneId, sizeId, styleId) => zoneState.setTemplate(zoneId, sizeId, styleId)}
            onConstraintChange={(zoneId, constraint) => zoneState.setConstraint(zoneId, constraint)}
            onSelectGeneration={(zoneId, generationId) => {
              setFocusedZoneId(zoneId);
              void zoneState.selectGeneration(zoneId, generationId);
            }}
            onSuggestBlocks={() => void handleSuggestBlocks()}
            suggesting={suggestLoading}
            onCopyPrompt={handleCopyPrompt}
            onInsertPrompt={handleInsertPromptResponse}
          />
        )}
      </div>

      <p role="status" className="hws-visually-hidden">
        {state.statusMessage || (state.saveState === 'saved' ? 'Document saved.' : '')}
      </p>

      <ApprovalsAuditDialog isOpen={auditOpen} onClose={() => setAuditOpen(false)} docId={state.docId} />
      <VersionsDialog
        isOpen={versionsOpen}
        onClose={() => setVersionsOpen(false)}
        docId={state.docId}
        onRestored={() => void state.reloadDoc()}
      />
      <ExportDialog
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        docId={state.docId}
        title={state.title}
        content={state.content}
        onExported={(msg) => {
          state.setStatusMessage(msg);
          host.notify({ kind: 'success', title: 'Writing Studio', message: msg });
        }}
      />
      <LinkedInDialog
        isOpen={linkedinOpen}
        onClose={() => setLinkedinOpen(false)}
        title={state.title}
        content={state.content}
      />
      <ModalDialog isOpen={suggestOpen} onClose={() => setSuggestOpen(false)} titleId="hws-suggest-blocks-title">
        <div className="hws-dialog-header">
          <h3 id="hws-suggest-blocks-title">Suggest AI content blocks</h3>
          <button type="button" className="hws-btn" onClick={() => setSuggestOpen(false)}>
            Close
          </button>
        </div>
        <div className="hws-dialog-body">
          <p className="hws-template-help">
            Lazy, generic, or unearned analysis found in the draft. Convert a passage to replace it with an inline
            AI block and keep the rest of your sentences untouched.
          </p>
          {suggestLoading && <p className="hws-assistant-status">Scanning the draft for weak analysis…</p>}
          {suggestError && (
            <p className="hws-assistant-status is-error" role="alert">
              {suggestError}
            </p>
          )}
          {!suggestLoading && !suggestError && suggestions.length === 0 && (
            <p className="hws-template-help">No lazy analysis passages stood out. Your draft reads earned as it is.</p>
          )}
          <div className="hws-suggest-list">
            {suggestions.map((item, idx) => (
              <div key={`${item.quote.slice(0, 40)}-${idx}`} className="hws-suggest-item">
                <blockquote className="hws-suggest-quote">{item.quote}</blockquote>
                {item.reason && <p className="hws-suggest-reason">{item.reason}</p>}
                <p className="hws-suggest-instruction">→ {item.instruction}</p>
                <button
                  type="button"
                  className="hws-btn hws-btn-primary hws-suggest-use"
                  onClick={() => handleConvertSuggestion(item)}
                >
                  Convert to AI block
                </button>
              </div>
            ))}
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
