import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { host } from '@hermes/plugin-sdk';
import {
  fetchAssistantPresets,
  fetchSkills,
  type StudioAssistantConfig,
  type StudioAssistantPreset,
  type StudioSkillOption,
} from '../api/studio-api.ts';
import { useStudioAssistant } from '../hooks/useStudioAssistant.ts';
import { ModalDialog } from './ModalDialog.tsx';

interface ProviderRow {
  slug: string;
  name: string;
  models: string[];
}

interface ModelCatalog {
  providers: ProviderRow[];
  provider: string;
  model: string;
}

interface StudioAssistantSettingsProps {
  docId: string;
  savedTick: number;
}

const FALLBACK_THINKING: Array<{ id: string; label: string }> = [
  { id: '', label: 'Default' },
  { id: 'none', label: 'Off' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'X High' },
  { id: 'max', label: 'Max' },
  { id: 'ultra', label: 'Ultra' },
];

function modelSlug(model: unknown): string {
  if (typeof model === 'string') return model;
  if (model && typeof model === 'object') {
    const row = model as { id?: unknown; name?: unknown; slug?: unknown };
    return String(row.id || row.name || row.slug || '');
  }
  return '';
}

function normalizeCatalog(raw: unknown): ModelCatalog {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rows = Array.isArray(data.providers) ? data.providers : [];
  const providers: ProviderRow[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const p = row as Record<string, unknown>;
    const slug = String(p.slug || p.id || '').trim();
    if (!slug) continue;
    const models: string[] = [];
    if (Array.isArray(p.models)) {
      for (const m of p.models) {
        const slugModel = modelSlug(m);
        if (slugModel && !models.includes(slugModel)) models.push(slugModel);
      }
    }
    providers.push({ slug, name: String(p.name || slug), models });
  }
  return {
    providers,
    provider: String(data.provider || ''),
    model: modelSlug(data.model),
  };
}

