import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@tiptap/pm/state';
import { AIP_MARK } from '../src/shared/aip.ts';
import { provenanceStats } from '../src/shared/blocks.ts';
import { sharedSchema } from '../src/shared/schema.ts';
import {
  ZONE_MARK,
  extractZonesFromContent,
  findUnmarkedInstructionRanges,
  findZoneRange,
  makeZoneAttrs,
  plainTextFromContent,
  zoneColorIndex,
} from '../src/shared/zones.ts';

test('findUnmarkedInstructionRanges detects brace instructions and marks become idempotent', () => {
  const schema = sharedSchema();
  const text = 'I was thinking about buying Hasbro stocks. {explain hasbro stock valuations}{make a stupid Hasbro joke}';
  const doc = schema.nodes.doc.create({}, [
    schema.nodes.paragraph.create({ id: 'blk_p1' }, [schema.text(text)]),
  ]);

  const ranges = findUnmarkedInstructionRanges(doc);
  assert.equal(ranges.length, 2);
  assert.deepEqual(
    ranges.map((r) => r.instruction),
    ['explain hasbro stock valuations', 'make a stupid Hasbro joke']
  );
  for (const range of ranges) {
    assert.equal(doc.textBetween(range.from, range.to), `{${range.instruction}}`);
  }

  const state = EditorState.create({ doc, schema });
  let next = state.tr;
  const markType = schema.marks[ZONE_MARK];
  for (const range of ranges) {
    next = next.addMark(range.from, range.to, markType.create(makeZoneAttrs(range.instruction)));
  }
  const after = next.doc;
  assert.equal(findUnmarkedInstructionRanges(after).length, 0);

  const zoneRanges = ranges.map((range) => {
    const marks = after.nodeAt(range.from)?.marks ?? [];
    const mark = marks.find((m) => m.type.name === ZONE_MARK);
    assert.ok(mark, 'expected aiZone mark on instruction text');
    return findZoneRange(after, String(mark.attrs.zoneId));
  });
  assert.ok(zoneRanges.every((r) => r !== null));
});

test('extractZonesFromContent reports instruction, paragraph context, and text per zone', () => {
  const schema = sharedSchema();
  const zoneA = schema.marks[ZONE_MARK].create({
    zoneId: 'zone_a',
    instruction: 'explain hasbro stock valuations',
    phase: 'generated',
    color: 1,
    ts: '2026-12-27T00:00:00Z',
  });
  const zoneB = schema.marks[ZONE_MARK].create({
    zoneId: 'zone_b',
    instruction: 'make a stupid Hasbro joke',
    phase: 'pending',
    color: 2,
    ts: '2026-12-27T00:00:00Z',
  });
  const doc = schema.nodes.doc.create({}, [
    schema.nodes.paragraph.create({ id: 'blk_p1' }, [
      schema.text('I was thinking about buying Hasbro stocks. '),
      schema.text('Hasbro trades at a moderate multiple.', [zoneA]),
      schema.text('{make a stupid Hasbro joke}', [zoneB]),
    ]),
  ]);
  const json = doc.toJSON() as Record<string, unknown>;
  const zones = extractZonesFromContent(json);
  assert.equal(zones.length, 2);
  assert.equal(zones[0].zoneId, 'zone_a');
  assert.equal(zones[0].phase, 'generated');
  assert.equal(zones[0].text, 'Hasbro trades at a moderate multiple.');
  assert.equal(zones[1].zoneId, 'zone_b');
  assert.equal(zones[1].phase, 'pending');
  assert.match(zones[0].paragraphText, /buying Hasbro stocks/);
  assert.match(zones[0].paragraphText, /Hasbro trades at a moderate multiple/);
  assert.match(plainTextFromContent(json), /I was thinking about buying Hasbro stocks\./);
});

test('replacing a zone with generated text + aiProvenance counts as AI words while keeping the zone mark', () => {
  const schema = sharedSchema();
  const pending = schema.marks[ZONE_MARK].create(makeZoneAttrs('explain hasbro stock valuations'));
  const doc = schema.nodes.doc.create({}, [
    schema.nodes.paragraph.create({ id: 'blk_p1' }, [
      schema.text('Intro. '),
      schema.text('{explain hasbro stock valuations}', [pending]),
    ]),
  ]);
  const range = findZoneRange(doc, String(pending.attrs.zoneId));
  assert.ok(range);
  const aiMark = schema.marks[AIP_MARK].create({
    agent: 'background',
    action: 'zone.generate',
    ts: '2026-12-27T00:00:00Z',
  });
  const generatedMark = schema.marks[ZONE_MARK].create({
    ...makeZoneAttrs('explain hasbro stock valuations', {
      zoneId: String(pending.attrs.zoneId),
      phase: 'generated',
    }),
  });
  const state = EditorState.create({ doc, schema });
  const replaceTr = state.tr.replaceWith(
    range!.from,
    range!.to,
    schema.text('Hasbro trades at a moderate multiple.', [aiMark, generatedMark])
  );
  const replaced = replaceTr.doc;
  const stats = provenanceStats(replaced);
  assert.equal(stats.aiWords, 6);
  assert.equal(stats.humanWords, 1);
  assert.equal(stats.aiPercent, Math.round((6 / 7) * 1000) / 10);
  const json = replaced.toJSON() as Record<string, unknown>;
  const zones = extractZonesFromContent(json);
  assert.equal(zones[0].phase, 'generated');
  assert.equal(zones[0].text, 'Hasbro trades at a moderate multiple.');
});

test('zoneColorIndex is deterministic and bounded to the pastel palette', () => {
  for (const seed of ['zone_a', 'zone_b', 'zone_123_abc', '']) {
    const idx = zoneColorIndex(seed);
    assert.ok(idx >= 0 && idx < 6);
    assert.equal(zoneColorIndex(seed), idx);
  }
});
