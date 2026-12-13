import { parseArgs } from 'util';
import type { AiMediaStatus, AiVideoDiscoverySort, AudioQualityPreset, MediaOutputMode, VideoQualityPreset, VideoSearchScope } from '../shared/types.js';
import { VIDEO_SEARCH_PLATFORM_IDS } from '../shared/videoSearchPlatforms.js';
import {
  DEFAULT_FRAMES_PER_SHOT,
  DEFAULT_MAX_API_CALLS,
  DEFAULT_MIN_CUT_GAP_S,
  DEFAULT_SCENE_THRESHOLD,
  type TransitionMode,
} from '../shared/analysisTypes.js';

type OptionValue = string | boolean | string[] | undefined;

const DEFAULT_LABEL_BATCH_SIZE = 10;

export type CliCommand =
  | 'download'
  | 'batch'
  | 'transcript'
  | 'md'
  | 'channel-to-md'
  | 'info'
  | 'search'
  | 'discover'
  | 'formats'
  | 'languages'
  | 'craft'
  | 'analyze'
  | 'doctor'
  | 'skill'
  | 'setup'
  | 'update'
  | 'help'
  | 'version';

export type AnalyzeSubcommand = 'prepare' | 'merge' | 'status';
export type AnalyzeExport = 'action-shots' | 'prompt-blocks' | 'vpr-draft';

export type CliUpdateAction = 'check' | 'download' | 'apply';

export interface CliOptions {
  command: CliCommand;
  positional: string[];
  json: boolean;
  progressJson: boolean;
  format: MediaOutputMode;
  quality: VideoQualityPreset;
  audioQuality: AudioQualityPreset;
  outputDir?: string;
  binDir?: string;
  ytDlpPath?: string;
  ffmpegPath?: string;
  language: string | null;
  timestamps?: boolean;
  metadata?: boolean;
  stdout: boolean;
  concurrency: number;
  limit: number;
  force: boolean;
  checkOnly: boolean;
  ytDlpOnly: boolean;
  updateAction: CliUpdateAction;
  platform?: VideoSearchScope;
  status?: AiMediaStatus;
  sort?: AiVideoDiscoverySort;
  cookies?: string;
  cookiesFromBrowser?: string;
  /** Opt-in X session (Netscape cookies.txt) used for native X keyword search. */
  xCookies?: string;
  /** X only: 1-based video positions inside a multi-video post. */
  xItems?: number[];
  proxy?: string;
  impersonate?: string;
  craftDir?: string;
  skillsRoot?: string;
  bookExtracts?: string;
  allowVisionApi: boolean;
  allowDownload: boolean;
  dryRun: boolean;
  history?: string;
  sceneThreshold: number;
  /** Minimum spacing between accepted cut candidates in seconds. */
  minCutGapS: number;
  maxFramesPerShot: number;
  maxApiCalls: number;
  agent?: string;
  skillName?: string;
  ifMissing: boolean;
  /** True only when -o/--output-dir/--out was passed (not the FLUCTO_OUTPUT_DIR fallback). */
  outputDirExplicit: boolean;
  /** `analyze prepare|merge|status`; undefined for the legacy `analyze <video> --craft` path. */
  analyzeSubcommand?: AnalyzeSubcommand;
  subs?: string;
  subLang?: string;
  transitions: TransitionMode;
  detail?: { startS: number; endS: number };
  batchSize: number;
  keepFrames: boolean;
  exports: AnalyzeExport[];
}

