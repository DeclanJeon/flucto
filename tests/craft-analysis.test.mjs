import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { toCsvValue, toCsvDocument, parseCsvWithColumns } from '../dist-electron/main/analysis/csvWriter.js';
import {
  buildProbeArgs,
  buildAudioRmsArgs,
  buildSceneDetectArgs,
  buildLumaArgs,
  buildSilenceArgs,
  buildKeyframeArgs,
  buildTransitionDecodeArgs,
  resolveFfprobePath,
  containsDiskFrameOutput,
} from '../dist-electron/main/analysis/avCommands.js';
import {
  TRANSITION_FRAME_BYTES,
  createTransitionScanner,
  parseShowinfoPtsLine,
  refineCutCandidates,
} from '../dist-electron/main/analysis/transitions.js';
import {
  parseMetadataPrint,
  parseSilenceEvents,
  splitJpegStream,
  toCutCandidates,
  segmentShots,
  samplingWindows,
  computeShotSignals,
  detectAudioOnsets,
  detectSubcutCandidates,
  detectTempoSegments,
  parseProbeJson,
} from '../dist-electron/main/analysis/ffmpegSignals.js';
import {
  validateBookExtracts,
  mergeTechniqueEntries,
  BookExtractValidationError,
} from '../dist-electron/main/services/craftTaxonomy.js';
import { parseSignalHint, matchTechniques, aggregateTechniqueUsage, groupShotsIntoScenes, advanceVisionErrorStreak, shouldAbortVisionRun } from '../dist-electron/main/services/cinematicAnalysis.js';
import { writeStructuredAnalysisReport, assertAnalysisReferences } from '../dist-electron/main/services/analysisReport.js';
import {
  parseVisionCompletionJson,
  resolveVisionProviderConfig,
  labelShotFrames,
  VISION_CONFIDENCE_FLOOR,
} from '../dist-electron/main/services/visionProvider.js';

test('csv cells escape commas, quotes and newlines per RFC 4180', () => {
  assert.equal(toCsvValue('plain'), 'plain');
  assert.equal(toCsvValue(42), '42');
  assert.equal(toCsvValue(null), '');
  assert.equal(toCsvValue(undefined), '');
  assert.equal(toCsvValue('a,b'), '"a,b"');
  assert.equal(toCsvValue('say "hi"'), '"say ""hi"""');
  assert.equal(toCsvValue('line1\nline2'), '"line1\nline2"');
});

test('csv document round-trips CRLF + BOM through the column parser', () => {
  const columns = ['a', 'b'];
  const document = toCsvDocument(columns, [['x,y', 'q"q'], ['ko-한글', '']]);
  assert.ok(document.endsWith('\r\n'));
  assert.ok(document.charCodeAt(0) === 0xFEFF === false); // BOM added at write time, not in document
  const records = parseCsvWithColumns(`\uFEFF${document}`);
  assert.equal(records.length, 2);
  assert.equal(records[0].a, 'x,y');
  assert.equal(records[0].b, 'q"q');
  assert.equal(records[1].a, 'ko-한글');
  assert.equal(records[1].b, '');
  assert.throws(() => toCsvDocument(['a'], [['too', 'wide']]), /row width/);
});

test('every frozen command builder stays disk-free for frames and prints metadata to stdout', () => {
  const ffmpegPath = 'ffmpeg';
  const videoPath = 'clip.mp4';
  const builders = {
    probe: buildProbeArgs({ ffprobePath: resolveFfprobePath(ffmpegPath), videoPath }),
    audioRms: buildAudioRmsArgs({ ffmpegPath, videoPath }),
    scene: buildSceneDetectArgs({ ffmpegPath, videoPath, threshold: 0.3 }),
    luma: buildLumaArgs({ ffmpegPath, videoPath }),
    silence: buildSilenceArgs({ ffmpegPath, videoPath }),
    keyframes: buildKeyframeArgs({ ffmpegPath, videoPath, startS: 1, durationS: 2, frameCount: 3 }),
  };
  assert.ok(resolveFfprobePath('C:/bin/ffmpeg.exe').endsWith('ffprobe.exe'));
  for (const [name, args] of Object.entries(builders)) {
    if (name === 'probe') {
      assert.ok(args.includes('-of') && args.includes('json'));
      continue;
    }
    assert.equal(containsDiskFrameOutput(args), false, `${name} must not write frames to disk`);
    assert.equal(args[args.length - 1], '-', `${name} must end with stdout pipe`);
  }
  assert.ok(builders.audioRms.some((arg) => arg.includes('astats=metadata=1:reset=1')));
  assert.ok(builders.audioRms.some((arg) => arg.includes('lavfi.astats.Overall.RMS_level:file=-')));
  assert.ok(builders.scene.some((arg) => arg.includes('metadata=print:file=-')));
  assert.ok(builders.scene.some((arg) => arg.startsWith('scale=')) && builders.scene.some((arg) => arg.includes("min(480,iw)")));
  assert.ok(builders.luma.some((arg) => arg.includes('signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-')));
  assert.ok(builders.luma.some((arg) => arg.startsWith('fps=2,scale=')));
  assert.ok(builders.keyframes.includes('image2pipe'));
  assert.ok(builders.keyframes.includes('-fps_mode') && builders.keyframes.includes('passthrough'));
  assert.equal(containsDiskFrameOutput(['ffmpeg', '-f', 'image2', 'frame%03d.jpg']), true);
  assert.equal(containsDiskFrameOutput(['ffmpeg', '-f', 'image2pipe', '-']), false);
  assert.equal(
    containsDiskFrameOutput(['ffmpeg', '-f', 'image2pipe', 'out.jpg']),
    true,
    'image2pipe without a trailing stdout dash is a disk write',
  );
});