export const StudioAssistantSettings: React.FC<StudioAssistantSettingsProps> = ({ docId, savedTick }) => {
  const assistant = useStudioAssistant(docId, savedTick);
  const { config, saving, error } = assistant;
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogError, setCatalogError] = useState('');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [skills, setSkills] = useState<StudioSkillOption[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState('');
  const [skillQuery, setSkillQuery] = useState('');
  const [draftSkills, setDraftSkills] = useState<string[]>([]);
  const [draftCore, setDraftCore] = useState('');
  const [presets, setPresets] = useState<StudioAssistantPreset[]>([]);
  const [presetsLoaded, setPresetsLoaded] = useState(false);
  const [draftVoice, setDraftVoice] = useState('');
  const [draftFacts, setDraftFacts] = useState('');
  const [memoryEdited, setMemoryEdited] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState('');
  const [localNotice, setLocalNotice] = useState('');
  const [commandCopied, setCommandCopied] = useState(false);
  const [permissionRetrying, setPermissionRetrying] = useState(false);
  const [permissionMessage, setPermissionMessage] = useState('');

  const retryPermission = async () => {
    setPermissionRetrying(true);
    setPermissionMessage('');
    const next = await assistant.refresh();
    setPermissionRetrying(false);
    if (!next) {
      setPermissionMessage('Could not re-check permission.');
      return;
    }
    const granted = Boolean(next.routeCapabilities?.provider && next.routeCapabilities?.model);
    if (granted) {
      setLocalNotice('Provider/model permissions granted.');
      window.setTimeout(() => setLocalNotice(''), 2200);
    } else {
      setPermissionMessage('Still not granted — approve the prompts from the command, then retry.');
    }
  };

  useEffect(() => {
    const request = (host as unknown as { request?: (method: string, params: Record<string, unknown>) => Promise<unknown> }).request;
    if (typeof request !== 'function') return;
    let dead = false;
    request('model.options', { explicit_only: true })
      .then((res) => {
        if (dead) return;
        setCatalog(normalizeCatalog(res));
        setCatalogError('');
      })
      .catch((err) => {
        if (dead) return;
        setCatalog({ providers: [], provider: '', model: '' });
        setCatalogError(err instanceof Error ? err.message : 'Could not load model options.');
      });
    return () => {
      dead = true;
    };
  }, [docId]);

  const loadSkills = useCallback(async () => {
    setSkillsLoading(true);
    try {
      const res = await fetchSkills();
      setSkills(res.skills || []);
      setSkillsError('');
    } catch (err) {
      setSkillsError(err instanceof Error ? err.message : 'Could not load skills.');
    } finally {
      setSkillsLoading(false);
    }
  }, []);

  const providers = useMemo(() => {
    const rows = [...(catalog?.providers || [])];
    const savedProvider = config?.provider || '';
    if (savedProvider && !rows.some((p) => p.slug === savedProvider)) {
      rows.unshift({ slug: savedProvider, name: savedProvider, models: config?.model ? [config.model] : [] });
    }
    return rows;
  }, [catalog, config?.provider, config?.model]);

  const selectedProvider = config?.provider || catalog?.provider || providers[0]?.slug || '';
  const providerRow = providers.find((p) => p.slug === selectedProvider) || null;
  const modelChoices = useMemo(() => {
    const models = [...(providerRow?.models || [])];
    const savedModel = config?.model || (selectedProvider === (catalog?.provider || '') ? catalog?.model || '' : '');
    if (savedModel && !models.includes(savedModel)) models.unshift(savedModel);
    return models;
  }, [providerRow, config?.model, catalog?.provider, catalog?.model, selectedProvider]);
  const selectedModel = config?.model || (selectedProvider === (catalog?.provider || '') ? catalog?.model || '' : '') || modelChoices[0] || '';
  const selectedThinking = config?.thinking ?? '';
  const thinkingLevels = config?.thinkingLevels?.length ? config.thinkingLevels : FALLBACK_THINKING;

  const persist = async (patch: Parameters<typeof assistant.update>[0], notice = '') => {
    const saved = await assistant.update(patch);
    if (saved) {
      setLocalNotice(notice);
      window.setTimeout(() => setLocalNotice(''), 2200);
    }
    return saved;
  };

  const handleProviderChange = (nextProvider: string) => {
    const row = providers.find((p) => p.slug === nextProvider);
    const currentModel = config?.model || '';
    const nextModel = row?.models.includes(currentModel)
      ? currentModel
      : row?.models[0] || currentModel || '';
    void persist({ provider: nextProvider, model: nextModel });
  };

  const loadPresets = useCallback(async () => {
    if (presetsLoaded) return;
    try {
      const res = await fetchAssistantPresets();
      setPresets(res.presets || []);
      setPresetsLoaded(true);
    } catch {
      // Presets are optional; the template picker still works without them.
    }
  }, [presetsLoaded]);

  const openTemplate = () => {
    const cfg = config;
    setDraftSkills(cfg?.templateSkills ? [...cfg.templateSkills] : []);
    setDraftCore(cfg?.coreSkill || '');
    setSkillQuery('');
    setTemplateOpen(true);
    if (!skills.length) void loadSkills();
    void loadPresets();
  };

  const toggleDraftSkill = (name: string) => {
    const next = draftSkills.includes(name)
      ? draftSkills.filter((s) => s !== name)
      : [...draftSkills, name];
    setDraftSkills(next);
    if (!next.includes(draftCore)) setDraftCore(next[0] || '');
  };

  const makeCoreSkill = (name: string) => {
    setDraftSkills((prev) => (prev.includes(name) ? prev : [...prev, name]));
    setDraftCore(name);
  };

  const saveTemplate = async () => {
    const core = draftSkills.length
      ? draftSkills.includes(draftCore)
        ? draftCore
        : draftSkills[0]
      : '';
    const saved = await persist({ templateSkills: draftSkills, coreSkill: core }, 'Template saved.');
    if (saved) setTemplateOpen(false);
  };

  const openMemory = () => {
    setMemoryDraft(config?.memory.content || '');
    setMemoryEdited(false);
    setDraftVoice(config?.voiceSamples || '');
    setDraftFacts(config?.factNotes || '');
    setLocalNotice('');
    setMemoryOpen(true);
  };

  const saveMemory = async () => {
    const currentVoice = config?.voiceSamples || '';
    const currentFacts = config?.factNotes || '';
    let saved = config;
    let profileChanged = false;
    if (draftVoice !== currentVoice || draftFacts !== currentFacts) {
      saved = await assistant.update({ voiceSamples: draftVoice, factNotes: draftFacts });
      if (!saved) return;
      profileChanged = true;
    } else if (!saved) {
      saved = await assistant.update({});
      if (!saved) return;
    }
    if (memoryEdited && memoryDraft !== saved.memory.content) {
      saved = await assistant.updateMemory(memoryDraft);
      if (!saved) return;
    } else if (profileChanged) {
      setMemoryDraft(saved.memory.content);
    }
    setLocalNotice('Voice profile, facts, and memory saved.');
    setMemoryOpen(false);
  };

  const refreshMemoryInModal = async () => {
    // Persist voice/facts first so the rebuild includes them.
    let base = config;
    if (draftVoice !== (config?.voiceSamples || '') || draftFacts !== (config?.factNotes || '')) {
      base = await assistant.update({ voiceSamples: draftVoice, factNotes: draftFacts });
      if (!base) return;
    }
    const saved = await assistant.refreshMemory();
    if (saved) {
      setMemoryDraft(saved.memory.content);
      setMemoryEdited(false);
      setDraftVoice(saved.voiceSamples || '');
      setDraftFacts(saved.factNotes || '');
      setLocalNotice(
        `Refreshed from ${saved.memory.voiceCount ?? 0} voice sample(s) and ${saved.memory.generatedCount} generated post${saved.memory.generatedCount === 1 ? '' : 's'}.`
      );
    }
  };

  const refreshMemoryInSidebar = async () => {
    const saved = await assistant.refreshMemory();
    if (saved) {
      setLocalNotice(
        `Memory refreshed from ${saved.memory.voiceCount ?? 0} voice sample(s) and ${saved.memory.generatedCount} generated post${saved.memory.generatedCount === 1 ? '' : 's'}.`
      );
      window.setTimeout(() => setLocalNotice(''), 3200);
    }
  };

  const visibleSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return skills.filter((sk) => {
      if (!q) return true;
      return (
        sk.name.toLowerCase().includes(q) ||
        (sk.description || '').toLowerCase().includes(q) ||
        (sk.category || '').toLowerCase().includes(q)
      );
    });
  }, [skills, skillQuery]);

  const templateNames = config?.templateSkills || [];
  const coreSkill = config?.coreSkill || '';
  const otherTemplateSkills = templateNames.filter((name) => name !== coreSkill);

  return (
    <div className="hws-assistant-form" aria-label="Studio assistant model, template, and memory">
      <div className="hws-assistant-grid">
        <label className="hws-assistant-field">
          <span className="hws-assistant-label">Provider</span>
          <select
            className="hws-assistant-select"
            aria-label="Studio Assistant provider"
            value={selectedProvider}
            disabled={saving}
            onChange={(e) => handleProviderChange(e.target.value)}
          >
            {!providers.length && <option value={selectedProvider}>{selectedProvider || 'Active provider'}</option>}
            {providers.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.name === p.slug ? p.slug : `${p.name} (${p.slug})`}
              </option>
            ))}
          </select>
        </label>

        <label className="hws-assistant-field">
          <span className="hws-assistant-label">Model</span>
          <select
            className="hws-assistant-select"
            aria-label="Studio Assistant model"
            value={selectedModel}
            disabled={saving}
            onChange={(e) => void persist({ model: e.target.value })}
          >
            {!modelChoices.length && <option value={selectedModel}>{selectedModel || 'Active model'}</option>}
            {modelChoices.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>

        <label className="hws-assistant-field">
          <span className="hws-assistant-label">Thinking</span>
          <select
            className="hws-assistant-select"
            aria-label="Studio Assistant thinking level"
            value={selectedThinking}
            disabled={saving}
            onChange={(e) => void persist({ thinking: e.target.value })}
          >
            {thinkingLevels.map((level) => (
              <option key={level.id || 'default'} value={level.id}>
                {level.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {config?.routeCapabilities && (!config.routeCapabilities.provider || !config.routeCapabilities.model) && (
        <div className="hws-assistant-hint" data-testid="route-capability-hint">
          <span>
            Provider/model routing is off because Hermes has not granted override consent. In a terminal run{' '}
            <code>hermes plugins enable writing-studio</code> and approve the provider/model prompts (check with{' '}
            <code>hermes plugins capabilities writing-studio</code>). Until granted, generations use the active route.
            Thinking maps to a plugin task and applies without that grant.
          </span>
          <div className="hws-assistant-hint-actions">
            <button
              type="button"
              className="hws-assistant-link"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText('hermes plugins enable writing-studio')
                  .then(() => {
                    setCommandCopied(true);
                    window.setTimeout(() => setCommandCopied(false), 2000);
                  })
                  .catch(() => undefined);
              }}
            >
              {commandCopied ? 'Copied' : 'Copy command'}
            </button>
            <button
              type="button"
              className="hws-assistant-link"
              disabled={permissionRetrying}
              onClick={() => void retryPermission()}
            >
              {permissionRetrying ? 'Retrying…' : 'Retry permission'}
            </button>
          </div>
          {permissionMessage && <span role="status">{permissionMessage}</span>}
        </div>
      )}

      <div className="hws-assistant-block">
        <div className="hws-assistant-block-head">
          <span className="hws-assistant-label">Template</span>
          <button type="button" className="hws-assistant-link" onClick={openTemplate}>
            Edit template
          </button>
        </div>
        <div className="hws-template-summary" data-testid="template-summary">
          {!templateNames.length && (
            <span className="hws-template-skills">No template skills selected</span>
          )}
          {coreSkill && (
            <span className="hws-template-core" title="Core soul of this document">
              ★ {coreSkill}
            </span>
          )}
          {coreSkill && templateNames.length === 1 && (
            <span className="hws-template-skills">Core soul skill</span>
          )}
          {otherTemplateSkills.length > 0 && (
            <span className="hws-template-skills">+ {otherTemplateSkills.join(', ')}</span>
          )}
          {templateNames.length > 0 && !coreSkill && (
            <span className="hws-template-skills">{templateNames.join(', ')}</span>
          )}
        </div>
      </div>

      <div className="hws-assistant-block">
        <div className="hws-assistant-block-head">
          <span className="hws-assistant-label">Memories</span>
          <span className="hws-assistant-memory-actions">
            <button type="button" className="hws-assistant-link" onClick={openMemory}>
              Edit
            </button>
            <button
              type="button"
              className="hws-assistant-link"
              disabled={saving}
              onClick={() => void refreshMemoryInSidebar()}
              title="Rebuild the memory file from generated posts in this document"
            >
              Sync
            </button>
          </span>
        </div>
        <div className="hws-memory-card" data-testid="memory-summary">
          <div className="hws-memory-meta">
            <span className="hws-memory-file">{config?.memory.relativePath || `memories/${docId}.md`}</span>
            <span className="hws-memory-pill">
              {config?.memory.voiceCount ?? 0} voice sample{(config?.memory.voiceCount ?? 0) === 1 ? '' : 's'}
            </span>
            <span className="hws-memory-pill">
              {config?.memory.generatedCount ?? 0} generated post{(config?.memory.generatedCount ?? 0) === 1 ? '' : 's'}
            </span>
          </div>
          <p className="hws-memory-preview">
            {config?.memory.preview || 'Special memory file derived from generated posts in this document.'}
          </p>
          <span className="hws-memory-mode">{config?.memory.auto ? 'Auto-updates from generated posts' : 'Manual edits (Sync to rebuild)'}</span>
        </div>
      </div>

      {(saving || localNotice || error || catalogError) && (
        <p className={`hws-assistant-status${error || catalogError ? ' is-error' : ''}`} role={error || catalogError ? 'alert' : 'status'}>
          {error || catalogError || localNotice || 'Saving…'}
        </p>
      )}

      <ModalDialog isOpen={templateOpen} onClose={() => setTemplateOpen(false)} titleId="hws-template-dialog-title">
        <div className="hws-dialog-header">
          <h3 id="hws-template-dialog-title">Document template</h3>
          <button type="button" className="hws-btn" onClick={() => setTemplateOpen(false)}>
            Close
          </button>
        </div>
        <div className="hws-dialog-body hws-template-dialog-body">
          <p className="hws-template-help">
            Assign one or more skills to this document. Pick one as the core soul. No skill is
            selected by default; the bundled LinkedIn skill is available below.
          </p>
          {presets.length > 0 && (
            <div className="hws-template-presets" aria-label="Template presets">
              <span className="hws-assistant-label">Presets</span>
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="hws-btn hws-template-preset"
                  title={preset.description}
                  onClick={() => {
                    setDraftSkills([...preset.templateSkills]);
                    setDraftCore(preset.coreSkill);
                  }}
                >
                  Use {preset.name}
                </button>
              ))}
            </div>
          )}
          <input
            type="search"
            className="hws-template-search"
            placeholder="Search skills…"
            aria-label="Search skills"
            value={skillQuery}
            onChange={(e) => setSkillQuery(e.target.value)}
          />
          <div className="hws-template-selection" data-testid="template-selection">
            <span className="hws-template-core">★ Core soul: {draftCore || 'none'}</span>
            <span>{draftSkills.length} selected</span>
          </div>
          {skillsLoading && <p className="hws-template-help">Loading skills…</p>}
          {skillsError && <p className="hws-assistant-status is-error" role="alert">{skillsError}</p>}
          <div className="hws-skill-list" role="listbox" aria-label="Skills" aria-multiselectable="true">
            {visibleSkills.map((sk) => {
              const checked = draftSkills.includes(sk.name);
              const isCore = checked && draftCore === sk.name;
              return (
                <div
                  key={sk.name}
                  className={`hws-skill-row${checked ? ' is-selected' : ''}${isCore ? ' is-core' : ''}`}
                  data-skill-name={sk.name}
                >
                  <label className="hws-skill-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDraftSkill(sk.name)}
                      aria-label={`Include skill ${sk.name}`}
                    />
                    <span className="hws-skill-name">{sk.name}</span>
                    {sk.source === 'bundled' && <span className="hws-skill-badge">bundled</span>}
                  </label>
                  <button
                    type="button"
                    className={`hws-skill-core${isCore ? ' is-core' : ''}`}
                    aria-pressed={isCore}
                    aria-label={`Set ${sk.name} as core soul`}
                    title="Core soul of the document"
                    onClick={() => makeCoreSkill(sk.name)}
                  >
                    ★ Core
                  </button>
                  {sk.description && <p className="hws-skill-desc">{sk.description}</p>}
                </div>
              );
            })}
            {!skillsLoading && !visibleSkills.length && (
              <p className="hws-template-help">No matching skills.</p>
            )}
          </div>
        </div>
        <div className="hws-dialog-footer">
          <button type="button" className="hws-btn" onClick={() => setTemplateOpen(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="hws-btn hws-btn-primary"
            disabled={saving}
            onClick={() => void saveTemplate()}
          >
            Save template
          </button>
        </div>
      </ModalDialog>

      <ModalDialog isOpen={memoryOpen} onClose={() => setMemoryOpen(false)} titleId="hws-memory-dialog-title">
        <div className="hws-dialog-header">
          <h3 id="hws-memory-dialog-title">Studio memory file</h3>
          <button type="button" className="hws-btn" onClick={() => setMemoryOpen(false)}>
            Close
          </button>
        </div>
        <div className="hws-dialog-body hws-memory-dialog-body">
          <p className="hws-template-help">
            {config?.memory.relativePath || `memories/${docId}.md`} is your special Writing Studio memory. Its voice
            profile is derived from your own writing; generated posts are continuity only, and ground-truth notes
            keep analysis honest.
          </p>
          <label className="hws-memory-field">
            <span className="hws-assistant-label">Voice samples — your past posts or best sentences</span>
            <textarea
              className="hws-memory-textarea hws-memory-samples"
              aria-label="Voice samples from your own writing"
              placeholder="Paste 2–5 past LinkedIn posts, paragraphs, or sentences in your voice. Leave a blank line between samples."
              value={draftVoice}
              onChange={(e) => setDraftVoice(e.target.value)}
              rows={5}
              spellCheck={false}
            />
          </label>
          <label className="hws-memory-field">
            <span className="hws-assistant-label">Fact notes — verified facts, figures, and sources</span>
            <textarea
              className="hws-memory-textarea hws-memory-samples"
              aria-label="Ground-truth fact notes and sources"
              placeholder="Paste verified facts, numbers, dates, links, or claims you are willing to stand behind. Analysis blocks will treat this as ground truth."
              value={draftFacts}
              onChange={(e) => setDraftFacts(e.target.value)}
              rows={4}
              spellCheck={false}
            />
          </label>
          <label className="hws-memory-field">
            <span className="hws-assistant-label">Memory file content</span>
            <textarea
              className="hws-memory-textarea"
              aria-label="Studio memory file content"
              value={memoryDraft}
              onChange={(e) => {
                setMemoryDraft(e.target.value);
                setMemoryEdited(true);
              }}
              rows={10}
              spellCheck={false}
            />
          </label>
        </div>
        <div className="hws-dialog-footer">
          <button
            type="button"
            className="hws-btn"
            disabled={saving}
            onClick={() => void refreshMemoryInModal()}
          >
            Rebuild from generated posts
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" className="hws-btn" onClick={() => setMemoryOpen(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="hws-btn hws-btn-primary"
            disabled={saving}
            onClick={() => void saveMemory()}
          >
            Save memory
          </button>
        </div>
      </ModalDialog>
    </div>
  );
};
