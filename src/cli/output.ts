import type { DownloadProgress, TranscriptProgress } from '../shared/types.js';
import { c, colorEnabled, symbols } from './theme.js';

export const helpText = `${c.bold(c.cyan(`${symbols.brand} Flucto CLI`))}

${c.dim('Capture media · convert captions to Markdown · agent-friendly automation')}

${c.bold('Usage')}
  flucto download <url> [--format mp4|mp3] [--output-dir DIR] [--json]
  flucto batch <file|threads-profile-url> [--format mp4|mp3|md] [--concurrency N] [--cookies PATH] [--proxy URL] [--output-dir DIR] [--json]
  flucto transcript <url> [--language en|ko|ja|zh|auto] [--cookies PATH] [--cookies-from-browser BROWSER] [--proxy URL] [--stdout] [--json]
  flucto md <url> [--language en|ko|ja|zh|auto] [--cookies PATH] [--cookies-from-browser BROWSER] [--proxy URL] [--stdout] [--json]
  flucto channel to-md <channel-url|@handle> [--limit N] [--concurrency N] [--cookies PATH] [--proxy URL] [--out DIR] [--language en|ko|auto] [--json]
  flucto channel-to-md <channel-url|@handle> [--limit N] [--out DIR] [--json]
      ${c.dim('(multi-file jobs create a dedicated subfolder under --out / cwd)')}
  flucto info <url> [--json]
  flucto search "<keyword>" [--platform SITE|all] [--limit 20] [--x-cookies PATH] [--json]
      ${c.dim('(default --platform all searches every supported site; --limit is the total result cap)')}
      ${c.dim('(--x-cookies opts one search into a logged-in X session; without it X search stays anonymous)')}
      ${c.dim('(an @handle query such as "@NFL" reads the public X timeline, so it works without a login)')}
  flucto discover ["query"] [--platform SITE|all] [--limit 20] [--status STATUS] [--sort relevance|popularity] [--json]
      ${c.dim('(optional query scopes general AI-video discovery; public-metadata only; never downloads candidates)')}
  flucto craft build [--skills DIR] [--book-extracts FILE] [-o DIR] [--json]
      ${c.dim('(builds the filmmaking craft taxonomy: taxonomy.csv + build-manifest.json only)')}
  flucto analyze [<videoPath|supported-HTTPS-URL>|--history N] --craft DIR [-o DIR] [--dry-run] [--allow-download] [--allow-vision-api] [--json]
      ${c.dim('(shot/craft analysis; writes CSV set + evidence-linked analysis.json and manifest.json)')}
      ${c.dim('(URL downloads require --allow-download; --history indexes recent successful mp4s; --dry-run estimates cost)')}
  flucto analyze prepare <videoPath|supported-HTTPS-URL> [-o DIR] [--allow-download] [--subs FILE|--sub-lang LANG] [--transitions refined|basic] [--detail A-B] [--batch-size N] [--force] [--json]
      ${c.dim('(measures shots/timecodes/motion and renders timecoded contact sheets for the calling agent to label; -o is the job dir itself, re-run to resume)')}
  flucto analyze merge <dir> [--craft DIR] [--keep-frames] [--export action-shots,prompt-blocks,vpr-draft] [--json]
      ${c.dim('(merges labels/<batchId>.json into analysis.json + timeline.md; frames/ is deleted unless --keep-frames)')}
  flucto analyze status <dir> [--json]
      ${c.dim('(labeled X/Y shots, pending batches, invalid batches)')}
  flucto formats <url> [--json]
  flucto languages <url> [--json]
  flucto doctor [--x-cookies PATH] [--json]
  flucto skill install --agent pi|codex|claude|all [--skill searching-social-media|flucto-media-research] [--dry-run] [--if-missing|--force] [--json]
      ${c.dim('(research skill: natural-language search/download/caption Markdown; --if-missing preserves existing targets)')}
  flucto setup [--force] [--check-only] [--yt-dlp-only] [--bin-dir DIR] [--json]
  flucto update check [--json]
  flucto update download [--output-dir DIR] [--json]
  flucto update apply [--json]
  flucto --version

${c.bold('Short form')}
  fl t <url> [-l en|ko|ja|zh|auto] [-s] [-j]
  fl m <url> [-l en|ko|ja|zh|auto] [-s] [-j]
  fl channel to-md <@handle|url> [--limit N] [-o DIR] [-j]
  fl i <url> [-j]
  fl f <url> [-j]
  fl l <url> [-j]
  fl b <file> [-f mp4|mp3|md] [-c N] [-o DIR] [-j]
  fl doc [-j]
  fl s [-j]
  fl u check|download|apply [-j]

  d=download, b=batch, t=transcript, m=md, i=info, f=formats, l=languages
  doc=doctor, s=setup, u=update, h=help, v=version

${c.bold('Examples')}
  ${c.cyan('flucto channel to-md "@LIFECODEofficial" --limit 100 --out ./notes')}
  ${c.cyan('flucto channel to-md "https://youtube.com/@learn-ai-lab" --limit 20 -o ./notes -l ko')}
  ${c.cyan('flucto discover workout --platform youtube --limit 10 --sort popularity --json')}

${c.bold('Global options')}
  --json, -j             Emit final result as JSON to stdout
  --progress-json, -p    Emit progress events as NDJSON to stderr
  --format, -f VALUE     Output format: mp4, mp3, or md where supported
  --quality, -q VALUE    Video quality preset
  --audio-quality, -a VALUE
  --language, -l VALUE   Transcript language code or auto
  --stdout, -s           Write transcript Markdown to stdout
  --output-dir, -o, --out DIR   Base output directory (default: FLUCTO_OUTPUT_DIR or cwd).
                         batch / channel to-md always write into a new subfolder under this base.
  --platform NAME        Video search site: youtube, twitter, instagram, reddit, threads, tiktok,
                         vimeo, bilibili, dailymotion, nicovideo, ok, vkvideo, or all (default: all)
  --limit N              Max total search results across all sources (default: 20, max: 50);
                         channel videos (default: 100, max: 5000)
                         Results tagged "index" come from public web indexes and may need a
                         site session or be unavailable for download.
  --status STATUS       Discovery AI-media filter: confirmed, likely, uncertain, not_ai, unavailable
  --sort ORDER          Discovery order: relevance or platform-relative popularity
  --bin-dir DIR          Directory containing yt-dlp and ffmpeg
  --yt-dlp PATH          Explicit yt-dlp binary path
  --ffmpeg PATH          Explicit ffmpeg binary path
  --force                Re-download managed setup binaries
  --check-only           Check setup state without downloading
  --yt-dlp-only          Setup yt-dlp only (skip ffmpeg; enough for transcripts)
  --cookies PATH         Netscape cookies file for yt-dlp (or FLUCTO_COOKIES / YOUTUBE_COOKIES_PATH)
  --cookies-from-browser BROWSER[:PROFILE]
                         Extract cookies from a local browser via yt-dlp
  --x-cookies PATH       Opt-in X (Twitter) session cookies.txt for native X search
  --x-items LIST         X only: 1-based video positions in a multi-video post (e.g. 1,2)
  --proxy URL            Proxy for caption/media requests (or FLUCTO_PROXY / HTTPS_PROXY)
  --impersonate TARGET   Optional yt-dlp impersonation target (e.g. chrome)
  --skills DIR          Directory containing the contents-production-skills repo (references parsed)
  --book-extracts FILE   Pre-extracted book technique JSON from an offline agent pass
  --craft DIR           Directory holding a built craft taxonomy (taxonomy.csv + build-manifest.json)
  --history N           Zero-based index into recent successful mp4 downloads (0 = most recent)
  --allow-download      Confirm permission to download an HTTPS video URL for analysis
  --allow-vision-api    Enable optional vision-LLM labeling (provider credentials required)
  --dry-run             Probe + segment only; estimate shots/frames/API calls without labeling
                         For skill install, show destinations without writing.
  --scene-threshold N   ffmpeg scene-detect threshold 0..1 (default 0.3)
  --min-cut-gap N       minimum spacing between detected cuts in seconds (0.05-2, default 0.3)
  --max-frames-per-shot N  Frames sampled per shot for vision labeling (default 3, max 10)
  --max-api-calls N     Vision API call budget for the run (default 400)
  --subs FILE           analyze prepare: caption file (VTT/SRT) supplying dialogue cues
  --sub-lang LANG       analyze prepare: caption language to fetch for URL input
  --transitions MODE    analyze prepare: refined (default, flash filter + fade/dissolve) or basic
  --detail A-B          analyze prepare: uniform 4 fps detail sheets for seconds A to B
  --batch-size N        analyze prepare: shots per label batch (1-50, default 10)
  --keep-frames         analyze merge: keep frames/ after a successful merge
  --export LIST         analyze merge: action-shots, prompt-blocks, and/or vpr-draft (repeatable or comma list)

${c.dim('Tip: set NO_COLOR=1 to disable ANSI colors.')}
`;

