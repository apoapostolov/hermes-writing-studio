import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchZones,
  generateZone,
  redoZone,
  selectZoneGeneration,
  undoZone,
  updateZoneText,
  type ZoneGeneration,
  type ZoneRecord,
} from '../api/studio-api.ts';
import { useValue } from '@hermes/plugin-sdk';
import { $docVersionTick } from './useDocumentState.ts';
import { extractZonesFromContent, plainTextFromContent, type InlineZone } from '../shared/zones.ts';

export interface ZonePatch {
  seq: number;
  text: string;
  phase: 'pending' | 'generated';
  instruction: string;
  reason: 'generate' | 'history' | 'manual';
  ts: string;
}

export interface ZoneItem extends InlineZone {
  record: ZoneRecord | null;
  canUndo: boolean;
  canRedo: boolean;
  generations: ZoneGeneration[];
  busy: boolean;
  error: string;
}

export interface UseZonesResult {
  zones: ZoneItem[];
  patches: Record<string, ZonePatch>;
  generate: (zone: ZoneItem) => Promise<void>;
  generateAllPending: () => Promise<void>;
  undo: (zoneId: string) => Promise<void>;
  redo: (zoneId: string) => Promise<void>;
  editText: (zoneId: string, instruction: string, text: string) => void;
  selectGeneration: (zoneId: string, generationId: string) => Promise<void>;
  refreshZones: () => Promise<void>;
}

