import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { atom, host, useValue } from '@hermes/plugin-sdk';
import { clearStudioFocus, fetchPromptRuns, runBackgroundPrompt, sendStudioFocus, type PromptRun } from '../api/studio-api.ts';
import { useDocumentState } from '../hooks/useDocumentState.ts';
import { useZones } from '../hooks/useZones.ts';
import { ApprovalsAuditDialog } from './ApprovalsAuditDialog.tsx';
import { ExportDialog } from './ExportDialog.tsx';
import { FloatingPromptPanel } from './FloatingPromptPanel.tsx';
import {
  ColumnsIcon,
  DownloadIcon,
  HistoryIcon,
  MaximizeIcon,
  PanelRightIcon,
  PlusIcon,
  ShieldIcon,
  WandIcon,
} from './Icons.tsx';
import { NoctowlRail } from './NoctowlRail.tsx';
import { StudioEditor, type HeadingFocusRequest } from './StudioEditor.tsx';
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
  const [railOpen, setRailOpen] = useState(true);
  const [selectionText, setSelectionText] = useState('');
  const [focusHeading, setFocusHeading] = useState<HeadingFocusRequest | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [focusedZoneId, setFocusedZoneId] = useState<string | null>(null);
  const [promptRuns, setPromptRuns] = useState<PromptRun[]>([]);
  const knownZoneIdsRef = useRef<Set<string>>(new Set());
  const promptRunsDocRef = useRef(state.docId);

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
      setPanelOpen(true);
      setFocusedZoneId(added[added.length - 1].zoneId);
    }
  }, [zoneState.zones]);

  const openPanelForZone = (zoneId: string) => {
    setPanelOpen(true);
    setFocusedZoneId(zoneId);
  };

  const handleRunBackgroundPrompt = (
    instruction: string,
    kind = 'general',
    notice = 'Running background prompt...'
  ) => {
    const prompt = instruction.trim();
    if (!prompt) return;
    setPanelOpen(true);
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
        if (promptRunsDocRef.current !== targetDoc) return;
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
    <div className="hws-root">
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
            aria-pressed={panelOpen}
            aria-label="Toggle Studio Assistant panel"
            title="Toggle Studio Assistant panel"
            onClick={() => setPanelOpen((v) => !v)}
          >
            <WandIcon />
            <span className="hws-btn-label">Assistant</span>
          </button>

          <button type="button" className="hws-btn" aria-label="Snapshots" title="Snapshots" onClick={() => setVersionsOpen(true)}>
            <HistoryIcon />
            <span className="hws-btn-label">Snapshots</span>
          </button>

          <button type="button" className="hws-btn" aria-label="Audit log" title="Audit log" onClick={() => setAuditOpen(true)}>
            <ShieldIcon />
            <span className="hws-btn-label">Audit</span>
          </button>

          <button type="button" className="hws-btn hws-btn-primary" aria-label="Export" title="Export" onClick={() => setExportOpen(true)}>
            <DownloadIcon />
            <span className="hws-btn-label">Export</span>
          </button>

          {mode === 'page' && (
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
          )}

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
          onTitleChange={state.handleTitleChange}
          onChange={state.handleEditorChange}
          onOutlineChange={state.setOutline}
          onSelectionChange={setSelectionText}
          onDictationRecorded={(t) => void state.handleDictationRecorded(t)}
          onPolishDictated={handlePolishDictated}
          zonePatches={zoneState.patches}
          onZoneClick={openPanelForZone}
          assistantPanelOpen={panelOpen}
          floatingPanel={
            <FloatingPromptPanel
              open={panelOpen}
              zones={zoneState.zones}
              templates={zoneState.templates}
              focusedZoneId={focusedZoneId}
              onClose={() => setPanelOpen(false)}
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
              onSelectGeneration={(zoneId, generationId) => {
                setFocusedZoneId(zoneId);
                void zoneState.selectGeneration(zoneId, generationId);
              }}
              promptRuns={promptRuns}
              onCopyPrompt={handleCopyPrompt}
              onInsertPrompt={handleInsertPromptResponse}
            />
          }
        />

        {mode === 'page' && railOpen && (
          <NoctowlRail
            docId={state.docId}
            content={state.content}
            outline={state.outline}
            dictationCount={state.dictationCount}
            pendingApprovals={state.pendingApprovals}
            handoffNotes={state.handoffNotes}
            context={state.context}
            backendOnline={state.backendOnline}
            onAgentAction={state.handleAgentAction}
            onResolveApproval={state.handleResolveApproval}
            onAddHandoffNote={state.handleAddHandoffNote}
            onSelectHeading={(item) =>
              setFocusHeading({ id: item.id, text: item.text, seq: Date.now() })
            }
            onRunPrompt={handleRunBackgroundPrompt}
            onStatus={state.setStatusMessage}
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
    </div>
  );
};