const rule = (width = 52): string => c.dim('─'.repeat(width));

export const progressBar = (done: number, total: number, width = 24): string => {
  if (total <= 0) return c.dim('░'.repeat(width));
  const filled = Math.min(width, Math.max(0, Math.round((width * done) / total)));
  const empty = width - filled;
  const bar = `${c.green('█'.repeat(filled))}${c.dim('░'.repeat(empty))}`;
  return bar;
};

export const writeJson = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};

export const writeHuman = (message: string): void => {
  process.stdout.write(`${message}\n`);
};

export const writeStatus = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

export const writeError = (message: string): void => {
  process.stderr.write(`${c.red(`${symbolsSafe('✗')} ${message}`)}\n`);
};

const symbolsSafe = (fallback: string): string => fallback;

export const banner = (title: string, version?: string): void => {
  const ver = version ? c.dim(` v${version}`) : '';
  writeStatus('');
  writeStatus(`${c.bold(c.cyan(`  ${symbolsSafe('🌊')}  Flucto`))}${ver}`);
  writeStatus(`${c.dim('  ' + rule(40))}`);
  writeStatus(`${c.violet('  ' + title)}`);
  writeStatus(`${c.dim('  ' + rule(40))}`);
};

export const step = (message: string): void => {
  writeStatus(`${c.cyan('  →')}  ${message}`);
};

