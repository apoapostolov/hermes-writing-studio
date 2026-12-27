import { useCallback, useEffect, useRef, useState } from 'react';
import { atom, host, useValue } from '@hermes/plugin-sdk';
import {
  createDocument,
  deleteDocument,
  fetchDocument,
  fetchDocuments,
  fetchHermesContext,
  getStudioStorage,
  recordDictation,
  resolveApproval,
  runAgentAction,
  saveDocument,
  type ActionResponse,
  type HermesContextPayload,
  type PendingApproval,
  type StudioDocSummary,
} from '../api/studio-api.ts';
import type { OutlineItem, ProvenanceStats } from '../shared/blocks.ts';
import { EMPTY_DOC } from '../shared/schema.ts';

export const $activeDocId = atom<string>('doc_default');
export const $activeStats = atom<ProvenanceStats>({
  words: 0,
  aiWords: 0,
  humanWords: 0,
  pastedWords: 0,
  chars: 0,
  aiChars: 0,
  pastedChars: 0,
  aiPercent: 0,
  pastedPercent: 0,
});
export const $docVersionTick = atom<number>(0);

export function bumpStudioSync(): void {
  $docVersionTick.set($docVersionTick.get() + 1);
}

const LOCAL_DOCS_KEY = 'localDocs.v1';
// Auto-save only after a relaxed typing pause. Shorter windows fire mid-typing and the
// resulting save/broadcast churn can reload an older document snapshot over fresh keystrokes.
const AUTOSAVE_IDLE_MS = 2200;

interface LocalDocRecord {
  id: string;
  title: string;
  content: Record<string, unknown>;
  updated_at: string;
  dictations: string[];
}

