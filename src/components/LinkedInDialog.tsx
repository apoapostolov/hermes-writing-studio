import type React from 'react';
import { useMemo, useState } from 'react';
import { buildLinkedInPreview } from '../shared/linkedin.ts';
import { ModalDialog } from './ModalDialog.tsx';

interface LinkedInDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  content: Record<string, unknown>;
}

export const LinkedInDialog: React.FC<LinkedInDialogProps> = ({ isOpen, onClose, title, content }) => {
  const preview = useMemo(() => buildLinkedInPreview(content), [content]);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');

  const copyPost = async () => {
    if (!preview.text) return;
    try {
      await navigator.clipboard.writeText(preview.text);
      setCopied(true);
      setCopyError('');
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
      setCopyError('Could not copy. Select the text above and copy it manually.');
    }
  };

  return (
    <ModalDialog isOpen={isOpen} onClose={onClose} titleId="hws-linkedin-dialog-title">
      <div className="hws-dialog-header">
        <h3 id="hws-linkedin-dialog-title">LinkedIn post preview</h3>
        <button type="button" className="hws-btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="hws-dialog-body hws-linkedin-dialog-body">
        <div className="hws-linkedin-meta">
          <span className={`hws-linkedin-counter${preview.overLimit ? ' is-over' : ''}`} data-testid="linkedin-counter">
            {preview.charCount.toLocaleString()} / {preview.limit.toLocaleString()} characters
          </span>
          <span className="hws-linkedin-note">
            {preview.paragraphCount} paragraph{preview.paragraphCount === 1 ? '' : 's'} · plain text for LinkedIn
          </span>
          {preview.pendingZoneCount > 0 && (
            <span className="hws-linkedin-warning" role="status">
              {preview.pendingZoneCount} ungenerated AI block{preview.pendingZoneCount === 1 ? '' : 's'} omitted
            </span>
          )}
        </div>

        <div className="hws-linkedin-section">
          <span className="hws-assistant-label">“See more” hook preview</span>
          <div className="hws-linkedin-hook" data-testid="linkedin-hook-preview">
            {preview.hookPreview || 'Nothing to preview yet.'}
          </div>
        </div>

        <div className="hws-linkedin-section">
          <label className="hws-assistant-label" htmlFor="hws-linkedin-copy-text">
            Copy-ready post · {title || 'Untitled draft'}
          </label>
          <textarea
            id="hws-linkedin-copy-text"
            className="hws-linkedin-textarea"
            aria-label="LinkedIn post plain text"
            readOnly
            value={preview.text}
            rows={13}
            placeholder="Write your draft, then preview the clean plain-text post here."
          />
        </div>

        {(copied || copyError) && (
          <p className={`hws-assistant-status${copyError ? ' is-error' : ''}`} role={copyError ? 'alert' : 'status'}>
            {copyError || 'Copied for LinkedIn. Generated AI marks are stripped from the clipboard text.'}
          </p>
        )}
      </div>
      <div className="hws-dialog-footer">
        <button type="button" className="hws-btn" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="hws-btn hws-btn-primary"
          disabled={!preview.text}
          onClick={() => void copyPost()}
        >
          Copy for LinkedIn
        </button>
      </div>
    </ModalDialog>
  );
};