const videoQualities = new Set(['4k', '1440p', '1080p', '720p', '480p', '360p', 'worst']);
const audioQualities = new Set(['320kbps', '256kbps', '192kbps', '128kbps', '64kbps', 'worst']);
const mediaFormats = new Set(['mp4', 'mp3', 'md']);
const commandAliases: Record<string, CliCommand | 'channel'> = {
  download: 'download',
  d: 'download',
  batch: 'batch',
  b: 'batch',
  transcript: 'transcript',
  t: 'transcript',
  md: 'md',
  m: 'md',
  'channel-to-md': 'channel-to-md',
  channel: 'channel',
  info: 'info',
  i: 'info',
  search: 'search',
  discover: 'discover',
  formats: 'formats',
  languages: 'languages',
  l: 'languages',
  craft: 'craft',
  analyze: 'analyze',
  an: 'analyze',
  doctor: 'doctor',
  doc: 'doctor',
  skill: 'skill',
  setup: 'setup',
  s: 'setup',
  update: 'update',
  u: 'update',
  help: 'help',
  h: 'help',
  version: 'version',
  v: 'version',
};
const commands = new Set(Object.keys(commandAliases));

const analyzeSubcommands = new Set<string>(['prepare', 'merge', 'status']);
const analyzeExports = new Set<string>(['action-shots', 'prompt-blocks', 'vpr-draft']);

export const analyzeSubcommandOf = (options: Pick<CliOptions, 'command' | 'positional'>): AnalyzeSubcommand | undefined => {
  if (options.command !== 'analyze') return undefined;
  const first = options.positional[0];
  return first !== undefined && analyzeSubcommands.has(first) ? first as AnalyzeSubcommand : undefined;
};

export class CliUsageError extends Error {
  readonly exitCode = 1;
}

const stringOption = (value: OptionValue): string | undefined => {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

const booleanOption = (value: OptionValue): boolean => {
  return value === true;
};

const parseConcurrency = (
  value: OptionValue,
  fallback = 2,
): number => {
  const raw = stringOption(value);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 16) {
    throw new CliUsageError('--concurrency must be an integer from 1 to 16.');
  }
  return parsed;
};

const parseLimit = (value: OptionValue, fallback: number): number => {
  const raw = stringOption(value);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5000) {
    throw new CliUsageError('--limit must be an integer from 1 to 5000.');
  }
  return parsed;
};

const parseFormat = (value: OptionValue, fallback: MediaOutputMode): MediaOutputMode => {
  const raw = stringOption(value) ?? fallback;
  if (!mediaFormats.has(raw)) {
    throw new CliUsageError('--format must be one of mp4, mp3, md.');
  }
  return raw as MediaOutputMode;
};

const parseVideoQuality = (value: OptionValue): VideoQualityPreset => {
  const raw = stringOption(value) ?? '1080p';
  if (!videoQualities.has(raw)) {
    throw new CliUsageError('--quality must be one of 4k, 1440p, 1080p, 720p, 480p, 360p, worst.');
  }
  return raw as VideoQualityPreset;
};

const parseAudioQuality = (value: OptionValue): AudioQualityPreset => {
  const raw = stringOption(value) ?? '320kbps';
  if (!audioQualities.has(raw)) {
    throw new CliUsageError('--audio-quality must be one of 320kbps, 256kbps, 192kbps, 128kbps, 64kbps, worst.');
  }
  return raw as AudioQualityPreset;
};
const searchScopes = new Set<string>([...VIDEO_SEARCH_PLATFORM_IDS, 'all']);

const parseXItems = (value: OptionValue): number[] | undefined => {
  const raw = stringOption(value);
  if (!raw) return undefined;
  const items = raw.split(',').map((part) => Number.parseInt(part.trim(), 10));
  if (items.length === 0 || items.some((item) => !Number.isInteger(item) || item < 1 || item > 4)) {
    throw new CliUsageError('--x-items takes 1-4 comma-separated video positions (e.g. --x-items 1,2).');
  }
  return [...new Set(items)];
};

const parseSearchScope = (value: OptionValue): VideoSearchScope | undefined => {  const raw = stringOption(value);
  if (!raw) return undefined;
  if (!searchScopes.has(raw)) {
    throw new CliUsageError(`--platform must be one of: all, ${VIDEO_SEARCH_PLATFORM_IDS.join(', ')}.`);
  }
  return raw as VideoSearchScope;
};
const aiMediaStatuses: Record<string, true> = {
  confirmed: true, likely: true, uncertain: true, not_ai: true, unavailable: true,
};