function readLocalDocs(): Record<string, LocalDocRecord> {
  const storage = getStudioStorage();
  if (!storage) return {};
  const raw = storage.get<Record<string, LocalDocRecord>>(LOCAL_DOCS_KEY, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function writeLocalDoc(rec: LocalDocRecord): void {
  const storage = getStudioStorage();
  if (!storage) return;
  const all = readLocalDocs();
  all[rec.id] = rec;
  storage.set(LOCAL_DOCS_KEY, all);
}

export function useDocumentState() {
  const docId = useValue($activeDocId);
  const syncTick = useValue($docVersionTick);

  const [documents, setDocuments] = useState<StudioDocSummary[]>([]);
  const [title, setTitle] = useState('Untitled Essay');
  const [content, setContent] = useState<Record<string, unknown>>(EMPTY_DOC);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [stats, setStats] = useState<ProvenanceStats>($activeStats.get());
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [dictationCount, setDictationCount] = useState(0);
  const [userEditedBlocks, setUserEditedBlocks] = useState<string[]>([]);
  const [context, setContext] = useState<HermesContextPayload | null>(null);
  const [backendOnline, setBackendOnline] = useState(true);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [savedTick, setSavedTick] = useState(0);

  const saveTimerRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const docSignatureRef = useRef('');
  const titleRef = useRef(title);
  titleRef.current = title;
  const contentRef = useRef(content);
  contentRef.current = content;
  const docIdRef = useRef(docId);
  docIdRef.current = docId;
  const pendingSaveRef = useRef<{
    title: string;
    content: Record<string, unknown>;
    at: number;
  } | null>(null);
  const flushSaveRef = useRef<() => Promise<void>>(async () => {});

  const refreshListAndContext = useCallback(async () => {
    try {
      const [docsRes, ctxRes] = await Promise.all([fetchDocuments(), fetchHermesContext().catch(() => null)]);
      setDocuments(docsRes.documents);
      if (ctxRes) setContext(ctxRes);
      setBackendOnline(true);
    } catch {
      setBackendOnline(false);
      const local = readLocalDocs();
      const entries = Object.values(local);
      if (entries.length > 0) {
        setDocuments(
          entries.map((d) => ({
            id: d.id,
            title: d.title,
            updated_at: d.updated_at,
            created_at: d.updated_at,
            stats: $activeStats.get(),
          }))
        );
      }
    }
  }, []);

  const applyFetchedDoc = useCallback((res: Awaited<ReturnType<typeof fetchDocument>>) => {
    const nextSig = JSON.stringify({
      u: res.document.updated_at,
      p: (res.pendingApprovals ?? []).map((a) => `${a.id}:${a.status}`),
    });
    if (nextSig === docSignatureRef.current) {
      return;
    }
    docSignatureRef.current = nextSig;
    setTitle(res.document.title);
    setContent(res.document.content);
    setStats(res.stats);
    $activeStats.set(res.stats);
    setOutline(res.outline);
    setPendingApprovals(res.pendingApprovals ?? []);
    setUserEditedBlocks(res.document.userEditedBlocks ?? []);
  }, []);

  const loadDoc = useCallback(
    async (id: string, onlyIfChanged = false) => {
      try {
        const res = await fetchDocument(id);
        if (
          onlyIfChanged &&
          (saveTimerRef.current !== null || savingRef.current || pendingSaveRef.current)
        ) {
          return;
        }
        applyFetchedDoc(res);
        setBackendOnline(true);
      } catch {
        if (onlyIfChanged) return;
        setBackendOnline(false);
        const local = readLocalDocs()[id];
        if (local) {
          setTitle(local.title);
          setContent(local.content);
          setDictationCount(local.dictations.length);
        } else {
          setTitle('Untitled Essay');
          setContent(EMPTY_DOC);
          setDictationCount(0);
        }
      }
    },
    [applyFetchedDoc]
  );

  useEffect(() => {
    void refreshListAndContext();
  }, [refreshListAndContext, syncTick]);

  useEffect(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
    docSignatureRef.current = '';
    void loadDoc(docId);
  }, [docId, loadDoc]);

  // Live sync from other clients/agents: never clobber local typing while a debounced
  // save is pending or in flight. The next save publishes the latest local snapshot.
  useEffect(() => {
    if (!syncTick) return;
    if (saveTimerRef.current !== null || savingRef.current || pendingSaveRef.current) return;
    docSignatureRef.current = '';
    void loadDoc(docId);
  }, [syncTick, docId, loadDoc]);

  // Background poll ensures out-of-process agent edits sync live across profiles
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (saveTimerRef.current !== null || savingRef.current || pendingSaveRef.current) return;
      void loadDoc(docId, true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [docId, loadDoc]);

  const flushPendingSave = useCallback(async () => {
    if (savingRef.current) return;
    const snapshot = pendingSaveRef.current;
    if (!snapshot) return;
    pendingSaveRef.current = null;
    const targetDocId = docIdRef.current;
    savingRef.current = true;
    setSaveState('saving');
    try {
      const res = await saveDocument(targetDocId, snapshot.title, snapshot.content);
      if (docIdRef.current !== targetDocId) return;
      const stillDirty = pendingSaveRef.current !== null || saveTimerRef.current !== null;
      if (!stillDirty) {
        docSignatureRef.current = JSON.stringify({
          u: res.document.updated_at,
          p: (res.pendingApprovals ?? []).map((a) => `${a.id}:${a.status}`),
        });
        setStats(res.stats);
        $activeStats.set(res.stats);
        setOutline(res.outline);
        setPendingApprovals(res.pendingApprovals ?? []);
        setUserEditedBlocks(res.document.userEditedBlocks ?? []);
        setBackendOnline(true);
        setSaveState('saved');
        if (res.restoredAiMarks) {
          setContent(res.document.content);
          setStatusMessage('AI provenance marks restored.');
        }
        writeLocalDoc({
          id: targetDocId,
          title: snapshot.title,
          content: res.document.content,
          updated_at: res.document.updated_at,
          dictations: readLocalDocs()[targetDocId]?.dictations ?? [],
        });
        setSavedTick((t) => t + 1);
      }
    } catch {
      if (docIdRef.current !== targetDocId) return;
      setBackendOnline(false);
      setSaveState('idle');
      const stillDirty = pendingSaveRef.current !== null || saveTimerRef.current !== null;
      if (!stillDirty) {
        writeLocalDoc({
          id: targetDocId,
          title: snapshot.title,
          content: snapshot.content,
          updated_at: new Date().toISOString(),
          dictations: readLocalDocs()[targetDocId]?.dictations ?? [],
        });
      }
    } finally {
      savingRef.current = false;
      const pending = pendingSaveRef.current as {
        title: string;
        content: Record<string, unknown>;
        at: number;
      } | null;
      if (docIdRef.current === targetDocId && pending !== null && saveTimerRef.current === null) {
        const elapsed = Date.now() - pending.at;
        const wait = Math.max(120, AUTOSAVE_IDLE_MS - elapsed);
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void flushSaveRef.current();
        }, wait);
      }
    }
  }, []);
  flushSaveRef.current = flushPendingSave;

  const scheduleSave = useCallback(
    (nextTitle: string, nextContent: Record<string, unknown>) => {
      pendingSaveRef.current = { title: nextTitle, content: nextContent, at: Date.now() };
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void flushSaveRef.current();
      }, AUTOSAVE_IDLE_MS);
    },
    []
  );

  const handleEditorChange = useCallback(
    (nextContent: Record<string, unknown>, nextStats?: ProvenanceStats) => {
      setContent(nextContent);
      if (nextStats) {
        setStats(nextStats);
        $activeStats.set(nextStats);
      }
      scheduleSave(titleRef.current, nextContent);
    },
    [scheduleSave]
  );

  const handleTitleChange = useCallback(
    (nextTitle: string) => {
      setTitle(nextTitle);
      scheduleSave(nextTitle, contentRef.current);
    },
    [scheduleSave]
  );

  const handleNewDocument = useCallback(
    async (customTitle = 'Untitled Draft') => {
      const id = `doc_${Date.now().toString(36)}`;
      try {
        const res = await createDocument(customTitle, id);
        $activeDocId.set(res.document.id);
        await refreshListAndContext();
        setStatusMessage(`Created "${res.document.title}".`);
      } catch {
        writeLocalDoc({
          id,
          title: customTitle,
          content: EMPTY_DOC,
          updated_at: new Date().toISOString(),
          dictations: [],
        });
        $activeDocId.set(id);
        await refreshListAndContext();
        setStatusMessage(`Created "${customTitle}" locally.`);
      }
    },
    [refreshListAndContext]
  );

  const handleDeleteDocument = useCallback(
    async (targetId: string) => {
      try {
        await deleteDocument(targetId);
        const list = await fetchDocuments();
        setDocuments(list.documents);
        if (targetId === docId && list.documents[0]) {
          $activeDocId.set(list.documents[0].id);
        }
        setStatusMessage('Document deleted.');
      } catch (err) {
        setStatusMessage(err instanceof Error ? err.message : 'Delete failed.');
      }
    },
    [docId]
  );

  const handleDictationRecorded = useCallback(
    async (transcript: string) => {
      const existing = readLocalDocs()[docId];
      writeLocalDoc({
        id: docId,
        title: titleRef.current,
        content: contentRef.current,
        updated_at: new Date().toISOString(),
        dictations: [...(existing?.dictations ?? []), transcript],
      });
      try {
        const res = await recordDictation(docId, transcript, 'editor');
        setDictationCount((n) => n + 1);
      } catch {
        setDictationCount((c) => c + 1);
      }
    },
    [docId]
  );

  const handleAgentAction = useCallback(
    async (action: string, params: Record<string, unknown>): Promise<ActionResponse> => {
      const agent = (host.state.profile.get() || '').trim() || 'hermes';
      const res = await runAgentAction(docId, action, params, agent, []);
      if (res.ok && res.data?.content) {
        setContent(res.data.content);
        if (res.data.stats) {
          setStats(res.data.stats);
          $activeStats.set(res.data.stats);
        }
        docSignatureRef.current = '';
        await loadDoc(docId);
      } else if (res.requires_approval) {
        docSignatureRef.current = '';
        await loadDoc(docId);
      }
      return res;
    },
    [docId, loadDoc]
  );

  const handleResolveApproval = useCallback(
    async (approvalId: string, status: 'approved' | 'rejected') => {
      const res = await resolveApproval(approvalId, status);
      docSignatureRef.current = '';
      await loadDoc(docId);
      setStatusMessage(status === 'approved' ? 'Agent change approved and applied.' : 'Agent change rejected.');
      return res;
    },
    [docId, loadDoc]
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  return {
    docId,
    selectDoc: (id: string) => $activeDocId.set(id),
    documents,
    title,
    content,
    outline,
    stats,
    pendingApprovals,
    dictationCount,
    userEditedBlocks,
    context,
    backendOnline,
    saveState,
    statusMessage,
    savedTick,
    setStatusMessage,
    setOutline,
    refreshListAndContext,
    reloadDoc: () => {
      docSignatureRef.current = '';
      return loadDoc(docId);
    },
    handleEditorChange,
    handleTitleChange,
    handleNewDocument,
    handleDeleteDocument,
    handleDictationRecorded,
    handleAgentAction,
    handleResolveApproval,
  };
}
