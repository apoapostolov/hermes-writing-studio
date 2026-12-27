import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLinkedInPreview } from '../src/shared/linkedin.ts';

function doc(paragraphs: Array<{ text: string; marks?: Array<{ type: string; attrs?: Record<string, unknown> }> }>) {
  return {
    type: 'doc',
    content: paragraphs.map((p) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: p.text, ...(p.marks ? { marks: p.marks } : {}) }],
    })),
  };
}

test('LinkedIn preview omits pending AI blocks and includes generated blocks as plain text', () => {
  const preview = buildLinkedInPreview(
    doc([
      { text: 'My own hook sentence.' },
      {
        text: '{explain the valuation}',
        marks: [{ type: 'aiZone', attrs: { phase: 'pending' } }],
      },
      {
        text: 'Valuation analysis that is already generated.',
        marks: [{ type: 'aiZone', attrs: { phase: 'generated' } }, { type: 'aiProvenance' }],
      },
    ])
  );
  assert.equal(preview.text, 'My own hook sentence.\n\nValuation analysis that is already generated.');
  assert.equal(preview.pendingZoneCount, 1);
  assert.equal(preview.generatedZoneCount, 1);
  assert.equal(preview.charCount, preview.text.length);
  assert.equal(preview.overLimit, false);
  assert.equal(preview.paragraphCount, 2);
});

test('LinkedIn preview limits, hook truncation, and 3000-character warning work', () => {
  const long = 'x'.repeat(3100);
  const preview = buildLinkedInPreview(doc([{ text: long }]));
  assert.equal(preview.overLimit, true);
  assert.equal(preview.isHookTruncated, true);
  assert.match(preview.hookPreview, /… see more$/);
  assert.equal(buildLinkedInPreview(doc([{ text: 'Short post.' }])).isHookTruncated, false);
});