const parseDiscoveryStatus = (value: OptionValue): AiMediaStatus | undefined => {
  const raw = stringOption(value);
  if (!raw) return undefined;
  if (!aiMediaStatuses[raw]) throw new CliUsageError('--status must be one of confirmed, likely, uncertain, not_ai, unavailable.');
  return raw as AiMediaStatus;
};

const parseDiscoverySort = (value: OptionValue): AiVideoDiscoverySort | undefined => {
  const raw = stringOption(value);
  if (!raw) return undefined;
  if (raw !== 'relevance' && raw !== 'popularity') throw new CliUsageError('--sort must be relevance or popularity.');
  return raw;
};

const parseFloatOption = (
  value: OptionValue,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number => {
  const raw = stringOption(value);
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new CliUsageError(`${label} must be a number from ${min} to ${max}.`);
  }
  return parsed;
};

const parseIntOption = (
  value: OptionValue,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number => {
  const raw = stringOption(value);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new CliUsageError(`${label} must be an integer from ${min} to ${max}.`);
  }
  return parsed;
};

const parseTransitions = (value: OptionValue): TransitionMode => {
  const raw = stringOption(value) ?? 'refined';
  if (raw !== 'basic' && raw !== 'refined') {
    throw new CliUsageError('--transitions must be refined or basic.');
  }
  return raw;
};

const parseDetailRange = (value: OptionValue): { startS: number; endS: number } | undefined => {
  const raw = stringOption(value);
  if (!raw) return undefined;
  const match = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(raw);
  const startS = match ? Number.parseFloat(match[1]) : Number.NaN;
  const endS = match ? Number.parseFloat(match[2]) : Number.NaN;
  if (!match || !Number.isFinite(startS) || !Number.isFinite(endS) || startS >= endS) {
    throw new CliUsageError('--detail must be <startSeconds>-<endSeconds> with start < end (e.g. --detail 12.5-20).');
  }
  return { startS, endS };
};

const parseExports = (value: OptionValue): AnalyzeExport[] => {
  if (!Array.isArray(value)) return [];
  const parts = value.flatMap((entry) => entry.split(',')).map((part) => part.trim()).filter(Boolean);
  const invalid = parts.filter((part) => !analyzeExports.has(part));
  if (invalid.length > 0) {
    throw new CliUsageError(`--export must be action-shots, prompt-blocks, and/or vpr-draft (got: ${invalid.join(', ')}).`);
  }
  return [...new Set(parts)] as AnalyzeExport[];
};

