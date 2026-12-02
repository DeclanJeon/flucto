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

const TILE_LONG_EDGE = 384;
const DEFAULT_TILE_SIZE: TileSize = { width: 384, height: 216 };
const MAX_COLUMNS = 4;
const HEADER_HEIGHT = 36;
/** Keeps a single portrait tile's header text from being clipped. */
const MIN_SHEET_WIDTH = 440;
const HEADER_FONT_SIZE = 20;
const TILE_FONT_SIZE = 16;

export interface TileSize {
  width: number;
  height: number;
}

const evenFloor = (value: number): number => Math.max(2, Math.floor(value / 2) * 2);

/** Tile size keeping the source aspect ratio with a 384 px long edge. */
export const tileSizeFor = (sourceWidth: number, sourceHeight: number): TileSize => {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    return { ...DEFAULT_TILE_SIZE };
  }
  if (sourceWidth >= sourceHeight) {
    return { width: TILE_LONG_EDGE, height: evenFloor(Math.round((TILE_LONG_EDGE * sourceHeight) / sourceWidth)) };
  }
  return { width: evenFloor(Math.round((TILE_LONG_EDGE * sourceWidth) / sourceHeight)), height: TILE_LONG_EDGE };
};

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
  /** Per-tile pixel size; defaults to 384x216. */
  tileSize?: TileSize;
}

export const buildContactSheetArgs = (input: ContactSheetArgsInput): string[] => {
  const { videoPath, shotId, startS, endS, times, outPath, fontPath } = input;
  const { width: tileWidth, height: tileHeight } = input.tileSize ?? DEFAULT_TILE_SIZE;
  const count = times.length;
  if (count < 1) throw new Error('Contact sheet requires at least one frame time.');
  const columns = Math.min(MAX_COLUMNS, count);

  const args = ['-hide_banner', '-loglevel', 'error'];
  for (const t of times) args.push('-ss', t.toFixed(3), '-i', videoPath);

  const steps: string[] = [];
  const tileLabels: string[] = [];
  times.forEach((t, i) => {
    const filters = [
      `scale=${tileWidth}:${tileHeight}:force_original_aspect_ratio=decrease`,
      `pad=${tileWidth}:${tileHeight}:(ow-iw)/2:(oh-ih)/2`,
      'setsar=1',
    ];
    if (fontPath) {
      const label = `${formatTimecode(t)} (+${Math.max(0, t - startS).toFixed(2)}s)`;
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
      .map((_, i) => `${(i % columns) * tileWidth}_${Math.floor(i / columns) * tileHeight}`)
      .join('|');
    steps.push(`${tileLabels.join('')}xstack=inputs=${count}:layout=${layout}:fill=black[grid]`);
    current = '[grid]';
  }

  if (fontPath) {
    const header = `${shotId} · ${formatTimecode(startS)}–${formatTimecode(endS)}`;
    steps.push(
      `${current}pad=max(iw\\,${MIN_SHEET_WIDTH}):ih+${HEADER_HEIGHT}:0:${HEADER_HEIGHT}:black,${drawtext(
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
