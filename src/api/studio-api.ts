import type { PluginContext, PluginOs, PluginRestOptions, PluginStorage } from '@hermes/plugin-sdk';
import type { OutlineItem, ProvenanceStats } from '../shared/blocks.ts';
import type { Classified } from '../shared/classifier.ts';

export interface StudioDocSummary {
  id: string;
  title: string;
  updated_at: string;
  created_at: string;
  stats: ProvenanceStats;
}

export interface StudioDocument {
  id: string;
  title: string;
  content: Record<string, unknown>;
  updated_at: string;
  created_at?: string;
  userEditedBlocks?: string[];
}

export interface PendingApproval {
  id: string;
  doc_id: string;
  action: string;
  description: string;
  payload_json: string;
  status: 'pending' | 'approved' | 'rejected' | 'timeout';
  created_at: string;
  resolved_at: string | null;
}

export interface ZoneGeneration {
  id: string;
  zoneId: string;
  docId: string;
  seq: number;
  parentId: string | null;
  text: string;
  source: 'generated' | 'manual' | string;
  model?: string | null;
  instruction?: string;
  context?: Record<string, unknown> | null;
  createdAt: string;
}

export interface ZoneRecord {
  zoneId: string;
  docId: string;
  instruction: string;
  sizeId?: string | null;
  styleId?: string | null;
  constraint?: string | null;
  currentGenerationId: string | null;
  currentText: string | null;
  currentIndex: number;
  canUndo: boolean;
  canRedo: boolean;
  generations: ZoneGeneration[];
  createdAt: string;
  updatedAt: string;
}

export interface ZoneGeneratePayload {
  instruction: string;
  paragraphText: string;
  docText: string;
  title: string;
  previousText?: string;
  sizeId?: string;
  styleId?: string;
  constraint?: string;
}


export interface ZoneResponse {
  ok: boolean;
  zone: ZoneRecord;
  generation?: ZoneGeneration | null;
}

export interface PromptRun {
  id: string;
  docId: string;
  kind: string;
  zoneId?: string | null;
  prompt: string;
  context?: Record<string, unknown> | null;
  status: 'running' | 'done' | 'error' | string;
  response?: string | null;
  error?: string | null;
  model?: string | null;
  createdAt: string;
  completedAt?: string | null;
}

export interface StudioAssistantMemory {
  path: string;
  filename: string;
  relativePath: string;
  content: string;
  preview: string;
  updatedAt: string;
  auto: boolean;
  generatedCount: number;
  voiceCount?: number;
}

export interface StudioAssistantConfig {
  docId: string;
  provider: string;
  model: string;
  thinking: string;
  templateSkills: string[];
  coreSkill: string;
  voiceSamples?: string;
  factNotes?: string;
  memory: StudioAssistantMemory;
  updatedAt: string;
  thinkingLevels?: Array<{ id: string; label: string }>;
  routeCapabilities?: { provider: boolean; model: boolean };
}

export interface StudioAssistantPreset {
  id: string;
  name: string;
  description: string;
  templateSkills: string[];
  coreSkill: string;
}

export interface BlockSuggestion {
  quote: string;
  instruction: string;
  reason: string;
}

export interface StudioSkillOption {
  name: string;
  description: string;
  category?: string;
  source?: 'installed' | 'bundled' | string;
  path?: string;
}

export interface StudioAssistantPatch {
  provider?: string;
  model?: string;
  thinking?: string;
  templateSkills?: string[];
  coreSkill?: string;
  voiceSamples?: string;
  factNotes?: string;
}

export interface DocumentPayload {
  document: StudioDocument;
  stats: ProvenanceStats;
  outline: OutlineItem[];
  pendingApprovals: PendingApproval[];
  zones?: ZoneRecord[];
}

export interface HermesContextPayload {
  hermesHome: string;
  soul: { present: boolean; preview: string };
  memories: { count: number; files: Array<{ name: string; bytes: number }> };
  policy: {
    standard: string;
    replaceLargeThresholdChars: number;
    preserveUserEdits: boolean;
  };
}

export interface AuditEntry {
  id: string;
  entryIndex: number;
  action: string;
  actor: string;
  docId: string | null;
  status: string;
  details: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
  timestamp: string;
}

export interface AuditResponse {
  entries: AuditEntry[];
  verification: { valid: boolean; checked: number; error?: string };
}

export interface DocVersion {
  id: string;
  doc_id: string;
  version: number;
  content: string;
  created_by: string;
  comment: string;
  created_at: string;
}

export interface ActionResponse {
  ok: boolean;
  data?: {
    docId?: string;
    insertedBlocks?: number;
    classified?: Classified[];
    stats?: ProvenanceStats;
    content?: Record<string, unknown>;
    blocks?: Array<{ id: string | null; type: string; text: string; ai_origin?: string[] }>;
    outline?: OutlineItem[];
    review?: { clarityScore: string; styleNotes: string; aiDensity: string };
  };
  error?: string;
  blocked?: boolean;
  preserved?: boolean;
  requires_approval?: boolean;
  approvalId?: string;
}