export const parseCliArgs = (argv: string[]): CliOptions => {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      json: { type: 'boolean', short: 'j' },
      'progress-json': { type: 'boolean', short: 'p' },
      format: { type: 'string', short: 'f' },
      quality: { type: 'string', short: 'q' },
      'audio-quality': { type: 'string', short: 'a' },
      'output-dir': { type: 'string', short: 'o' },
      out: { type: 'string' },
      'bin-dir': { type: 'string' },
      'yt-dlp': { type: 'string' },
      ffmpeg: { type: 'string' },
      language: { type: 'string', short: 'l' },
      timestamps: { type: 'boolean' },
      'no-timestamps': { type: 'boolean' },
      metadata: { type: 'boolean' },
      'no-metadata': { type: 'boolean' },
      stdout: { type: 'boolean', short: 's' },
      concurrency: { type: 'string', short: 'c' },
      cookies: { type: 'string' },
      'cookies-from-browser': { type: 'string' },
      'x-cookies': { type: 'string' },
      'x-items': { type: 'string' },
      proxy: { type: 'string' },
      impersonate: { type: 'string' },
      limit: { type: 'string' },
      force: { type: 'boolean' },
      'check-only': { type: 'boolean' },
      'yt-dlp-only': { type: 'boolean' },
      platform: { type: 'string' },
      status: { type: 'string' },
      sort: { type: 'string' },
      craft: { type: 'string' },
      skills: { type: 'string' },
      'book-extracts': { type: 'string' },
      'allow-vision-api': { type: 'boolean' },
      'allow-download': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      agent: { type: 'string' },
      skill: { type: 'string' },
      'if-missing': { type: 'boolean' },
      history: { type: 'string' },
      'scene-threshold': { type: 'string' },
      'min-cut-gap': { type: 'string' },
      'max-frames-per-shot': { type: 'string' },
      'max-api-calls': { type: 'string' },
      subs: { type: 'string' },
      'sub-lang': { type: 'string' },
      transitions: { type: 'string' },
      detail: { type: 'string' },
      'batch-size': { type: 'string' },
      'keep-frames': { type: 'boolean' },
      export: { type: 'string', multiple: true },
    },
  });

  if (booleanOption(parsed.values.version)) {
    return baseOptions('version', [], parsed.values);
  }

  if (booleanOption(parsed.values.help) || parsed.positionals.length === 0) {
    return baseOptions('help', parsed.positionals, parsed.values);
  }

  let [rawCommand, ...positional] = parsed.positionals;

  // Nested: flucto channel to-md <url>
  if (rawCommand === 'channel') {
    const sub = positional[0];
    if (sub === 'to-md' || sub === 'tomd' || sub === 'md') {
      rawCommand = 'channel-to-md';
      positional = positional.slice(1);
    } else {
      throw new CliUsageError('channel subcommand must be: to-md');
    }
  }

  if (rawCommand === 'craft' && positional[0] === 'build') {
    positional = positional.slice(1);
  }

  const command = commandAliases[rawCommand];
  if (!command || command === 'channel' || !commands.has(rawCommand)) {
    throw new CliUsageError(`Unknown command: ${rawCommand}`);
  }

  const options = baseOptions(command, positional, parsed.values);
  validateCommand(options);
  return options;
};