export const ok = (message: string): void => {
  writeStatus(`${c.green('  ✓')}  ${message}`);
};

export const failLine = (message: string): void => {
  writeStatus(`${c.red('  ✗')}  ${message}`);
};

export const info = (message: string): void => {
  writeStatus(`${c.dim('  •')}  ${message}`);
};

export const kv = (key: string, value: string): void => {
  writeStatus(`     ${c.dim(key.padEnd(10))} ${c.white(value)}`);
};

export const renderJobProgress = (opts: {
  done: number;
  total: number;
  title: string;
  filePath?: string;
  error?: string;
}): void => {
  const { done, total, title, filePath, error } = opts;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const bar = progressBar(done, total);
  const count = `${String(done).padStart(String(total).length, ' ')}/${total}`;
  const short = title.length > 40 ? `${title.slice(0, 39)}…` : title;
  writeStatus(`  ${bar}  ${c.bold(count)}  ${c.dim(`${pct}%`)}  ${short}`);
  if (filePath) {
    writeStatus(`     ${c.dim('↳')} ${c.cyan(filePath)}`);
  }
  if (error) {
    writeStatus(`     ${c.red('↳ ' + error)}`);
  }
};

export const renderSummaryBox = (lines: string[]): void => {
  writeStatus('');
  writeStatus(`${c.dim('  ┌' + '─'.repeat(48) + '┐')}`);
  for (const line of lines) {
    // eslint-disable-next-line no-control-regex -- strips ANSI color escape codes by design
    const plain = line.replace(/\x1b\[[0-9;]*m/g, '');
    const pad = Math.max(0, 46 - plain.length);
    writeStatus(`${c.dim('  │')} ${line}${' '.repeat(pad)} ${c.dim('│')}`);
  }
  writeStatus(`${c.dim('  └' + '─'.repeat(48) + '┘')}`);
  writeStatus('');
};

export const renderDownloadProgress = (progress: DownloadProgress, progressJson: boolean): void => {
  if (progressJson) {
    process.stderr.write(`${JSON.stringify(progress)}\n`);
    return;
  }
  if (progress.status === 'downloading') {
    const suffix = progress.speed && progress.eta ? ` ${c.dim(progress.speed)} ${c.dim('ETA ' + progress.eta)}` : '';
    const bar = progressBar(Math.round(progress.progress), 100, 20);
    writeStatus(`  ${bar}  ${c.bold(progress.progress.toFixed(1) + '%')}${suffix}`);
  } else if (progress.status === 'completed') {
    ok(`download complete${progress.filePath ? `: ${progress.filePath}` : ''}`);
  } else if (progress.status === 'error') {
    failLine(progress.error ?? 'unknown error');
  }
};

export const renderTranscriptProgress = (progress: TranscriptProgress, progressJson: boolean): void => {
  if (progressJson) {
    process.stderr.write(`${JSON.stringify(progress)}\n`);
    return;
  }
  // Quiet per-item noise for multi jobs — channel/batch use renderJobProgress instead.
  // Keep single-transcript feedback concise.
  if (progress.status === 'completed') {
    ok(`${progress.title ?? 'transcript'} ${c.dim(progress.filePath ?? '')}`.trim());
  } else if (progress.status === 'error') {
    failLine(progress.error ?? 'transcript failed');
  } else if (progress.status === 'analyzing' || progress.status === 'extracting') {
    step(`${progress.status} ${c.dim(progress.title ?? progress.url)}`);
  }
};

// re-export color flag for tests/docs
export { colorEnabled };