export interface ExportResponse {
  ok: boolean;
  path?: string;
  filename: string;
  mimeType: string;
  encoding?: 'utf-8' | 'base64';
  content?: string;
  bytes?: number;
  stats: ProvenanceStats;
}

type RestFn = <T>(path: string, opts?: PluginRestOptions) => Promise<T>;

let boundRest: RestFn | null = null;
let boundStorage: PluginStorage | null = null;
let boundOs: PluginOs | null = null;

export function bindStudioRuntime(ctx: PluginContext): () => void {
  boundRest = ctx.rest;
  boundStorage = ctx.storage;
  boundOs = ctx.os;
  return () => {
    boundRest = null;
    boundStorage = null;
    boundOs = null;
  };
}

export function getStudioOs(): PluginOs | null {
  return boundOs;
}

export function getStudioStorage(): PluginStorage | null {
  return boundStorage;
}

export async function studioRest<T>(path: string, opts?: PluginRestOptions): Promise<T> {
  if (!boundRest) {
    throw new Error('Writing Studio REST bridge unavailable');
  }
  return boundRest<T>(path, opts);
}

export const fetchHealth = () => studioRest<{ ok: boolean; standard: string; version: string }>('/health');

export const fetchHermesContext = () => studioRest<HermesContextPayload>('/context');

export const fetchDocuments = () => studioRest<{ documents: StudioDocSummary[] }>('/documents');

export const createDocument = (title: string, id?: string) =>
  studioRest<{ document: StudioDocument; stats?: ProvenanceStats }>('/documents', {
    method: 'POST',
    body: { title, ...(id ? { id } : {}) },
  });

export const fetchDocument = (docId: string) =>
  studioRest<DocumentPayload>(`/documents/${encodeURIComponent(docId)}`);

export const saveDocument = (docId: string, title: string, content: Record<string, unknown>) =>
  studioRest<DocumentPayload & { restoredAiMarks?: boolean; userEditedBlocks?: string[] }>(
    `/documents/${encodeURIComponent(docId)}`,
    { method: 'PUT', body: { title, content } }
  );

export const deleteDocument = (docId: string) =>
  studioRest<{ ok: boolean; id: string }>(`/documents/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });

export const recordDictation = (docId: string, transcript: string, source = 'editor') =>
  studioRest<{ ok: boolean; dictationCount: number }>(`/documents/${encodeURIComponent(docId)}/dictation`, {
    method: 'POST',
    body: { transcript, source },
  });

export const runAgentAction = (
  docId: string,
  action: string,
  params: Record<string, unknown>,
  agentName = 'hermes',
  userMessages: string[] = []
) =>
  studioRest<ActionResponse>(`/documents/${encodeURIComponent(docId)}/actions`, {
    method: 'POST',
    body: { action, params, agentName, userMessages },
  });

export const resolveApproval = (approvalId: string, status: 'approved' | 'rejected') =>
  studioRest<{ ok: boolean; approval: PendingApproval; result?: ActionResponse }>(
    `/approvals/${encodeURIComponent(approvalId)}/resolve`,
    { method: 'POST', body: { status } }
  );

export const fetchAudit = (docId: string, limit = 100) =>
  studioRest<AuditResponse>(`/documents/${encodeURIComponent(docId)}/audit?limit=${limit}`);

export const fetchVersions = (docId: string) =>
  studioRest<{ versions: DocVersion[] }>(`/documents/${encodeURIComponent(docId)}/versions`);

export const createVersion = (docId: string, comment?: string) =>
  studioRest<{ ok: boolean; version: DocVersion }>(`/documents/${encodeURIComponent(docId)}/versions`, {
    method: 'POST',
    body: { comment },
  });

export const restoreVersion = (docId: string, versionId: string) =>
  studioRest<{ ok: boolean; document: StudioDocument; stats: ProvenanceStats }>(
    `/documents/${encodeURIComponent(docId)}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: 'POST', body: {} }
  );

export const exportDocumentRemote = (docId: string, format: 'markdown' | 'html' | 'docx', outputPath?: string) =>
  studioRest<ExportResponse>(`/documents/${encodeURIComponent(docId)}/export`, {
    method: 'POST',
    body: { format, ...(outputPath ? { outputPath } : {}) },
  });

export const transcribeAudioRelay = (dataUrl: string, mimeType: string) =>
  studioRest<{ ok: boolean; transcript: string; provider?: string }>('/audio/transcribe', {
    method: 'POST',
    body: { data_url: dataUrl, mime_type: mimeType },
    timeoutMs: 60_000,
  });