const baseOptions = (
  command: CliCommand,
  positional: string[],
  values: Record<string, OptionValue>,
): CliOptions => {
  const format = parseFormat(values.format, command === 'batch' ? 'mp4' : 'mp4');
  const concurrencyFallback = (
    command === 'channel-to-md'
    || (command === 'batch' && format === 'md')
  ) ? 1 : 2;

  return {
    command,
    positional,
    json: booleanOption(values.json),
    progressJson: booleanOption(values['progress-json']),
    format,
    quality: parseVideoQuality(values.quality),
    audioQuality: parseAudioQuality(values['audio-quality']),
    outputDir: stringOption(values['output-dir']) ?? stringOption(values.out) ?? process.env.FLUCTO_OUTPUT_DIR,
    outputDirExplicit: stringOption(values['output-dir']) !== undefined || stringOption(values.out) !== undefined,
    binDir: stringOption(values['bin-dir']),
    ytDlpPath: stringOption(values['yt-dlp']),
    ffmpegPath: stringOption(values.ffmpeg),
    language: stringOption(values.language) ?? 'en',
    timestamps: booleanOption(values.timestamps) ? true : booleanOption(values['no-timestamps']) ? false : undefined,
    metadata: booleanOption(values.metadata) ? true : booleanOption(values['no-metadata']) ? false : undefined,
    stdout: booleanOption(values.stdout),
    concurrency: parseConcurrency(values.concurrency, concurrencyFallback),
    limit: parseLimit(values.limit, command === 'search' || command === 'discover' ? 20 : 100),
    status: parseDiscoveryStatus(values.status),
    sort: parseDiscoverySort(values.sort),
    force: booleanOption(values.force),
    checkOnly: booleanOption(values['check-only']),
    ytDlpOnly: booleanOption(values['yt-dlp-only']),
    updateAction: parseUpdateAction(command, positional),
    platform: parseSearchScope(values.platform),
    cookies: stringOption(values.cookies),
    cookiesFromBrowser: stringOption(values['cookies-from-browser']),
    xCookies: stringOption(values['x-cookies']) ?? (process.env.FLUCTO_X_COOKIES || undefined),
    xItems: parseXItems(values['x-items']),
    proxy: stringOption(values.proxy),
    impersonate: stringOption(values.impersonate),
    craftDir: stringOption(values.craft),
    skillsRoot: stringOption(values.skills),
    bookExtracts: stringOption(values['book-extracts']),
    allowVisionApi: booleanOption(values['allow-vision-api']),
    allowDownload: booleanOption(values['allow-download']),
    dryRun: booleanOption(values['dry-run']),
    agent: stringOption(values.agent),
    skillName: stringOption(values.skill),
    ifMissing: booleanOption(values['if-missing']),
    history: stringOption(values.history),
    sceneThreshold: parseFloatOption(values['scene-threshold'], DEFAULT_SCENE_THRESHOLD, 0, 1, '--scene-threshold'),
    minCutGapS: parseFloatOption(values['min-cut-gap'], DEFAULT_MIN_CUT_GAP_S, 0.05, 2, '--min-cut-gap'),
    maxFramesPerShot: parseIntOption(values['max-frames-per-shot'], DEFAULT_FRAMES_PER_SHOT, 1, 10, '--max-frames-per-shot'),
    maxApiCalls: parseIntOption(values['max-api-calls'], DEFAULT_MAX_API_CALLS, 0, 5000, '--max-api-calls'),
    analyzeSubcommand: analyzeSubcommandOf({ command, positional }),
    subs: stringOption(values.subs),
    subLang: stringOption(values['sub-lang']),
    transitions: parseTransitions(values.transitions),
    detail: parseDetailRange(values.detail),
    batchSize: parseIntOption(values['batch-size'], DEFAULT_LABEL_BATCH_SIZE, 1, 50, '--batch-size'),
    keepFrames: booleanOption(values['keep-frames']),
    exports: parseExports(values.export),
  };
};
const parseUpdateAction = (command: CliCommand, positional: string[]): CliUpdateAction => {
  if (command !== 'update') return 'check';
  const action = positional[0] ?? 'check';
  if (action === 'check' || action === 'download' || action === 'apply') return action;
  throw new CliUsageError('update action must be one of check, download, apply.');
};