test('metadata print pairs frame lines with following lavfi metrics', () => {
  const stdout = [
    'frame:12 pts:360 pts_time:6.0',
    'lavfi.scene_score=0.412000',
    'frame:13 pts:372 pts_time:6.2',
    'lavfi.scene_score=0.010000',
    'unrelated line',
  ].join('\n');
  const rows = parseMetadataPrint(stdout);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { frameIndex: 12, ptsS: 6.0, metrics: { 'lavfi.scene_score': 0.412 } });
  assert.equal(rows[1].ptsS, 6.2);
  assert.equal(parseMetadataPrint('').length, 0);
});

test('silence events pair starts with ends and ignore dangling starts', () => {
  const stderr = [
    'some noise',
    '[silencedetect @ 0] silence_start: 1.5',
    '[silencedetect @ 0] silence_end: 3.2 | silence_duration: 1.7',
    '[silencedetect @ 0] silence_start: 9.0',
  ].join('\n');
  const intervals = parseSilenceEvents(stderr);
  assert.deepEqual(intervals, [{ startS: 1.5, endS: 3.2 }]);
});

test('jpeg stream splitting keeps only SOI..EOI payloads', () => {
  const soi = Buffer.from([0xFF, 0xD8]);
  const eoi = Buffer.from([0xFF, 0xD9]);
  const junk = Buffer.from('junk');
  const frameA = Buffer.concat([soi, Buffer.from('AAA'), eoi]);
  const frameB = Buffer.concat([soi, Buffer.from('BB'), eoi]);
  const frames = splitJpegStream(Buffer.concat([junk, frameA, junk, frameB, junk]));
  assert.equal(frames.length, 2);
  assert.ok(frames[0].slice(0, 2).equals(soi));
  assert.ok(frames[0].slice(-2).equals(eoi));
});

