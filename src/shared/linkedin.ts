export const LINKEDIN_CHAR_LIMIT = 3000;
export const LINKEDIN_HOOK_PREVIEW_CHARS = 210;

export interface LinkedInPreview {
  text: string;
  charCount: number;
  limit: number;
  overLimit: boolean;
  hookPreview: string;
  isHookTruncated: boolean;
  pendingZoneCount: number;
  generatedZoneCount: number;
  paragraphCount: number;
}

interface JsonNode {
  type?: string;
  text?: string;
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
  content?: JsonNode[];
  attrs?: Record<string, unknown>;
}

function isPendingZone(node: JsonNode): boolean {
  return (node.marks || []).some((mark) => {
    if (mark?.type !== 'aiZone') return false;
    const phase = String(mark.attrs?.phase || 'pending');
    return phase !== 'generated';
  });
}

function collectPlainText(node: JsonNode, counts: { pending: number; generated: number }): string {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'text') {
    const marks = node.marks || [];
    const zone = marks.find((mark) => mark?.type === 'aiZone');
    if (zone && isPendingZone(node)) {
      counts.pending += 1;
      return '';
    }
    if (zone) counts.generated += 1;
    return String(node.text || '');
  }
  return (node.content || []).map((child) => collectPlainText(child, counts)).join('');
}

function blockText(node: JsonNode, counts: { pending: number; generated: number }): string {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'bulletList' || node.type === 'orderedList') {
    return (node.content || [])
      .map((item) => {
        const inner = (item.content || [])
          .map((child) => collectPlainText(child, counts).trim())
          .filter(Boolean)
          .join(' ');
        return inner ? `• ${inner}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (node.type === 'horizontalRule') return '';
  return collectPlainText(node, counts).replace(/[ \t]+\n/g, '\n').trim();
}

/**
 * Build a clean plain-text LinkedIn post from the editor's document JSON.
 * Pending {instruction} AI blocks are omitted so the copied post never ships
 * placeholder instructions; generated AI prose is included as finished copy.
 */
export function buildLinkedInPreview(content: Record<string, unknown> | null | undefined): LinkedInPreview {
  const root = (content || {}) as JsonNode;
  const blocks = Array.isArray(root.content) ? root.content : [];
  const counts = { pending: 0, generated: 0 };
  const parts: string[] = [];
  for (const block of blocks) {
    const text = blockText(block, counts);
    if (text) parts.push(text);
  }
  const text = parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  const charCount = text.length;
  const overLimit = charCount > LINKEDIN_CHAR_LIMIT;
  const isHookTruncated = charCount > LINKEDIN_HOOK_PREVIEW_CHARS;
  const hookPreview = isHookTruncated
    ? `${text.slice(0, LINKEDIN_HOOK_PREVIEW_CHARS).trimEnd()}… see more`
    : text;
  return {
    text,
    charCount,
    limit: LINKEDIN_CHAR_LIMIT,
    overLimit,
    hookPreview,
    isHookTruncated,
    pendingZoneCount: counts.pending,
    generatedZoneCount: counts.generated,
    paragraphCount: parts.length,
  };
}