const validateCommand = (options: CliOptions): void => {
  if (options.command === 'search') {
    if (options.positional.length !== 1 || !options.positional[0].trim()) {
      throw new CliUsageError('search requires exactly one quoted keyword.');
    }
    if (options.limit > 50) throw new CliUsageError('Search --limit must be from 1 to 50.');
  }
  if (options.command === 'discover') {
    if (options.positional.length > 1) {
      throw new CliUsageError('discover accepts at most one quoted search query.');
    }
    if (options.limit > 50) throw new CliUsageError('Discover --limit must be from 1 to 50.');
  }
  if (['download', 'transcript', 'md', 'info', 'formats', 'languages'].includes(options.command) && options.positional.length !== 1) {
    throw new CliUsageError(`${options.command} requires exactly one URL.`);
  }

  if (options.command === 'channel-to-md' && options.positional.length !== 1) {
    throw new CliUsageError('channel to-md requires exactly one channel URL or @handle.');
  }

  if (options.command === 'batch' && options.positional.length !== 1) {
    throw new CliUsageError('batch requires exactly one file path.');
  }

  if (options.command === 'craft') {
    if (options.positional.length > 0) {
      throw new CliUsageError('craft accepts only the build subcommand; extra arguments are not allowed.');
    }
    if (!options.skillsRoot && !options.bookExtracts) {
      throw new CliUsageError('craft build requires --skills <references-root> and/or --book-extracts <json>.');
    }
  }

  if (options.command === 'analyze' && options.analyzeSubcommand) {
    validateAnalyzeSubcommand(options);
  } else if (options.command === 'analyze') {
    const video = options.positional.length === 1 ? options.positional[0].trim() : '';
    if (options.positional.length > 1 || (!video && !options.history)) {
      throw new CliUsageError('analyze requires exactly one <videoPath> or --history <n>.');
    }
    if (!options.craftDir) {
      throw new CliUsageError('analyze requires --craft <dir> pointing at a built craft taxonomy.');
    }
    const analyzeTarget = options.positional[0]?.trim() ?? '';
    const isUrl = /^https:\/\//i.test(analyzeTarget);
    if (isUrl && !options.allowDownload) throw new CliUsageError('analyze URL input downloads media; pass --allow-download after confirming you have permission.');
    if (options.allowVisionApi) {
      const provider = process.env.FLUCTO_VISION_PROVIDER?.trim().toLowerCase() ?? 'openai';
      if (provider !== 'openai' && provider !== 'codex-cli') {
        throw new CliUsageError('FLUCTO_VISION_PROVIDER must be openai or codex-cli.');
      }
      const codexCli = provider === 'codex-cli';
      const missingConfiguration = codexCli
        ? !process.env.FLUCTO_VISION_MODEL
        : (!process.env.FLUCTO_VISION_BASE_URL || !process.env.FLUCTO_VISION_API_KEY || !process.env.FLUCTO_VISION_MODEL);
      if (missingConfiguration) {
        throw new CliUsageError(codexCli
          ? '--allow-vision-api with codex-cli needs FLUCTO_VISION_MODEL and an authenticated Codex CLI installation (or FLUCTO_CODEX_PATH).'
          : '--allow-vision-api needs FLUCTO_VISION_BASE_URL, FLUCTO_VISION_API_KEY and FLUCTO_VISION_MODEL.');
      }
    }
  }

  if (options.command === 'skill') {
    if (options.positional.length !== 1 || options.positional[0] !== 'install') {
      throw new CliUsageError('skill supports: skill install --agent pi|codex|claude|all [--skill searching-social-media|flucto-media-research] [--dry-run] [--if-missing|--force] [--json].');
    }
    const agent = options.agent;
    if (!agent || !['pi', 'codex', 'claude', 'all'].includes(agent)) {
      throw new CliUsageError('skill install requires --agent pi, codex, claude, or all.');
    }
    if (options.skillName !== undefined && !['searching-social-media', 'flucto-media-research'].includes(options.skillName)) {
      throw new CliUsageError('--skill must be searching-social-media or flucto-media-research.');
    }
    if (options.ifMissing && options.force) {
      throw new CliUsageError('--if-missing preserves existing skills; do not combine it with --force.');
    }
  }

  if (options.command === 'update') {
    const expected = options.updateAction === 'check' ? [0, 1] : [1];
    if (!expected.includes(options.positional.length)) {
      throw new CliUsageError(`update ${options.updateAction} received unexpected arguments.`);
    }
  }

  if (options.command === 'download' && options.format === 'md') {
    throw new CliUsageError('download supports only mp4 or mp3. Use transcript, channel to-md, or batch --format md for Markdown.');
  }

  if (options.command === 'transcript' && options.format !== 'mp4') {
    throw new CliUsageError('transcript does not accept --format.');
  }
};

const validateAnalyzeSubcommand = (options: CliOptions): void => {
  const subcommand = options.analyzeSubcommand;
  const target = options.positional[1]?.trim() ?? '';
  if (options.positional.length !== 2 || !target) {
    throw new CliUsageError(subcommand === 'prepare'
      ? 'analyze prepare requires exactly one <videoPath|supported-HTTPS-URL>.'
      : `analyze ${subcommand} requires exactly one <dir> (the prepared job directory).`);
  }
  if (options.dryRun) {
    throw new CliUsageError(`analyze ${subcommand} does not support --dry-run; only the legacy \`analyze <video> --craft <dir>\` cost estimate does.`);
  }
  if (subcommand === 'prepare' && /^https:\/\//i.test(target) && !options.allowDownload) {
    throw new CliUsageError('analyze prepare URL input downloads media; pass --allow-download after confirming you have permission.');
  }
};
