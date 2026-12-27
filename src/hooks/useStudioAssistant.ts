import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchAssistant,
  refreshAssistantMemory,
  updateAssistant,
  updateAssistantMemory,
  type StudioAssistantConfig,
  type StudioAssistantPatch,
} from '../api/studio-api.ts';

export interface UseStudioAssistantResult {
  config: StudioAssistantConfig | null;
  loading: boolean;
  saving: boolean;
  error: string;
  refresh: () => Promise<StudioAssistantConfig | null>;
  update: (patch: StudioAssistantPatch) => Promise<StudioAssistantConfig | null>;
  updateMemory: (content: string) => Promise<StudioAssistantConfig | null>;
  refreshMemory: () => Promise<StudioAssistantConfig | null>;
}

/** Per-document Studio Assistant configuration and special memory file. */
export function useStudioAssistant(docId: string, savedTick: number): UseStudioAssistantResult {
  const [config, setConfig] = useState<StudioAssistantConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const docIdRef = useRef(docId);
  docIdRef.current = docId;

  const refresh = useCallback(async (): Promise<StudioAssistantConfig | null> => {
    if (!docId) return null;
    const target = docId;
    try {
      const res = await fetchAssistant(target);
      if (docIdRef.current !== target) return null;
      setConfig(res.assistant);
      setError('');
      return res.assistant;
    } catch (err) {
      if (docIdRef.current !== target) return null;
      setError(err instanceof Error ? err.message : 'Could not load Studio Assistant settings.');
      return null;
    } finally {
      if (docIdRef.current === target) setLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    setLoading(true);
    setConfig(null);
    setError('');
    void refresh();
  }, [refresh]);

  // Auto-updated memory files are rebuilt on document saves and zone generations;
  // pick up the refreshed memory when the editor reports a save without dropping local form edits.
  useEffect(() => {
    if (!savedTick || !docId) return;
    const target = docId;
    void fetchAssistant(target)
      .then((res) => {
        if (docIdRef.current !== target) return;
        setConfig((prev) => {
          if (!prev) return res.assistant;
          return {
            ...prev,
            memory: res.assistant.memory,
            updatedAt: res.assistant.updatedAt,
          };
        });
      })
      .catch(() => undefined);
  }, [savedTick, docId]);

  const update = useCallback(
    async (patch: StudioAssistantPatch) => {
      if (!docId) return null;
      setSaving(true);
      try {
        const res = await updateAssistant(docId, patch);
        setConfig(res.assistant);
        setError('');
        return res.assistant;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save Studio Assistant settings.');
        return null;
      } finally {
        setSaving(false);
      }
    },
    [docId]
  );

  const updateMemory = useCallback(
    async (content: string) => {
      if (!docId) return null;
      setSaving(true);
      try {
        const res = await updateAssistantMemory(docId, content);
        setConfig(res.assistant);
        setError('');
        return res.assistant;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save the memory file.');
        return null;
      } finally {
        setSaving(false);
      }
    },
    [docId]
  );

  const refreshMemory = useCallback(async () => {
    if (!docId) return null;
    setSaving(true);
    try {
      const res = await refreshAssistantMemory(docId);
      setConfig(res.assistant);
      setError('');
      return res.assistant;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh memory from generated posts.');
      return null;
    } finally {
      setSaving(false);
    }
  }, [docId]);

  return { config, loading, saving, error, refresh, update, updateMemory, refreshMemory };
}