export function useZones(
  docId: string,
  title: string,
  content: Record<string, unknown>,
  savedTick: number
): UseZonesResult {
  const syncTick = useValue($docVersionTick);
  const [serverZones, setServerZones] = useState<Record<string, ZoneRecord>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [patches, setPatches] = useState<Record<string, ZonePatch>>({});

  const patchSeqRef = useRef(0);
  const editTimersRef = useRef<Record<string, number>>({});
  const docIdRef = useRef(docId);
  const titleRef = useRef(title);
  const contentRef = useRef(content);
  docIdRef.current = docId;
  titleRef.current = title;
  contentRef.current = content;

  const refreshZones = useCallback(async () => {
    const target = docIdRef.current;
    if (!target) return;
    try {
      const res = await fetchZones(target);
      if (docIdRef.current !== target) return;
      setServerZones(Object.fromEntries(res.zones.map((z) => [z.zoneId, z])));
    } catch {
      // Backend offline: inline zones still derive from document marks.
    }
  }, []);

  useEffect(() => {
    setServerZones({});
    setErrors({});
    setPatches({});
    setBusy({});
    void refreshZones();
  }, [docId, refreshZones]);

  useEffect(() => {
    void refreshZones();
  }, [savedTick, syncTick, refreshZones]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshZones();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [refreshZones]);

  useEffect(() => {
    return () => {
      Object.values(editTimersRef.current).forEach((t) => window.clearTimeout(t));
      editTimersRef.current = {};
    };
  }, []);

  const inlineZones = useMemo(() => extractZonesFromContent(content), [content]);

  const zones = useMemo<ZoneItem[]>(
    () =>
      inlineZones.map((zone) => {
        const record = serverZones[zone.zoneId] ?? null;
        return {
          ...zone,
          record,
          canUndo: record?.canUndo ?? false,
          canRedo: record?.canRedo ?? false,
          generations: record?.generations ?? [],
          busy: Boolean(busy[zone.zoneId]),
          error: errors[zone.zoneId] || '',
        };
      }),
    [inlineZones, serverZones, busy, errors]
  );

  const zonesRef = useRef(zones);
  zonesRef.current = zones;

  const applyPatch = useCallback(
    (zoneId: string, text: string, phase: 'pending' | 'generated', instruction: string, reason: ZonePatch['reason']) => {
      patchSeqRef.current += 1;
      const seq = patchSeqRef.current;
      setPatches((prev) => ({
        ...prev,
        [zoneId]: { seq, text, phase, instruction, reason, ts: new Date().toISOString() },
      }));
    },
    []
  );

  const clearError = useCallback((zoneId: string) => {
    setErrors((prev) => {
      if (!(zoneId in prev)) return prev;
      const next = { ...prev };
      delete next[zoneId];
      return next;
    });
  }, []);

  const generate = useCallback(
    async (zone: ZoneItem) => {
      const targetDoc = docIdRef.current;
      setBusy((prev) => ({ ...prev, [zone.zoneId]: true }));
      clearError(zone.zoneId);
      try {
        const placeholder = `{${zone.instruction}}`;
        const previousText = zone.phase === 'generated' && zone.text && zone.text !== placeholder ? zone.text : '';
        const res = await generateZone(targetDoc, zone.zoneId, {
          instruction: zone.instruction,
          paragraphText: zone.paragraphText,
          docText: plainTextFromContent(contentRef.current),
          title: titleRef.current,
          previousText,
        });
        if (docIdRef.current !== targetDoc) return;
        setServerZones((prev) => ({ ...prev, [zone.zoneId]: res.zone }));
        const gen =
          res.generation ?? res.zone.generations.find((g) => g.id === res.zone.currentGenerationId) ?? null;
        if (gen) {
          applyPatch(zone.zoneId, gen.text, 'generated', zone.instruction, 'generate');
        }
      } catch (err) {
        if (docIdRef.current === targetDoc) {
          setErrors((prev) => ({
            ...prev,
            [zone.zoneId]: err instanceof Error ? err.message : 'Zone generation failed',
          }));
        }
      } finally {
        setBusy((prev) => ({ ...prev, [zone.zoneId]: false }));
      }
    },
    [applyPatch, clearError]
  );

  const generateAllPending = useCallback(async () => {
    const pending = zonesRef.current.filter((z) => z.phase !== 'generated');
    for (const zone of pending) {
      await generate(zone);
    }
  }, [generate]);

  const moveHistory = useCallback(
    async (zoneId: string, direction: 'undo' | 'redo') => {
      const targetDoc = docIdRef.current;
      setBusy((prev) => ({ ...prev, [zoneId]: true }));
      clearError(zoneId);
      try {
        const res = direction === 'undo' ? await undoZone(targetDoc, zoneId) : await redoZone(targetDoc, zoneId);
        if (docIdRef.current !== targetDoc) return;
        setServerZones((prev) => ({ ...prev, [zoneId]: res.zone }));
        const gen =
          res.generation ?? res.zone.generations.find((g) => g.id === res.zone.currentGenerationId) ?? null;
        if (gen) {
          applyPatch(zoneId, gen.text, 'generated', res.zone.instruction, 'history');
        }
      } catch (err) {
        if (docIdRef.current === targetDoc) {
          setErrors((prev) => ({
            ...prev,
            [zoneId]: err instanceof Error ? err.message : `${direction} failed`,
          }));
        }
      } finally {
        setBusy((prev) => ({ ...prev, [zoneId]: false }));
      }
    },
    [applyPatch, clearError]
  );

  const undo = useCallback((zoneId: string) => moveHistory(zoneId, 'undo'), [moveHistory]);
  const redo = useCallback((zoneId: string) => moveHistory(zoneId, 'redo'), [moveHistory]);

  const editText = useCallback(
    (zoneId: string, instruction: string, text: string) => {
      applyPatch(zoneId, text, 'generated', instruction, 'manual');
      clearError(zoneId);
      const existing = editTimersRef.current[zoneId];
      if (existing) window.clearTimeout(existing);
      const targetDoc = docIdRef.current;
      editTimersRef.current[zoneId] = window.setTimeout(() => {
        void updateZoneText(targetDoc, zoneId, text, instruction)
          .then((res) => {
            if (docIdRef.current !== targetDoc) return;
            setServerZones((prev) => ({ ...prev, [zoneId]: res.zone }));
          })
          .catch((err) => {
            if (docIdRef.current !== targetDoc) return;
            setErrors((prev) => ({
              ...prev,
              [zoneId]: err instanceof Error ? err.message : 'Could not save zone edit',
            }));
          });
      }, 600);
    },
    [applyPatch, clearError]
  );

  const selectGeneration = useCallback(
    async (zoneId: string, generationId: string) => {
      const targetDoc = docIdRef.current;
      setBusy((prev) => ({ ...prev, [zoneId]: true }));
      clearError(zoneId);
      try {
        const res = await selectZoneGeneration(targetDoc, zoneId, generationId);
        if (docIdRef.current !== targetDoc) return;
        setServerZones((prev) => ({ ...prev, [zoneId]: res.zone }));
        const gen =
          res.generation ?? res.zone.generations.find((g) => g.id === res.zone.currentGenerationId) ?? null;
        if (gen) {
          applyPatch(zoneId, gen.text, 'generated', res.zone.instruction, 'history');
        }
      } catch (err) {
        if (docIdRef.current === targetDoc) {
          setErrors((prev) => ({
            ...prev,
            [zoneId]: err instanceof Error ? err.message : 'Could not restore generation',
          }));
        }
      } finally {
        setBusy((prev) => ({ ...prev, [zoneId]: false }));
      }
    },
    [applyPatch, clearError]
  );

  return {
    zones,
    patches,
    generate,
    generateAllPending,
    undo,
    redo,
    editText,
    selectGeneration,
    refreshZones,
  };
}
