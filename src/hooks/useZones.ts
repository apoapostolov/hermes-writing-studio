import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchZoneTemplates,
  fetchZones,
  generateZone,
  redoZone,
  resetZone,
  selectZoneGeneration,
  setZoneConstraint,
  setZoneTemplate,
  undoZone,
  updateZoneText,
  type ZoneGeneration,
  type ZoneRecord,
} from '../api/studio-api.ts';
import { useValue } from '@hermes/plugin-sdk';
import { $docVersionTick } from './useDocumentState.ts';
import { extractZonesFromContent, plainTextFromContent, type InlineZone } from '../shared/zones.ts';
import { DEFAULT_ZONE_TEMPLATES, type ZoneTemplates } from '../shared/zoneTemplates.ts';

export interface ZonePatch {
  seq: number;
  text: string;
  phase: 'pending' | 'generated';
  instruction: string;
  reason: 'generate' | 'history' | 'manual' | 'reset';
  ts: string;
}

export interface ZoneItem extends InlineZone {
  record: ZoneRecord | null;
  sizeId: string;
  styleId: string;
  constraint: string;
  canUndo: boolean;
  canRedo: boolean;
  generations: ZoneGeneration[];
  busy: boolean;
  error: string;
}

export interface UseZonesResult {
  zones: ZoneItem[];
  patches: Record<string, ZonePatch>;
  templates: ZoneTemplates;
  generate: (zone: ZoneItem) => Promise<void>;
  generateAllPending: () => Promise<void>;
  undo: (zoneId: string) => Promise<void>;
  redo: (zoneId: string) => Promise<void>;
  reset: (zoneId: string) => Promise<void>;
  editText: (zoneId: string, instruction: string, text: string) => void;
  setTemplate: (zoneId: string, sizeId: string, styleId: string) => void;
  setConstraint: (zoneId: string, constraint: string) => void;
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
  const [templates, setTemplates] = useState<ZoneTemplates>(DEFAULT_ZONE_TEMPLATES);
  const [templateDraft, setTemplateDraft] = useState<Record<string, { sizeId: string; styleId: string }>>({});
  const [constraintDraft, setConstraintDraft] = useState<Record<string, string>>({});
  const constraintTimersRef = useRef<Record<string, number>>({});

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
    setTemplateDraft({});
    setConstraintDraft({});
    void refreshZones();
  }, [docId, refreshZones]);

  useEffect(() => {
    let cancelled = false;
    void fetchZoneTemplates()
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res.sizes) && Array.isArray(res.styles)) {
          setTemplates({ sizes: res.sizes, styles: res.styles, warnings: res.warnings });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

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
      Object.values(constraintTimersRef.current).forEach((t) => window.clearTimeout(t));
      constraintTimersRef.current = {};
    };
  }, []);

  const inlineZones = useMemo(() => extractZonesFromContent(content), [content]);

  const zones = useMemo<ZoneItem[]>(
    () =>
      inlineZones.map((zone) => {
        const record = serverZones[zone.zoneId] ?? null;
        const draft = templateDraft[zone.zoneId];
        const constraintDraftValue = constraintDraft[zone.zoneId];
        return {
          ...zone,
          record,
          sizeId: draft?.sizeId ?? record?.sizeId ?? '',
          styleId: draft?.styleId ?? record?.styleId ?? '',
          constraint: constraintDraftValue ?? record?.constraint ?? '',
          canUndo: record?.canUndo ?? false,
          canRedo: record?.canRedo ?? false,
          generations: record?.generations ?? [],
          busy: Boolean(busy[zone.zoneId]),
          error: errors[zone.zoneId] || '',
        };
      }),
    [inlineZones, serverZones, templateDraft, constraintDraft, busy, errors]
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
          sizeId: zone.sizeId,
          styleId: zone.styleId,
          constraint: zone.constraint,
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

  const reset = useCallback(
    async (zoneId: string) => {
      const targetDoc = docIdRef.current;
      const pendingTimer = editTimersRef.current[zoneId];
      if (pendingTimer) {
        window.clearTimeout(pendingTimer);
        delete editTimersRef.current[zoneId];
      }
      setBusy((prev) => ({ ...prev, [zoneId]: true }));
      clearError(zoneId);
      try {
        const res = await resetZone(targetDoc, zoneId);
        if (docIdRef.current !== targetDoc) return;
        setServerZones((prev) => ({ ...prev, [zoneId]: res.zone }));
        const instruction = res.zone.instruction || '';
        applyPatch(zoneId, `{${instruction}}`, 'pending', instruction, 'reset');
      } catch (err) {
        if (docIdRef.current === targetDoc) {
          setErrors((prev) => ({
            ...prev,
            [zoneId]: err instanceof Error ? err.message : 'Could not reset zone',
          }));
        }
      } finally {
        setBusy((prev) => ({ ...prev, [zoneId]: false }));
      }
    },
    [applyPatch, clearError]
  );

  const setTemplate = useCallback(
    (zoneId: string, sizeId: string, styleId: string) => {
      setTemplateDraft((prev) => ({ ...prev, [zoneId]: { sizeId, styleId } }));
      const targetDoc = docIdRef.current;
      void setZoneTemplate(targetDoc, zoneId, sizeId, styleId)
        .then((res) => {
          if (docIdRef.current !== targetDoc) return;
          setServerZones((prev) => ({ ...prev, [zoneId]: res.zone }));
        })
        .catch((err) => {
          if (docIdRef.current !== targetDoc) return;
          setErrors((prev) => ({
            ...prev,
            [zoneId]: err instanceof Error ? err.message : 'Could not save zone template',
          }));
        });
    },
    []
  );

  const setConstraint = useCallback(
    (zoneId: string, constraint: string) => {
      setConstraintDraft((prev) => ({ ...prev, [zoneId]: constraint }));
      const existing = constraintTimersRef.current[zoneId];
      if (existing) window.clearTimeout(existing);
      const targetDoc = docIdRef.current;
      constraintTimersRef.current[zoneId] = window.setTimeout(() => {
        void setZoneConstraint(targetDoc, zoneId, constraint)
          .then((res) => {
            if (docIdRef.current !== targetDoc) return;
            setServerZones((prev) => ({ ...prev, [zoneId]: res.zone }));
          })
          .catch((err) => {
            if (docIdRef.current !== targetDoc) return;
            setErrors((prev) => ({
              ...prev,
              [zoneId]: err instanceof Error ? err.message : 'Could not save zone constraint',
            }));
          });
      }, 650);
    },
    []
  );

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
    templates,
    generate,
    generateAllPending,
    undo,
    redo,
    reset,
    editText,
    setTemplate,
    setConstraint,
    selectGeneration,
    refreshZones,
  };
}
