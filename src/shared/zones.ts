/**
 * Inline AI zones: `{instruction}` spans become pastel AI zones in the editor,
 * each with its own generation history (generate, reroll, undo/redo, manual edit).
 */
import { Mark, mergeAttributes } from '@tiptap/core';
import type { Mark as PMMark, Node as PMNode } from '@tiptap/pm/model';

export const ZONE_MARK = 'aiZone';
export const ZONE_COLOR_COUNT = 6;

const ZONE_INSTRUCTION_RE = /\{([^{}\n]{1,280})\}/g;

export interface ZoneAttrs {
  zoneId: string;
  instruction: string;
  phase: string;
  color: number;
  ts: string;
}

export interface InlineZone {
  zoneId: string;
  instruction: string;
  phase: string;
  color: number;
  text: string;
  paragraphText: string;
  blockId: string | null;
  ts?: string;
}

export interface UnmarkedInstructionRange {
  from: number;
  to: number;
  instruction: string;
}

function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function zoneColorIndex(seed: string): number {
  return fnv1a32(seed || 'zone') % ZONE_COLOR_COUNT;
}

let zoneCounter = 0;
export function makeZoneId(): string {
  zoneCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `zone_${Date.now().toString(36)}_${rand}${zoneCounter.toString(36)}`;
}

export function makeZoneAttrs(instruction: string, partial: Partial<ZoneAttrs> = {}): ZoneAttrs {
  const zoneId = partial.zoneId || makeZoneId();
  const cleanInstruction = instruction.replace(/\s+/g, ' ').trim().slice(0, 280);
  return {
    zoneId,
    instruction: cleanInstruction,
    phase: partial.phase || 'pending',
    color: typeof partial.color === 'number' ? partial.color : zoneColorIndex(zoneId),
    ts: partial.ts || new Date().toISOString(),
  };
}

export const AiZone = Mark.create({
  name: ZONE_MARK,
  priority: 9_500,
  inclusive: false,
  spanning: true,

  addAttributes() {
    return {
      zoneId: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-zone-id') ?? '',
        renderHTML: (a) => (a.zoneId ? { 'data-zone-id': a.zoneId } : {}),
      },
      instruction: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-zone-instruction') ?? '',
        renderHTML: (a) => (a.instruction ? { 'data-zone-instruction': a.instruction } : {}),
      },
      phase: {
        default: 'pending',
        parseHTML: (el) => el.getAttribute('data-zone-phase') ?? 'pending',
        renderHTML: (a) => ({ 'data-zone-phase': a.phase || 'pending' }),
      },
      color: {
        default: 0,
        parseHTML: (el) => Number(el.getAttribute('data-zone-color') ?? 0) || 0,
        renderHTML: (a) => ({ 'data-zone-color': String(a.color ?? 0) }),
      },
      ts: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-zone-ts') ?? '',
        renderHTML: (a) => (a.ts ? { 'data-zone-ts': a.ts } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-ai-zone]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-ai-zone': 'true', class: 'aiz' }, HTMLAttributes), 0];
  },
});

function joinInlineText(node: Record<string, unknown>): string {
  if (node.type === 'text') return String(node.text ?? '');
  const content = Array.isArray(node.content) ? node.content : [];
  let out = '';
  for (const child of content) {
    if (child && typeof child === 'object') out += joinInlineText(child as Record<string, unknown>);
  }
  return out;
}

function zoneMarkOf(node: Record<string, unknown>): Record<string, unknown> | null {
  const marks = Array.isArray(node.marks) ? node.marks : [];
  for (const mark of marks) {
    if (mark && typeof mark === 'object' && (mark as Record<string, unknown>).type === ZONE_MARK) {
      return mark as Record<string, unknown>;
    }
  }
  return null;
}

function collectJsonZones(node: Record<string, unknown>, order: string[], zones: Map<string, InlineZone>): void {
  const type = String(node.type || '');
  const content = Array.isArray(node.content) ? (node.content as Array<Record<string, unknown>>) : [];
  if ((type === 'paragraph' || type === 'heading') && Array.isArray(content)) {
    const paragraphText = joinInlineText({ ...node, content }).trim();
    const attrs = (node.attrs && typeof node.attrs === 'object' ? node.attrs : {}) as Record<string, unknown>;
    const blockId = typeof attrs.id === 'string' ? attrs.id : null;
    for (const child of content) {
      if (!child || typeof child !== 'object' || String(child.type || '') !== 'text') continue;
      const mark = zoneMarkOf(child);
      if (!mark) continue;
      const markAttrs = (mark.attrs && typeof mark.attrs === 'object' ? mark.attrs : {}) as Record<string, unknown>;
      const zoneId = String(markAttrs.zoneId || '').trim();
      if (!zoneId) continue;
      const text = String(child.text ?? '');
      const existing = zones.get(zoneId);
      if (!existing) {
        order.push(zoneId);
        zones.set(zoneId, {
          zoneId,
          instruction: String(markAttrs.instruction || '').trim(),
          phase: String(markAttrs.phase || 'pending'),
          color: Number(markAttrs.color ?? 0) || 0,
          text,
          paragraphText,
          blockId,
          ts: typeof markAttrs.ts === 'string' ? markAttrs.ts : undefined,
        });
      } else {
        existing.text += text;
      }
    }
    return;
  }
  for (const child of content) {
    if (child && typeof child === 'object') collectJsonZones(child, order, zones);
  }
}

export function extractZonesFromContent(content: Record<string, unknown> | null | undefined): InlineZone[] {
  if (!content || typeof content !== 'object') return [];
  const order: string[] = [];
  const zones = new Map<string, InlineZone>();
  collectJsonZones(content, order, zones);
  return order.map((id) => zones.get(id) as InlineZone);
}

export function plainTextFromContent(content: Record<string, unknown> | null | undefined): string {
  if (!content || typeof content !== 'object') return '';
  const blocks = Array.isArray(content.content) ? (content.content as Array<Record<string, unknown>>) : [];
  return blocks
    .map((block) => joinInlineText(block).trim())
    .filter(Boolean)
    .join('\n\n');
}

export function findZoneRange(doc: PMNode, zoneId: string): { from: number; to: number; mark: PMMark } | null {
  let found: { from: number; to: number; mark: PMMark } | null = null;
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    const mark = node.marks.find((m) => m.type.name === ZONE_MARK && m.attrs.zoneId === zoneId);
    if (!mark) return true;
    if (!found) {
      found = { from: pos, to: pos + node.nodeSize, mark };
    } else if (found.to === pos) {
      found = { from: found.from, to: pos + node.nodeSize, mark: found.mark };
    } else {
      // Non-contiguous copies (rare): only use the first zone run.
      return false;
    }
    return false;
  });
  return found;
}

export function findUnmarkedInstructionRanges(doc: PMNode): UnmarkedInstructionRange[] {
  const ranges: UnmarkedInstructionRange[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.name === 'codeBlock') return false;
    node.forEach((child, offset) => {
      if (!child.isText) return;
      if (child.marks.some((m) => m.type.name === ZONE_MARK)) return;
      const text = child.text || '';
      ZONE_INSTRUCTION_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = ZONE_INSTRUCTION_RE.exec(text)) !== null) {
        const instruction = (match[1] || '').trim();
        if (!instruction) continue;
        const from = pos + 1 + offset + match.index;
        ranges.push({ from, to: from + match[0].length, instruction });
      }
    });
    return false;
  });
  return ranges;
}