export const sendStudioFocus = (payload: {
  docId: string;
  title: string;
  mode: 'page' | 'pane';
  selectionText?: string;
  activeProfile?: string;
}) =>
  studioRest<{ ok: boolean }>('/focus', {
    method: 'POST',
    body: payload,
  });

export const clearStudioFocus = () =>
  studioRest<{ ok: boolean }>('/focus', {
    method: 'DELETE',
  });

// --- Inline AI zones & background prompts ---

const docPath = (docId: string) => `/documents/${encodeURIComponent(docId)}`;

export const fetchZones = (docId: string) =>
  studioRest<{ zones: ZoneRecord[] }>(`${docPath(docId)}/zones`);

export const generateZone = (docId: string, zoneId: string, payload: ZoneGeneratePayload) =>
  studioRest<ZoneResponse>(
    `${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/generate`,
    { method: 'POST', body: payload, timeoutMs: 240_000 }
  );

export const undoZone = (docId: string, zoneId: string) =>
  studioRest<ZoneResponse>(`${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/undo`, {
    method: 'POST',
    body: {},
  });

export const redoZone = (docId: string, zoneId: string) =>
  studioRest<ZoneResponse>(`${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/redo`, {
    method: 'POST',
    body: {},
  });

export const updateZoneText = (docId: string, zoneId: string, text: string, instruction?: string) =>
  studioRest<ZoneResponse>(`${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/text`, {
    method: 'POST',
    body: { text, ...(instruction ? { instruction } : {}) },
  });

export const selectZoneGeneration = (docId: string, zoneId: string, generationId: string) =>
  studioRest<ZoneResponse>(`${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/select`, {
    method: 'POST',
    body: { generationId },
  });

export const resetZone = (docId: string, zoneId: string) =>
  studioRest<ZoneResponse>(`${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/reset`, {
    method: 'POST',
    body: {},
  });

export const setZoneTemplate = (docId: string, zoneId: string, sizeId: string, styleId: string, instruction?: string) =>
  studioRest<ZoneResponse>(`${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/template`, {
    method: 'POST',
    body: { sizeId, styleId, ...(instruction ? { instruction } : {}) },
  });

export const setZoneConstraint = (docId: string, zoneId: string, constraint: string) =>
  studioRest<ZoneResponse>(`${docPath(docId)}/zones/${encodeURIComponent(zoneId)}/constraint`, {
    method: 'POST',
    body: { constraint },
  });

export const fetchZoneTemplates = () =>
  studioRest<{ sizes: Array<{ id: string; label: string; instruction: string; maxTokens?: number }>; styles: Array<{ id: string; label: string; instruction: string; maxTokens?: number }>; warnings?: string[] }>(
    '/zone-templates'
  );

export const fetchAssistant = (docId: string) =>
  studioRest<{ assistant: StudioAssistantConfig }>(`${docPath(docId)}/assistant`);

export const updateAssistant = (docId: string, patch: StudioAssistantPatch) =>
  studioRest<{ ok: boolean; assistant: StudioAssistantConfig }>(`${docPath(docId)}/assistant`, {
    method: 'PUT',
    body: patch,
  });

export const fetchSkills = () =>
  studioRest<{ skills: StudioSkillOption[] }>('/skills');

export const fetchAssistantPresets = () =>
  studioRest<{ presets: StudioAssistantPreset[] }>('/assistant/presets');

export const suggestAiBlocks = (docId: string) =>
  studioRest<{ ok: boolean; suggestions: BlockSuggestion[] }>(
    `${docPath(docId)}/suggest-blocks`,
    { method: 'POST', body: {}, timeoutMs: 180_000 }
  );

export const updateAssistantMemory = (docId: string, content: string) =>
  studioRest<{ ok: boolean; assistant: StudioAssistantConfig }>(`${docPath(docId)}/assistant/memory`, {
    method: 'PUT',
    body: { content },
  });

export const refreshAssistantMemory = (docId: string) =>
  studioRest<{ ok: boolean; assistant: StudioAssistantConfig }>(`${docPath(docId)}/assistant/memory/refresh`, {
    method: 'POST',
    body: {},
  });

export const runBackgroundPrompt = (docId: string | null, prompt: string, kind = 'general') =>
  studioRest<{ ok: boolean; run: PromptRun }>('/prompts', {
    method: 'POST',
    body: { docId: docId || '', prompt, kind },
    timeoutMs: 240_000,
  });

export const deletePromptRun = (runId: string) =>
  studioRest<{ ok: boolean; id: string }>(`/prompts/${encodeURIComponent(runId)}`, {
    method: 'DELETE',
  });

export const fetchPromptRuns = (docId: string | null, limit = 20) =>
  studioRest<{ runs: PromptRun[] }>(
    `/prompts?limit=${limit}${docId ? `&docId=${encodeURIComponent(docId)}` : ''}`
  );