test('cut candidates merge nearby clusters and remain estimated without two-sided boundary verification', () => {
  const rows = [
    { frameIndex: 0, ptsS: 1.0, metrics: { 'lavfi.scene_score': 0.6 } },
    { frameIndex: 1, ptsS: 1.1, metrics: { 'lavfi.scene_score': 0.8 } },
    { frameIndex: 2, ptsS: 2.0, metrics: { 'lavfi.scene_score': 0.2 } },
    { frameIndex: 3, ptsS: 2.05, metrics: { 'lavfi.scene_score': 0.3 } },
  ];
  const candidates = toCutCandidates(rows, 0.55);
  assert.deepEqual(candidates, [
    { ptsS: 1.1, score: 0.8, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' },
    { ptsS: 2.05, score: 0.3, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' }
  ]);
  assert.equal(toCutCandidates([], 0.55).length, 0);
});

test('cut candidates preserve boundaries exactly 0.3 s apart by default and honor a custom gap', () => {
  const rows = [1.0, 1.3, 1.6].map((ptsS) => ({
    frameIndex: 0,
    ptsS,
    metrics: { 'lavfi.scene_score': 0.7 },
  }));
  assert.deepEqual(toCutCandidates(rows, 0.55).map((candidate) => candidate.ptsS), [1.0, 1.3, 1.6]);
  assert.deepEqual(toCutCandidates(rows, 0.55, 0.35).map((candidate) => candidate.ptsS), [1.0, 1.6]);
});

test('segmentShots fills windows between boundaries and degrades to sampled mode past the cap', () => {
  const { windows, mode, reason } = segmentShots(
    [
      { ptsS: 2, score: 0.9, cutType: 'HARD-CUT', method: 'ffmpeg-lavfi-scene-score' },
      { ptsS: 5, score: 0.2, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' },
    ],
    8,
    { confirmThreshold: 0.55, maxShots: 3, sampleEveryS: 5 },
  );
  assert.equal(mode, 'full');
  assert.equal(reason, null);
  assert.deepEqual(windows, [
    { index: 0, startS: 0, endS: 2, cutType: 'HARD-CUT', outgoingBoundaryCandidate: { ptsS: 2, score: 0.9, cutType: 'HARD-CUT', method: 'ffmpeg-lavfi-scene-score' } },
    { index: 1, startS: 2, endS: 5, cutType: 'ESTIMATED', outgoingBoundaryCandidate: { ptsS: 5, score: 0.2, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' } },
    { index: 2, startS: 5, endS: 8, cutType: 'UNKNOWN', outgoingBoundaryCandidate: null },
  ]);

  const sampled = segmentShots(
    [{ ptsS: 1, score: 0.9, cutType: 'HARD-CUT', method: 'ffmpeg-lavfi-scene-score' }],
    8,
    { confirmThreshold: 0.55, maxShots: 1, sampleEveryS: 4 },
  );
  assert.equal(sampled.mode, 'sampled');
  assert.ok(sampled.reason.includes('cap'));
  assert.equal(sampled.windows.length, 2);
  assert.deepEqual(sampled.windows.map((window) => window.outgoingBoundaryCandidate), [null, null]);
  assert.equal(windows.at(-1).outgoingBoundaryCandidate, null);
});

test('sampling windows cover the duration without floating residue', () => {
  const windows = samplingWindows(10, 3);
  assert.deepEqual(windows.map((window) => [window.startS, window.endS]), [[0, 3], [3, 6], [6, 9], [9, 10]]);
});

test('computeShotSignals aggregates luma/silence signals inside the window only', () => {
  const window = { index: 0, startS: 1, endS: 4, cutType: 'HARD-CUT' };
  const lumaRows = [
    { frameIndex: 0, ptsS: 0.5, metrics: { 'lavfi.signalstats.YAVG': 200 } },
    { frameIndex: 1, ptsS: 2.0, metrics: { 'lavfi.signalstats.YAVG': 100 } },
    { frameIndex: 2, ptsS: 3.0, metrics: { 'lavfi.signalstats.YAVG': 120 } },
    { frameIndex: 3, ptsS: 4.5, metrics: { 'lavfi.signalstats.YAVG': 10 } },
  ];
  const signals = computeShotSignals(window, [], lumaRows, [{ startS: 2.5, endS: 3.5 }]);
  assert.equal(signals.lumaMean, 110);
  assert.equal(signals.silenceRatio, 0.3333);
  assert.ok(signals.brightnessTrend > 0);
  assert.ok(signals.motion > 0);
  assert.equal(signals.audioRmsMean, null);
});

test('audio RMS is measured per shot and no detected silence means zero when an audio stream exists', () => {
  const window = { index: 0, startS: 1, endS: 3, cutType: 'UNKNOWN' };
  const signals = computeShotSignals(window, [], [], [], [
    { frameIndex: 1, ptsS: 1.5, metrics: { 'lavfi.astats.Overall.RMS_level': -20 } },
    { frameIndex: 2, ptsS: 2.5, metrics: { 'lavfi.astats.Overall.RMS_level': -40 } },
    { frameIndex: 3, ptsS: 3.5, metrics: { 'lavfi.astats.Overall.RMS_level': -3 } },
  ], true);
  assert.equal(signals.audioRmsMean, 0.055);
  assert.equal(signals.silenceRatio, 0);
});

test('parseSignalHint accepts threshold forms and rejects free text', () => {
  assert.deepEqual(parseSignalHint('motion>=0.4'), { operand: 'motion', operator: '>=', value: 0.4 });
  assert.deepEqual(parseSignalHint('lumaMean=110'), { operand: 'lumaMean', operator: '=', value: 110 });
  assert.equal(parseSignalHint('hard-cut'), null);
  assert.equal(parseSignalHint('scene_height>2'), null);
});

const taxonomyRow = (overrides = {}) => ({
  techniqueId: 'CTX-TST-00000001',
  craftDomain: 'editing',
  lifecycleStage: '05-post-production',
  titleKo: '하드컷 리듬 편집',
  titleEn: 'hard-cut rhythm editing',
  definition: 'test definition',
  whenToUse: '',
  howToApply: '',
  pitfalls: '',
  anchorTermsKo: [],
  anchorTermsEn: [],
  signalHints: [],
  sourceBook: 'test.md',
  sourceLocator: 'line 1',
  evidenceLevel: 'reviewed',
  taxonomyVersion: '1.0.1+seed',
  ...overrides,
});

test('analysis reference validation rejects dangling and duplicate IDs', () => {
  const valid = { evidence: [{ id: 'E1' }], scenes: [{ id: 'SC1', shotIds: ['SH1'], claims: {} }], shots: [{ id: 'SH1', sceneId: 'SC1', techniqueApplicationIds: [], claims: {} }], techniqueApplications: [], productionPlan: [{ id: 'T1', evidenceIds: ['E1'], toolRecommendationIds: [] }], toolRecommendations: [] };
  assert.doesNotThrow(() => assertAnalysisReferences(valid));
  assert.throws(() => assertAnalysisReferences({ ...valid, shots: [{ ...valid.shots[0], sceneId: 'missing' }] }), /unknown id missing/);
  assert.throws(() => assertAnalysisReferences({ ...valid, evidence: [{ id: 'E1' }, { id: 'E1' }] }), /duplicate id/);
});

test('structured report emits evidence-linked JSON and CSVs without persisting frame bytes', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-report-test-'));
  try {
    const videoPath = path.join(tempDir, 'input.mp4');
    const outputDir = path.join(tempDir, 'out');
    fs.writeFileSync(videoPath, 'test-video-placeholder');
    const technique = taxonomyRow({ techniqueId: 'CTX-CAM-00000001', howToApply: 'Use a locked-off medium shot.' });
    const observation = {
      videoPath, videoName: 'input.mp4', shotId: 'S001', sceneId: 'SC01', index: 0,
      startS: 0, endS: 2, durationS: 2, startTimecode: '00:00:00.000', endTimecode: '00:00:02.000',
      cutType: 'UNKNOWN', outgoingBoundaryCandidate: { timeSeconds: 2, score: 0.72, method: 'ffmpeg-lavfi-scene-score', verification: 'estimated' }, signals: { motion: 0.1, cutScoreMax: 0, lumaMean: 90, lumaStddev: 2, brightnessTrend: 0, audioRmsMean: null, silenceRatio: null },
      labels: { shotSize: 'medium', confidence: 0.8 }, visionOutcome: 'labeled', frameRequestAttempted: true, frameRequestResponseReceived: true, frameRequestDestination: 'external-provider', matchedTechniqueIds: [technique.techniqueId],
      matchedEvidence: ['scene observation'], unmatchedAnchors: [], analysisStatus: 'labeled',
    };
    const secondObservation = { ...observation, shotId: 'S002', index: 1, startS: 2, endS: 4, durationS: 2, startTimecode: '00:00:02.000', endTimecode: '00:00:04.000', labels: {}, visionOutcome: 'request-failed', visionFailureCode: 'http-error', frameRequestResponseReceived: true, frameRequestDestination: 'codex-cli', outgoingBoundaryCandidate: null, analysisStatus: 'signal-only' };
    const result = await writeStructuredAnalysisReport({
      request: { videoPath, sourceUrl: 'https://www.youtube.com/watch?v=test&list=private-list&token=secret#fragment', craftDir: tempDir, outputDir, budget: { maxFramesPerShot: 3, maxApiCalls: 1 }, vision: { enabled: true, provider: { provider: 'codex-cli', baseURL: '', model: 'gpt-6-luna', apiKey: '' } }, sceneThreshold: 0.3 },
      probe: { path: videoPath, durationS: 4, width: 640, height: 360, fps: 30, hasAudio: false },
      observations: [observation, secondObservation], taxonomyRows: [technique], segmentationMode: { mode: 'full', reason: null }, startedAt: new Date(0).toISOString(),
      visionSummary: { attemptedModelCalls: 2, modelCallLimit: 2, labeledShots: 1, signalOnlyShots: 1, partialReasons: ['http-error'], frameRequestAttempted: true, frameRequestResponseReceived: true, externalFrameRequestAttempted: true, localServerFrameRequestAttempted: true, externalOnwardTransmission: null },
    });
    const data = JSON.parse(fs.readFileSync(result.analysisJsonPath, 'utf8'));
    const schema = JSON.parse(fs.readFileSync(new URL('../schemas/analysis-run.v1.schema.json', import.meta.url), 'utf8'));
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    assert.equal(ajv.validate(schema, data), true, JSON.stringify(ajv.errors));
    const legacyData = structuredClone(data);
    for (const shot of legacyData.shots) delete shot.boundaryCandidate;
    assert.equal(ajv.validate(schema, legacyData), true, JSON.stringify(ajv.errors));
    assert.equal(data.schemaVersion, '1.0.0');
    assert.equal(data.status, 'partial');
    assert.deepEqual(data.visionSummary.partialReasons, ['http-error']);
    assert.equal(data.visionSummary.attemptedModelCalls, 2);
    assert.equal(data.shots[1].visionFailureCode, 'http-error');
    const frameEvidence = data.evidence.filter((entry) => entry.kind === 'frame');
    assert.equal(frameEvidence.length, 2);
    assert.equal(frameEvidence[0].requestDestination, 'external-provider');
    assert.equal(frameEvidence[0].frameRequestResponseReceived, true);
    assert.equal(frameEvidence[0].transmittedExternally, true);
    assert.equal(frameEvidence[0].externalOnwardTransmission, null);
    assert.equal(frameEvidence[1].requestDestination, 'codex-cli');
    assert.equal(frameEvidence[1].frameRequestResponseReceived, true);
    assert.equal(frameEvidence[1].transmittedExternally, null);
    assert.equal(frameEvidence[1].externalOnwardTransmission, null);
    assert.equal(data.visionSummary.externalOnwardTransmission, null);
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'));
    assert.equal(manifest.externalOnwardTransmission, null);
    assert.equal(manifest.status, 'partial');
    assert.equal(manifest.visionSummary.attemptedModelCalls, 2);
    assert.equal(manifest.frameRequestAttempted, true);
    assert.equal(data.source.kind, 'url');
    assert.equal(data.source.canonicalUrl, 'https://www.youtube.com/watch?v=test');
    assert.equal(data.shots[0].claims.shotSize.evidenceLevel, 'INFERRED');
    assert.equal(data.shots[0].claims.shotSize.confidence, 0.8);
    assert.match(data.shots[0].claims.shotSize.reason, /model-reported score, uncalibrated/);
    assert.equal(data.shots[1].claims.shotSize.evidenceLevel, 'UNKNOWN');
    assert.equal(data.shots[1].claims.shotSize.confidence, null);
    assert.equal(data.shots[0].claims.motion.evidenceLevel, 'UNKNOWN');
    assert.deepEqual(data.shots[0].boundaryCandidate, { timeSeconds: 2, score: 0.72, method: 'ffmpeg-lavfi-scene-score', verification: 'estimated' });
    assert.equal(data.shots[0].boundaryType, 'unknown');
    assert.equal(data.shots[0].boundaryConfidence, null);
    const shotsCsv = fs.readFileSync(path.join(outputDir, 'shots.csv'), 'utf8');
    assert.match(shotsCsv, /boundary_candidate_time_s.*boundary_candidate_score.*boundary_candidate_method.*boundary_candidate_verification/);
    assert.match(shotsCsv, /vision_outcome.*vision_failure_code.*frame_request_attempted.*frame_request_response_received.*frame_request_destination/);
    assert.match(shotsCsv, /2,0\.72,ffmpeg-lavfi-scene-score,estimated/);
    assert.match(shotsCsv, /S002,[^\r\n]*,unknown,,/);
    const shotRows = parseCsvWithColumns(fs.readFileSync(path.join(outputDir, 'shots.csv'), 'utf8'));
    assert.equal(JSON.parse(shotRows[0].claims).shotSize.confidence, 0.8);
    assert.equal(JSON.parse(shotRows[1].claims).shotSize.evidenceLevel, 'UNKNOWN');
    assert.equal(JSON.parse(shotRows[1].claims).shotSize.confidence, null);
    assert.equal(shotRows[0].vision_outcome, 'labeled');
    assert.equal(shotRows[1].vision_failure_code, 'http-error');
    assert.equal(shotRows[1].frame_request_destination, 'codex-cli');
    const evidenceRows = parseCsvWithColumns(fs.readFileSync(path.join(outputDir, 'evidence.csv'), 'utf8'));
    const frameEvidenceRow = evidenceRows.find((row) => row.kind === 'frame');
    assert.equal(frameEvidenceRow.frameRequestAttempted, 'true');
    assert.equal(frameEvidenceRow.requestDestination, 'external-provider');
    assert.equal(data.techniqueApplications.length, 2);
    assert.ok(data.productionPlan.length >= 6);
    assert.equal(data.toolRecommendations.length, 1);
    assert.equal(data.toolRecommendations[0].relatedTaskIds.length, 1);
    assert.equal(data.productionPlan.filter((task) => task.stage === 'post-production').every((task) => task.toolRecommendationIds.includes(data.toolRecommendations[0].id)), true);
    assert.equal(data.productionPlan.filter((task) => task.stage === 'pre-production').every((task) => task.toolRecommendationIds.length === 0), true);
    assert.equal(data.productionPlan.filter((task) => task.stage === 'production').every((task) => !task.toolRecommendationIds.includes(data.toolRecommendations[0].id)), true);
    assert.equal(data.toolRecommendations[0].name, 'DaVinci Resolve');
    assert.equal(data.toolRecommendations[0].claim.evidenceLevel, 'INFERRED');
    assert.equal(data.toolRecommendations[0].pricingStatus, 'unknown');
    assert.equal(data.toolRecommendations[0].licenseStatus, 'unknown');
    assert.equal(result.toolRecommendationsPath, path.join(outputDir, 'tool_recommendations.csv'));
    assert.equal(data.evidence.find((entry) => entry.id === 'E-TOOL-DAVINCI-RESOLVE').evidenceLevel, 'SOURCE_CONFIRMED');
    for (const name of ['scenes.csv', 'evidence.csv', 'technique_applications.csv', 'production_plan.csv', 'tool_recommendations.csv', 'manifest.json']) {
      assert.ok(fs.existsSync(path.join(outputDir, name)), `${name} emitted`);
    }
    assert.equal(fs.readdirSync(outputDir).some((name) => /frame|\.jpe?g$/i.test(name)), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('scene grouping is distinct from cuts and only merges adjacent shots with multiple matching labels', () => {
  const makeShot = (shotId, labels) => ({ shotId, sceneId: '', labels });
  const shots = [
    makeShot('S001', { subjectKind: 'person', palette: 'warm', lightingType: 'soft' }),
    makeShot('S002', { subjectKind: 'person', palette: 'warm', lightingType: 'hard' }),
    makeShot('S003', { subjectKind: 'landscape', palette: 'cool', lightingType: 'hard' }),
    makeShot('S004', {}),
  ];
  groupShotsIntoScenes(shots);
  assert.equal(shots[0].sceneId, shots[1].sceneId, 'two matching semantic labels can group across a hard cut');
  assert.notEqual(shots[1].sceneId, shots[2].sceneId, 'subject contradiction starts a new scene');
  assert.notEqual(shots[2].sceneId, shots[3].sceneId, 'unknown scene labels are not silently merged');
});

test('matchTechniques joins signal hints and requires anchors only when labeled', () => {
  const labels = {};
  const signals = { motion: 0.5, cutScoreMax: 0.9, lumaMean: 110, lumaStddev: 20, brightnessTrend: 0, audioRmsMean: null, silenceRatio: 0.5 };
  const hintOnly = taxonomyRow({ signalHints: ['hard-cut', 'motion>=0.4'] });
  const outcome = matchTechniques('HARD-CUT', signals, labels, [hintOnly]);
  assert.deepEqual(outcome.matchedIds, ['CTX-TST-00000001']);
  assert.ok(outcome.matchedEvidence[0].includes('hint hard-cut'));
  assert.equal(matchTechniques('ESTIMATED', signals, labels, [hintOnly]).matchedIds.length, 0);

  const anchored = taxonomyRow({
    techniqueId: 'CTX-TST-00000002',
    anchorTermsEn: ['on-the-nose cut'],
    signalHints: ['hard-cut'],
  });
  const anchorMiss = matchTechniques('HARD-CUT', signals, labels, [anchored]);
  assert.equal(anchorMiss.matchedIds.length, 0);
  assert.deepEqual(anchorMiss.unmatchedAnchors, ['on-the-nose cut']);
  const anchorHit = matchTechniques('HARD-CUT', signals, { composition: 'on-the-nose cut' }, [anchored]);
  assert.deepEqual(anchorHit.matchedIds, ['CTX-TST-00000002']);
});

test('matchTechniques rejects duplicated generic anchors and substring-only matches', () => {
  const signals = { motion: 0.1, cutScoreMax: 0, lumaMean: 90, lumaStddev: 2, brightnessTrend: 0, audioRmsMean: null, silenceRatio: null };
  const generic = taxonomyRow({
    techniqueId: 'CTX-PRE-421a6e75',
    anchorTermsEn: ['Production', 'Production', 'post-production', 'distribution', 'cinematic', 'camera', 'edit'],
  });
  const genericResult = matchTechniques('UNKNOWN', signals, { composition: 'Production' }, [generic]);
  assert.deepEqual(genericResult.matchedIds, []);
  assert.deepEqual(genericResult.matchedEvidence, []);

  const substring = taxonomyRow({ techniqueId: 'CTX-TST-SUBSTRING', anchorTermsEn: ['edit'] });
  assert.deepEqual(matchTechniques('UNKNOWN', signals, { composition: 'credit sequence' }, [substring]).matchedIds, []);

  const casedDuplicates = taxonomyRow({
    techniqueId: 'CTX-TST-CASE-DUP',
    anchorTermsEn: ['on-the-nose cut', 'ON-THE-NOSE CUT'],
  });
  const specificMatch = matchTechniques('UNKNOWN', signals, { composition: 'on-the-nose cut' }, [casedDuplicates]);
  assert.deepEqual(specificMatch.matchedIds, ['CTX-TST-CASE-DUP']);
  assert.equal(specificMatch.matchedEvidence.length, 1);
  assert.equal((specificMatch.matchedEvidence[0].match(/anchor '/g) ?? []).length, 1);
});

test('aggregateTechniqueUsage counts hits, keeps taxonomy rows, and sorts deterministically', () => {
  const observations = [
    { videoPath: 'v.mp4', shotId: 'S001', startTimecode: '0:00:00.000', matchedTechniqueIds: ['A'] },
    { videoPath: 'v.mp4', shotId: 'S002', startTimecode: '0:00:02.000', matchedTechniqueIds: ['A', 'B'] },
    { videoPath: 'v.mp4', shotId: 'S003', startTimecode: '0:00:04.000', matchedTechniqueIds: ['A'] },
    { videoPath: 'v.mp4', shotId: 'S004', startTimecode: '0:00:06.000', matchedTechniqueIds: ['ZZZ-missing'] },
  ];
  const outcome = aggregateTechniqueUsage(observations, [
    taxonomyRow({ techniqueId: 'A' }),
    taxonomyRow({ techniqueId: 'B', evidenceLevel: 'unverified' }),
  ]);
  const byId = Object.fromEntries(outcome.rows.map((row) => [row.techniqueId, row]));
  assert.equal(byId.A.hits, 3);
  assert.equal(byId.A.firstShot, 'S001');
  assert.equal(byId.A.usageMode, 'motif');
  assert.equal(byId.B.hits, 1);
  assert.equal(byId.B.usageMode, 'single');
  assert.ok(!byId['ZZZ-missing']);
  assert.equal(outcome.rows.at(-1).techniqueId, 'B');
});

test('book extracts validate entries, reject overlong definitions, and dedupe on merge', () => {
  const good = {
    craftDomain: 'camera',
    lifecycleStage: '04-production',
    titleKo: '프레임 안 밀기',
    titleEn: 'do-not-push-the-frame',
    definition: 'paraphrase under the cap',
    anchorTermsKo: ['프레임'],
  };
  const { entries, rejected } = validateBookExtracts([
    good,
    { ...good, definition: 'x'.repeat(401) },
    { ...good, definition: 'y'.repeat(400) },
    null,
  ]);
  assert.equal(entries.length, 2);
  assert.equal(rejected, 2);
  assert.equal(entries[0].evidenceLevel, 'unverified');
  assert.equal(entries[1].definition.length, 400);
  assert.throws(() => validateBookExtracts({}), BookExtractValidationError);
  assert.throws(
    () => validateBookExtracts([{ definition: 'x', craftDomain: 'camera', lifecycleStage: '01-development' }]),
    /title/,
  );
  assert.throws(
    () => validateBookExtracts([{ ...good, lifecycleStage: '00-none' }]),
    /lifecycle_stage/,
  );
  const merged = mergeTechniqueEntries([good, { ...good, titleKo: '다른 제목', anchorTermsEn: ['second term'] }]);
  assert.equal(merged.length, 1);
  assert.ok(merged[0].anchorTermsEn.includes('second term'));
});

test('vision completion parse locks the schema and demotes low confidence to UNKNOWN', () => {
  const good = JSON.stringify({
    shotSize: 'medium',
    cameraMotion: 'static',
    composition: 'rule of thirds',
    confidence: 0.83,
    observedInstead: 'hidden',
  });
  const parsed = parseVisionCompletionJson(good);
  assert.equal(parsed.labels.shotSize, 'medium');
  assert.equal(parsed.labels.cameraMotion, 'static');
  assert.equal(parsed.rawConfidence, 0.83);
  assert.equal(parsed.labels.observedInstead, undefined);

  const low = parseVisionCompletionJson(JSON.stringify({ shotSize: 'wide', confidence: VISION_CONFIDENCE_FLOOR - 0.01 }));
  assert.ok(!('shotSize' in low.labels));

  assert.equal(parseVisionCompletionJson('```json\n{"confidence": 0.9, "palette": "warm"}\n```').labels.palette, 'warm');
  assert.equal(parseVisionCompletionJson('not json at all').labels, null);
  assert.equal(parseVisionCompletionJson('[1,2,3]').labels, null);
});

test('vision config accepts Codex CLI subscription auth and OpenAI-compatible settings', () => {
  const codex = resolveVisionProviderConfig({ FLUCTO_VISION_PROVIDER: 'codex-cli', FLUCTO_VISION_MODEL: 'gpt-6-luna', FLUCTO_CODEX_PATH: '/usr/local/bin/codex' });
  assert.deepEqual(codex, { provider: 'codex-cli', baseURL: '', model: 'gpt-6-luna', apiKey: '', codexPath: '/usr/local/bin/codex' });
  assert.equal(resolveVisionProviderConfig({ FLUCTO_VISION_PROVIDER: 'opencode-local', FLUCTO_VISION_MODEL: 'vision' }), null);
  assert.equal(resolveVisionProviderConfig({}), null);
  assert.equal(resolveVisionProviderConfig({ FLUCTO_VISION_BASE_URL: 'https://api.example/v1', FLUCTO_VISION_API_KEY: 'k' }), null);
  const openai = resolveVisionProviderConfig({ FLUCTO_VISION_PROVIDER: 'openai', FLUCTO_VISION_BASE_URL: 'https://api.example/v1', FLUCTO_VISION_API_KEY: 'k', FLUCTO_VISION_MODEL: 'vl-model' });
  assert.deepEqual(openai, { provider: 'openai', baseURL: 'https://api.example/v1', model: 'vl-model', apiKey: 'k' });
});

test('vision model attempts consume budget on HTTP/network failure without leaking response bodies', async () => {
  const frames = [{ base64: 'QQ==', mime: 'image/jpeg' }];
  const signals = { cutScoreMax: 0.5, lumaMean: 60, lumaStddev: 6, brightnessTrend: 0 };
  const config = { provider: 'openai', baseURL: 'https://provider.example/v1', model: 'vision', apiKey: 'test-only' };
  let responseReceived = false;
  const counter = { used: 0, limit: 1, onFrameResponseReceived: () => { responseReceived = true; } };
  const secretBody = 'private-provider-detail';
  await assert.rejects(
    labelShotFrames(config, frames, signals, counter, async () => ({ ok: false, status: 500, text: async () => secretBody })),
    (error) => error.code === 'http-error' && !error.message.includes(secretBody),
  );
  assert.equal(counter.used, 1);
  assert.equal(responseReceived, true);
  let called = false;
  await assert.rejects(labelShotFrames(config, frames, signals, counter, async () => { called = true; throw new Error('network detail'); }), /budget/);
  assert.equal(called, false);

  let networkResponseReceived = false;
  const networkCounter = { used: 0, limit: 1, onFrameResponseReceived: () => { networkResponseReceived = true; } };
  await assert.rejects(labelShotFrames(config, frames, signals, networkCounter, async () => { throw new Error('network detail'); }), (error) => error.code === 'network-error' && !error.message.includes('network detail'));
  assert.equal(networkCounter.used, 1);
  assert.equal(networkResponseReceived, false);
});

test('vision parser distinguishes malformed and valid high-confidence empty output', async () => {
  const frames = [{ base64: 'QQ==', mime: 'image/jpeg' }];
  const signals = { cutScoreMax: 0.5, lumaMean: 60, lumaStddev: 6, brightnessTrend: 0 };
  const config = { provider: 'openai', baseURL: 'https://provider.example/v1', model: 'vision', apiKey: 'test-only' };
  const responseFor = (content) => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
  const malformed = await labelShotFrames(config, frames, signals, { used: 0, limit: 2 }, async () => responseFor('not json'));
  assert.equal(malformed.labels, null);
  assert.equal(malformed.failureCode, 'malformed-response');
  assert.deepEqual(advanceVisionErrorStreak(4, Boolean(malformed.failureCode)), { streak: 5, shouldAbort: true });
  assert.deepEqual(advanceVisionErrorStreak(3, false), { streak: 0, shouldAbort: false });
  assert.equal(shouldAbortVisionRun('provider-rejected'), true);
  assert.equal(shouldAbortVisionRun('provider-unavailable'), true);
  assert.equal(shouldAbortVisionRun('http-error'), false);
  const empty = await labelShotFrames(config, frames, signals, { used: 0, limit: 2 }, async () => responseFor(JSON.stringify({ shotSize: null, cameraMotion: '', confidence: 0.99 })));
  assert.equal(empty.labels, null);
  assert.equal(empty.failureCode, undefined);
});

test('computeShotSignals computes cutScoreMax as the maximum scene score in the shot window', () => {
  const window = { shotIndex: 0, startS: 0, endS: 4 };
  const sceneRows = [
    { ptsS: 1, metrics: { 'lavfi.scene_score': 0.1 } },
    { ptsS: 2, metrics: { 'lavfi.scene_score': 0.2 } },
    { ptsS: 3, metrics: { 'lavfi.scene_score': 0.9 } },
  ];
  const lumaRows = [
    { ptsS: 1, metrics: { 'lavfi.signalstats.YAVG': 100 } },
    { ptsS: 3, metrics: { 'lavfi.signalstats.YAVG': 120 } },
  ];
  const signals = computeShotSignals(window, sceneRows, lumaRows, []);
  assert.equal(signals.cutScoreMax, 0.9);
});

test('parseProbeJson clamps container duration to shorter video stream duration', () => {
  const stdout = JSON.stringify({
    streams: [
      { codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '60/1', duration: '30.058644' },
      { codec_type: 'audio', duration: '30.116281' },
    ],
    format: { duration: '30.116281' },
  });
  const probe = parseProbeJson(stdout, 'tail.mp4');
  assert.equal(probe.durationS, 30.058644);
  assert.equal(probe.hasAudio, true);

  // Falls back to format.duration when video stream duration is absent
  const fallbackStdout = JSON.stringify({
    streams: [{ codec_type: 'video', width: 1280, height: 720, avg_frame_rate: '24/1' }],
    format: { duration: '12.5' },
  });
  assert.equal(parseProbeJson(fallbackStdout, 'no-stream-dur.mp4').durationS, 12.5);
});

test('detectSubcutCandidates finds internal peaks in long shots (>4 s) and skips short shots', () => {
  const motionRows = [
    { frameIndex: 1, ptsS: 1.0, metrics: { 'lavfi.scene_score': 0.05 } },
    { frameIndex: 2, ptsS: 2.0, metrics: { 'lavfi.scene_score': 0.22 } },
    { frameIndex: 3, ptsS: 2.2, metrics: { 'lavfi.scene_score': 0.18 } }, // within 0.5 s of 2.0 -> merged
    { frameIndex: 4, ptsS: 4.1, metrics: { 'lavfi.scene_score': 0.19 } },
  ];
  assert.deepEqual(detectSubcutCandidates({ startS: 0, endS: 6 }, motionRows), [2, 4.1]);
  assert.deepEqual(detectSubcutCandidates({ startS: 0, endS: 4 }, motionRows), []);
});

test('detectAudioOnsets catches >=6 dB spikes above floor and ignores flat/silent audio', () => {
  const audioRmsRows = [
    { frameIndex: 0, ptsS: 0.25, metrics: { 'lavfi.astats.Overall.RMS_level': -36 } },
    { frameIndex: 1, ptsS: 0.5, metrics: { 'lavfi.astats.Overall.RMS_level': -35 } },
    { frameIndex: 2, ptsS: 0.75, metrics: { 'lavfi.astats.Overall.RMS_level': -18 } }, // +17 dB spike
    { frameIndex: 3, ptsS: 1.0, metrics: { 'lavfi.astats.Overall.RMS_level': -34 } },
    { frameIndex: 4, ptsS: 1.5, metrics: { 'lavfi.astats.Overall.RMS_level': -20 } }, // +14 dB spike
  ];
  assert.deepEqual(detectAudioOnsets({ startS: 0, endS: 2 }, audioRmsRows), [0.75, 1.5]);

  const flatRows = [
    { frameIndex: 0, ptsS: 0.25, metrics: { 'lavfi.astats.Overall.RMS_level': -25 } },
    { frameIndex: 1, ptsS: 0.5, metrics: { 'lavfi.astats.Overall.RMS_level': -24 } },
    { frameIndex: 2, ptsS: 0.75, metrics: { 'lavfi.astats.Overall.RMS_level': -23 } },
  ];
  assert.deepEqual(detectAudioOnsets({ startS: 0, endS: 2 }, flatRows), []);
});

test('detectTempoSegments detects slow_motion and fast_action inside active shots and skips static shots', () => {
  const activeMotion = [
    { frameIndex: 1, ptsS: 0.5, metrics: { 'lavfi.scene_score': 0.05 } },
    { frameIndex: 2, ptsS: 0.75, metrics: { 'lavfi.scene_score': 0.01 } },
    { frameIndex: 3, ptsS: 1.0, metrics: { 'lavfi.scene_score': 0.01 } },
    { frameIndex: 4, ptsS: 1.25, metrics: { 'lavfi.scene_score': 0.01 } },
    { frameIndex: 5, ptsS: 1.5, metrics: { 'lavfi.scene_score': 0.04 } },
    { frameIndex: 6, ptsS: 1.75, metrics: { 'lavfi.scene_score': 0.12 } },
    { frameIndex: 7, ptsS: 2.0, metrics: { 'lavfi.scene_score': 0.14 } },
    { frameIndex: 8, ptsS: 2.25, metrics: { 'lavfi.scene_score': 0.04 } },
  ];
  const segments = detectTempoSegments({ startS: 0, endS: 3 }, activeMotion);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].kind, 'slow_motion');
  assert.equal(segments[0].startS, 0.75);
  assert.equal(segments[0].endS, 1.25);
  assert.equal(segments[1].kind, 'fast_action');
  assert.equal(segments[1].startS, 1.75);
  assert.equal(segments[1].endS, 2.0);

  const staticMotion = activeMotion.map((row) => ({ ...row, metrics: { 'lavfi.scene_score': 0.005 } }));
  assert.deepEqual(detectTempoSegments({ startS: 0, endS: 3 }, staticMotion), []);
});

test('computeShotSignals includes optional subcutCandidatesS, audioOnsetsS and tempoSegments only when present', () => {
  const window = { index: 0, startS: 0, endS: 5, cutType: 'HARD-CUT' };
  const plain = computeShotSignals(window, [], [], [], [], false, []);
  assert.equal('subcutCandidatesS' in plain, false);
  assert.equal('audioOnsetsS' in plain, false);
  assert.equal('tempoSegments' in plain, false);

  const rich = computeShotSignals(
    window,
    [],
    [],
    [],
    [
      { frameIndex: 0, ptsS: 0.25, metrics: { 'lavfi.astats.Overall.RMS_level': -35 } },
      { frameIndex: 1, ptsS: 0.5, metrics: { 'lavfi.astats.Overall.RMS_level': -18 } },
      { frameIndex: 2, ptsS: 0.75, metrics: { 'lavfi.astats.Overall.RMS_level': -32 } },
    ],
    true,
    [
      { frameIndex: 1, ptsS: 0.5, metrics: { 'lavfi.scene_score': 0.05 } },
      { frameIndex: 2, ptsS: 0.75, metrics: { 'lavfi.scene_score': 0.01 } },
      { frameIndex: 3, ptsS: 1.0, metrics: { 'lavfi.scene_score': 0.01 } },
      { frameIndex: 4, ptsS: 1.25, metrics: { 'lavfi.scene_score': 0.01 } },
      { frameIndex: 5, ptsS: 1.5, metrics: { 'lavfi.scene_score': 0.2 } },
      { frameIndex: 6, ptsS: 1.75, metrics: { 'lavfi.scene_score': 0.22 } },
    ],
  );
  assert.deepEqual(rich.subcutCandidatesS, [1.75]);
  assert.deepEqual(rich.audioOnsetsS, [0.5]);
  assert.equal(rich.tempoSegments?.length, 2);
});

test('buildTransitionDecodeArgs uses 32x18 rgb24 rawvideo stdout pipe without disk output', () => {
  const args = buildTransitionDecodeArgs({ ffmpegPath: 'ffmpeg', videoPath: 'clip.mp4' });
  assert.equal(containsDiskFrameOutput(args), false);
  assert.equal(args[args.length - 1], '-');
  assert.ok(args.includes('scale=32:18,format=rgb24,showinfo'));
  assert.ok(parseShowinfoPtsLine('[Parsed_showinfo_2 @ 0x1] n:  12 pts:  1200 pts_time:0.480000 pos:123') === 0.48);
  assert.equal(parseShowinfoPtsLine('unrelated stderr line'), null);
});

test('createTransitionScanner detects flash return and linear fade/dissolve and refineCutCandidates updates cuts', () => {
  const solid = (value) => new Uint8Array(TRANSITION_FRAME_BYTES).fill(value);

  // Flash: 20 -> 220 -> 20 within 0.08 s
  const flashScanner = createTransitionScanner();
  flashScanner.push(0.92, solid(20));
  flashScanner.push(0.96, solid(20));
  flashScanner.push(1.00, solid(220));
  flashScanner.push(1.04, solid(20));
  const flashScan = flashScanner.finish();
  assert.equal(flashScan.flashCandidates.length, 1);
  assert.equal(flashScan.gradualCandidates.length, 0);

  const flashRefined = refineCutCandidates(
    [
      { ptsS: 1.0, score: 0.9, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' },
      { ptsS: 1.04, score: 0.9, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' },
      { ptsS: 3.0, score: 0.8, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' },
    ],
    flashScan,
  );
  assert.equal(flashRefined.summary.removedFlashCuts, 2);
  assert.deepEqual(flashRefined.candidates.map((c) => c.ptsS), [3.0]);

  // Linear fade/dissolve: 0 -> 255 over 1.0 s (25 frames at 25 fps)
  const fadeScanner = createTransitionScanner();
  for (let i = 0; i < 25; i += 1) {
    fadeScanner.push(1.0 + i * 0.04, solid(Math.round((i / 24) * 255)));
  }
  const fadeScan = fadeScanner.finish();
  assert.equal(fadeScan.gradualCandidates.length, 1);
  assert.ok(Math.abs(fadeScan.gradualCandidates[0].timeS - 1.48) < 0.1, String(fadeScan.gradualCandidates[0].timeS));

  const fadeAdded = refineCutCandidates([], fadeScan);
  assert.equal(fadeAdded.summary.addedGradualCuts, 1);
  assert.equal(fadeAdded.candidates[0].method, 'linear-image-change-candidate');

  // Existing cut inside gradual window is not duplicated
  const fadeAlreadyCovered = refineCutCandidates(
    [{ ptsS: 1.5, score: 0.7, cutType: 'ESTIMATED', method: 'ffmpeg-lavfi-scene-score' }],
    fadeScan,
  );
  assert.equal(fadeAlreadyCovered.summary.addedGradualCuts, 0);
  assert.equal(fadeAlreadyCovered.candidates.length, 1);
});
