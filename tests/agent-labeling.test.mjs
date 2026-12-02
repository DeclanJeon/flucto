import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAgentLabelBatch } from '../dist-electron/main/analysis/agentLabelValidation.js';

const baseBatch = () => ({ batchId: 'B001', labeledBy: { agent: 'pi', model: 'm' }, shots: [{ shotId: 'S001' }] });

test('validateAgentLabelBatch accepts a minimal batch', () => {
  const result = validateAgentLabelBatch(baseBatch());
  assert.equal(result.ok, true);
  assert.equal(result.batch.shots[0].shotId, 'S001');
});

test('validateAgentLabelBatch accepts a fully populated shot and scene proposal', () => {
  const batch = baseBatch();
  batch.shots = [{
    shotId: 'S001', shotSize: 'MS', technique: ['rack-focus'], segment: 'action', threatInFrame: null,
    characters: [{ ref: 'hero', speakerGuess: true, pose: null }],
    beats: [{ t: 1.5, event: 'swing', role: 'contact' }], confidence: 0.8, unseen: ['offscreen'],
  }];
  batch.scenes = [{ sceneId: 'SC001', shotIds: ['S001'], rationale: 'same location' }];
  assert.equal(validateAgentLabelBatch(batch).ok, true);
});

test('validateAgentLabelBatch rejects unknown beat role', () => {
  const batch = baseBatch();
  batch.shots[0].beats = [{ t: 1, event: 'hit', role: 'punch' }];
  const result = validateAgentLabelBatch(batch);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('role')), result.errors.join('\n'));
});

test('validateAgentLabelBatch rejects unknown segment value', () => {
  const batch = baseBatch();
  batch.shots[0].segment = 'fight';
  const result = validateAgentLabelBatch(batch);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('segment')));
});

test('validateAgentLabelBatch rejects extra top-level fields and non-numeric beat t', () => {
  const extra = { ...baseBatch(), surprise: true };
  const extraResult = validateAgentLabelBatch(extra);
  assert.equal(extraResult.ok, false);
  assert.ok(extraResult.errors.some((error) => error.includes('surprise')));

  const badT = baseBatch();
  badT.shots[0].beats = [{ t: 'soon', event: 'hit', role: 'contact' }];
  const badTResult = validateAgentLabelBatch(badT);
  assert.equal(badTResult.ok, false);
  assert.ok(badTResult.errors.some((error) => error.includes('/t')));
});

test('validateAgentLabelBatch rejects non-object input', () => {
  assert.equal(validateAgentLabelBatch(null).ok, false);
  assert.equal(validateAgentLabelBatch([]).ok, false);
});
