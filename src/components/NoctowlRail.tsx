import type React from 'react';
import { host, useValue } from '@hermes/plugin-sdk';
import type { PendingApproval, PromptRun } from '../api/studio-api.ts';
import type { OutlineItem } from '../shared/blocks.ts';
import type { ZoneTemplates } from '../shared/zoneTemplates.ts';
import type { ZoneItem } from '../hooks/useZones.ts';
import { ShieldIcon, WandIcon } from './Icons.tsx';
import { StudioAssistantContent } from './StudioAssistant.tsx';
import { StudioAssistantSettings } from './StudioAssistantSettings.tsx';

interface NoctowlRailProps {
  docId: string;
  savedTick: number;
  outline: OutlineItem[];
  pendingApprovals: PendingApproval[];
  onResolveApproval: (approvalId: string, status: 'approved' | 'rejected') => Promise<unknown>;
  onSelectHeading: (item: OutlineItem) => void;
  onRunPrompt: (prompt: string, kind?: string) => void;
  zones: ZoneItem[];
  templates: ZoneTemplates;
  focusedZoneId: string | null;
  promptRuns: PromptRun[];
  onDeletePromptRun: (runId: string) => void;
  onFocusZone: (zoneId: string) => void;
  onGenerateZone: (zone: ZoneItem) => void;
  onGenerateAll: () => void;
  onUndoZone: (zoneId: string) => void;
  onRedoZone: (zoneId: string) => void;
  onResetZone: (zoneId: string) => void;
  onEditZone: (zoneId: string, instruction: string, text: string) => void;
  onTemplateChange: (zoneId: string, sizeId: string, styleId: string) => void;
  onConstraintChange: (zoneId: string, constraint: string) => void;
  onSelectGeneration: (zoneId: string, generationId: string) => void;
  onSuggestBlocks: () => void;
  suggesting: boolean;
  onCopyPrompt: (text: string) => void;
  onInsertPrompt: (text: string) => void;
}

export const NoctowlRail: React.FC<NoctowlRailProps> = ({
  docId,
  savedTick,
  outline,
  pendingApprovals,
  onResolveApproval,
  onSelectHeading,
  onRunPrompt,
  zones,
  templates,
  focusedZoneId,
  promptRuns,
  onDeletePromptRun,
  onFocusZone,
  onGenerateZone,
  onGenerateAll,
  onUndoZone,
  onRedoZone,
  onResetZone,
  onEditZone,
  onTemplateChange,
  onConstraintChange,
  onSelectGeneration,
  onSuggestBlocks,
  suggesting,
  onCopyPrompt,
  onInsertPrompt,
}) => {
  const activeProfile = useValue(host.state.profile);

  return (
    <aside aria-label="Agent workspace" className="hws-rail">
      {pendingApprovals.length > 0 && (
        <section className="hws-rail-section" aria-label="Pending approvals">
          <div className="hws-rail-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: '#f59e0b' }}>
              <ShieldIcon />
              <span>Pending approval ({pendingApprovals.length})</span>
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {pendingApprovals.map((appr) => (
              <div key={appr.id} className="hws-approval-card">
                <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>{appr.action}</div>
                <p style={{ color: 'var(--hws-fg-muted)', marginBottom: '0.5rem' }}>{appr.description}</p>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button
                    type="button"
                    className="hws-btn hws-btn-primary"
                    style={{ flex: 1 }}
                    onClick={() => void onResolveApproval(appr.id, 'approved')}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="hws-btn"
                    style={{ flex: 1 }}
                    onClick={() => void onResolveApproval(appr.id, 'rejected')}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="hws-rail-section" aria-label="Studio assistant">
        <div className="hws-rail-heading">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            <WandIcon />
            <span>Studio Assistant</span>
          </span>
          <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.7rem', color: 'var(--hws-fg-subtle)' }}>
            {activeProfile || 'default'}
          </span>
        </div>

        <StudioAssistantSettings docId={docId} savedTick={savedTick} />

        <div className="hws-rail-prompt-actions">
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => onRunPrompt('Review my current draft structure and suggest tighter transitions.', 'review')}
          >
            Review structure
          </button>
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            onClick={() =>
              onRunPrompt(
                'Continue the next paragraph matching the voice, facts, and momentum of the current document.',
                'draft'
              )
            }
          >
            Draft next paragraph
          </button>
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            disabled={suggesting}
            onClick={onSuggestBlocks}
            title="Find lazy analysis and propose AI content blocks"
          >
            {suggesting ? 'Finding…' : 'Suggest AI blocks'}
          </button>
          <button
            type="button"
            className="hws-btn"
            style={{ justifyContent: 'flex-start' }}
            onClick={() =>
              onRunPrompt(
                'Verify the factual claims in this draft. Quote each claim, label it Supported, Needs source, or Unsupported/Overstated, and say what evidence is missing. Never invent sources or URLs.',
                'verify'
              )
            }
            title="Flag unsupported numbers, claims, and sources"
          >
            Verify claims
          </button>
        </div>

        <StudioAssistantContent
          zones={zones}
          templates={templates}
          focusedZoneId={focusedZoneId}
          promptRuns={promptRuns}
          onDeletePromptRun={onDeletePromptRun}
          onFocusZone={onFocusZone}
          onGenerateZone={onGenerateZone}
          onGenerateAll={onGenerateAll}
          onUndoZone={onUndoZone}
          onRedoZone={onRedoZone}
          onResetZone={onResetZone}
          onEditZone={onEditZone}
          onTemplateChange={onTemplateChange}
          onConstraintChange={onConstraintChange}
          onSelectGeneration={onSelectGeneration}
          onCopyPrompt={onCopyPrompt}
          onInsertPrompt={onInsertPrompt}
        />
      </section>

      <section className="hws-rail-section" aria-label="Outline">
        <div className="hws-rail-heading">
          <span>Outline</span>
          <span style={{ fontFamily: 'var(--hws-font-mono)', fontSize: '0.7rem', color: 'var(--hws-fg-subtle)' }}>
            {outline.length}
          </span>
        </div>
        {outline.length === 0 ? (
          <p style={{ fontSize: '0.75rem', color: 'var(--hws-fg-subtle)' }}>Add headings to build an outline.</p>
        ) : (
          <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
            {outline.map((item, idx) => (
              <li key={`${item.id ?? idx}-${item.text}`}>
                <button
                  type="button"
                  className="hws-outline-item"
                  style={{ paddingLeft: `${0.35 + Math.max(0, item.level - 1) * 0.65}rem` }}
                  onClick={() => onSelectHeading(item)}
                >
                  {item.text || 'Untitled heading'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
};
