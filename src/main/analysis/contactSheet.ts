/**
 * Timecoded contact sheet rendering for agent vision labeling.
 *
 * This is the ONLY analysis module allowed to write image files to disk. The
 * no-disk-frames invariant in avCommands.ts (containsDiskFrameOutput) does not
 * apply here and these args must never be routed through it.
 */
import fs from 'fs';
import path from 'path';
import type { SheetRef } from '../../shared/agentLabelTypes.js';
import { formatTimecode } from '../../shared/analysisTypes.js';
import { ensureBinaryOk, runBuffered } from './ffmpegSignals.js';

const TILE_WIDTH = 384;
const TILE_HEIGHT = 216;
const MAX_COLUMNS = 4;
const HEADER_HEIGHT = 36;
const HEADER_FONT_SIZE = 20;
const TILE_FONT_SIZE = 16;

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
  'C:\\Windows\\Fonts\\arial.ttf',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/Library/Fonts/Arial.ttf',
];

export const resolveSheetFont = (): string | null => {
  const override = process.env.FLUCTO_SHEET_FONT?.trim();
  if (override && fs.existsSync(override)) return override;
  return FONT_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? null;
};

/** Escape text for drawtext's own expansion layer (`\`, `:`, `'`, `%`). */
export const escapeDrawtext = (text: string): string =>
  text.replace(/[\\:'%]/g, (char) => `\\${char}`);

/** Wrap a value in single quotes for the filtergraph option layer. */
const quoteFilterValue = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

const drawtext = (fontPath: string, text: string, style: string): string =>
  `drawtext=fontfile=${quoteFilterValue(escapeDrawtext(fontPath))}:text=${quoteFilterValue(escapeDrawtext(text))}:${style}`;

export interface ContactSheetArgsInput {
  ffmpegPath: string;
  videoPath: string;
  shotId: string;
  startS: number;
  endS: number;
  times: number[];
  outPath: string;
  fontPath: string | null;
}

export const buildContactSheetArgs = (input: ContactSheetArgsInput): string[] => {
  const { videoPath, shotId, startS, endS, times, outPath, fontPath } = input;
  const count = times.length;
  if (count < 1) throw new Error('Contact sheet requires at least one frame time.');
  const columns = Math.min(MAX_COLUMNS, count);

  const args = ['-hide_banner', '-loglevel', 'error'];
  for (const t of times) args.push('-ss', t.toFixed(3), '-i', videoPath);

  const steps: string[] = [];
  const tileLabels: string[] = [];
  times.forEach((t, i) => {
    const filters = [
      `scale=${TILE_WIDTH}:${TILE_HEIGHT}:force_original_aspect_ratio=decrease`,
      `pad=${TILE_WIDTH}:${TILE_HEIGHT}:(ow-iw)/2:(oh-ih)/2`,
      'setsar=1',
    ];
    if (fontPath) {
      const label = `${formatTimecode(t)} (+${(t - startS).toFixed(2)}s)`;
      filters.push(drawtext(
        fontPath, label,
        `fontsize=${TILE_FONT_SIZE}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=3:x=4:y=h-th-4`,
      ));
    }
    steps.push(`[${i}:v]${filters.join(',')}[t${i}]`);
    tileLabels.push(`[t${i}]`);
  });

  let current = '[t0]';
  if (count > 1) {
    const layout = times
      .map((_, i) => `${(i % columns) * TILE_WIDTH}_${Math.floor(i / columns) * TILE_HEIGHT}`)
      .join('|');
    steps.push(`${tileLabels.join('')}xstack=inputs=${count}:layout=${layout}:fill=black[grid]`);
    current = '[grid]';
  }

  if (fontPath) {
    const header = `${shotId} · ${formatTimecode(startS)}–${formatTimecode(endS)}`;
    steps.push(
      `${current}pad=iw:ih+${HEADER_HEIGHT}:0:${HEADER_HEIGHT}:black,${drawtext(
        fontPath, header,
        `fontsize=${HEADER_FONT_SIZE}:fontcolor=white:x=8:y=(${HEADER_HEIGHT}-th)/2`,
      )}[out]`,
    );
    current = '[out]';
  }

  args.push('-filter_complex', steps.join(';'), '-map', current);
  args.push('-frames:v', '1', '-q:v', '3', '-y', outPath);
  return args;
};

export interface RenderContactSheetInput extends Omit<ContactSheetArgsInput, 'fontPath'> {
  fontPath?: string | null;
}

export const renderContactSheet = async (input: RenderContactSheetInput): Promise<SheetRef> => {
  const fontPath = input.fontPath === undefined ? resolveSheetFont() : input.fontPath;
  fs.mkdirSync(path.dirname(input.outPath), { recursive: true });
  const args = buildContactSheetArgs({ ...input, fontPath });
  const result = await runBuffered(input.ffmpegPath, args);
  ensureBinaryOk({ ...result, command: 'ffmpeg contact sheet' });
  return {
    path: input.outPath,
    tiles: input.times.map((t, index) => ({ index, t })),
    hasTimecodes: fontPath !== null,
  };
};
