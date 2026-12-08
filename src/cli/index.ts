#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { parseCliArgs, CliUsageError, type CliOptions } from './args.js';
import {
  banner,
  helpText,
  info,
  kv,
  ok,
  renderDownloadProgress,
  renderJobProgress,
  renderSummaryBox,
  renderTranscriptProgress,
  step,
  writeError,
  writeHuman,
  writeJson,
  writeStatus,
} from './output.js';
import { c } from './theme.js';
import { createMultiJobOutputDir, slugifyJobLabel } from './jobOutput.js';
import { checkBinaryHealth, hasUsableFfprobe, resolveCliBinaries } from '../main/services/binaryResolver.js';
import { parseBatchFileContent, runWithConcurrency } from '../main/services/batch.js';
import { runMediaDownload } from '../main/services/mediaDownload.js';
import { getAvailableFormats, getMediaInfo, listChannelVideos, normalizeChannelTarget } from '../main/services/mediaInfo.js';
import { convertTranscriptToMarkdown, listTranscriptLanguages } from '../main/services/transcriptMarkdown.js';
import { MarkdownPipeline } from '../main/services/markdownPipeline.js';
import { MediaOrchestrator } from '../main/services/orchestrator.js';
import { createPlatformRegistry } from '../main/platforms/createRegistry.js';
import { sanitizeMarkdownFilename } from '../main/transcript/markdownFormatter.js';
import { getManagedBinDir, setupUtilities } from '../main/services/binaryInstaller.js';
import { checkAndRefreshBinaries } from '../main/services/binaryRefresh.js';
import { applyCliUpdate, checkForCliUpdate, downloadCliUpdate, findPrivateInstallRoot } from '../main/services/cliUpdater.js';
import { detectInstallMode } from '../main/services/platformAssets.js';
import { execa } from '../main/spawn.js';
import { resolveCaptionNetworkOptions } from '../main/net/captionNetwork.js';
import { searchVideos } from '../main/services/videoSearch.js';
import { readXSessionCookies, summarizeXSession, type XSessionSummary } from '../main/search/xSession.js';
import { searchJson } from './searchJson.js';
import { discoverAiVideos } from '../main/services/aiVideoDiscovery.js';
import { buildCraftTaxonomy } from '../main/services/craftTaxonomy.js';
import { resolveFfprobePath } from '../main/analysis/avCommands.js';
import { resolveVidstabFfmpeg } from '../main/analysis/cameraMotion.js';
import {
  estimateAnalysisCost,
  runCraftAnalysis,
} from '../main/services/cinematicAnalysis.js';
import {
  PREPARE_STATE_FILE,
  ensureDirReadyForPrepare,
  labelingStatus,
  mergeAgentLabels,
  prepareAgentLabeling,
  reusablePreparedDownload,
} from '../main/services/agentLabeling.js';
import { resolveVisionProviderConfig } from '../main/services/visionProvider.js';
import type { AnalysisProgress, AnalysisRequest } from '../shared/analysisTypes.js';
import type { TranscriptMarkdownResponse, TranscriptRequest } from '../shared/types.js';
import { VIDEO_SEARCH_SITES } from '../shared/videoSearchPlatforms.js';
import { defaultAnalysisOutputDirectory } from '../shared/analysisOutputPath.js';

const moduleFile = fileURLToPath(import.meta.url);
const moduleDir = path.dirname(moduleFile);
const privateInstallRoot = findPrivateInstallRoot(moduleFile);

/** Base output directory (parent). Multi-file jobs create a dedicated subfolder under this. */
const outputBaseDir = (options: CliOptions): string => path.resolve(options.outputDir ?? process.cwd());
const analysisOutputBaseDir = (options: CliOptions): string => path.resolve(options.outputDir ?? defaultAnalysisOutputDirectory());
const ffprobeSetupGuidance = 'Run `flucto setup --force` to provision ffmpeg/ffprobe, or pass matching --ffmpeg/--bin-dir paths.';

/** @deprecated single-file jobs still write directly into base */
const outputDir = (options: CliOptions): string => outputBaseDir(options);

const readPackageVersion = (): string => {
  const candidates = [
    path.resolve(moduleDir, '../../package.json'),
    path.resolve(moduleDir, '../../../package.json'),
    path.resolve(process.cwd(), 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown;
      if (raw && typeof raw === 'object' && 'version' in raw && typeof raw.version === 'string') {
        return raw.version;
      }
    } catch {
      // Continue checking candidates.
    }
  }
  return '0.0.0';
};

const setupBinDir = (options: CliOptions): string => path.resolve(
  options.binDir ?? process.env.FLUCTO_BIN_DIR ?? (privateInstallRoot ? path.join(privateInstallRoot, 'bin') : getManagedBinDir()),
);

const resolveBinaries = (options: CliOptions) => resolveCliBinaries({
  binDir: setupBinDir(options),
  ytDlpPath: options.ytDlpPath,
  ffmpegPath: options.ffmpegPath,
});

const resolveNetwork = (options: CliOptions) => resolveCaptionNetworkOptions({
  cookiesPath: options.cookies,
  cookiesFromBrowser: options.cookiesFromBrowser,
  proxy: options.proxy,
  impersonate: options.impersonate,
});

/**
 * Self-healing for rate-limited caption runs: force-download the latest yt-dlp into
 * the managed bin dir and return its path so the conversion can retry once.
 */
const refreshYtDlp = (options: CliOptions) => async (): Promise<string | null> => {
  const binDir = setupBinDir(options);
  const result = await checkAndRefreshBinaries({
    binDir,
    force: true,
    onStatus: options.json ? undefined : writeStatus,
  });
  if (!result.refreshed) return null;
  return path.join(binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
};

const binaryVersion = async (file: string, args: string[]): Promise<string | null> => {
  const result = await execa(file, args, { reject: false });
  if (result.failed) return null;
  return (result.stdout || result.stderr).split(/\r?\n/).find((line) => line.trim())?.trim() ?? null;
};

/**
 * First-run provisioning: npm installs ship without yt-dlp/ffmpeg, so binary-dependent
 * commands provision on demand instead of failing with an opaque ENOENT.
 */
const ensureBinaries = async (options: CliOptions): Promise<void> => {
  if (options.checkOnly) return;
  const health = checkBinaryHealth(resolveBinaries(options));
  if (health.valid) return;
  if (!options.json) {
    writeStatus(`Missing binaries: ${health.missing.join(', ')} — provisioning...`);
  }
  const result = await setupUtilities({
    binDir: setupBinDir(options),
    ytDlpPath: options.ytDlpPath,
    ffmpegPath: options.ffmpegPath,
    onStatus: options.json ? undefined : writeStatus,
  });
  if (!result.valid) {
    throw new Error(
      `Required binaries could not be provisioned (${result.missing.join(', ') || 'unknown'}). Run \`flucto setup\` and check the error output above.`,
    );
  }
};

type XSessionInspection = ({ path: string; readable: true } & XSessionSummary) | { path: string; readable: false; error: string };

/** Validates an X cookies.txt for diagnostics without printing any cookie value. */
const inspectXSession = (cookiesPath: string): XSessionInspection => {
  try {
    const cookies = readXSessionCookies(cookiesPath);
    return { path: cookiesPath, readable: true, ...summarizeXSession(cookies) };
  } catch (error: unknown) {
    return { path: cookiesPath, readable: false, error: error instanceof Error ? error.message : String(error) };
  }
};

const renderXSessionStatus = (session: XSessionInspection): void => {
  if (!session.readable) {
    writeError(`X session  unreadable (${session.error})`);
    return;
  }
  if (session.authCookie) {
    ok(`X session  ${session.cookieCount} cookies · auth_token present · ${session.expired} expired`);
  } else {
    writeError(`X session  ${session.cookieCount} cookies but no valid auth_token; export cookies.txt again while logged in`);
  }
};

const runDoctor = async (options: CliOptions): Promise<number> => {
  const binaries = resolveBinaries(options);
  const health = checkBinaryHealth(binaries);
  const ffprobePath = resolveFfprobePath(binaries.ffmpegPath);
  const missing = [...health.missing, ...(!hasUsableFfprobe(binaries.ffmpegPath) ? ['ffprobe'] : [])];
  const valid = missing.length === 0;
  const vidstabFfmpeg = health.missing.includes('ffmpeg') ? null : await resolveVidstabFfmpeg(binaries.ffmpegPath);
  const xSession = options.xCookies ? inspectXSession(options.xCookies) : null;
  const result = {
    valid,
    missing,
    paths: { ...health.paths, ffprobePath },
    cameraMotion: {
      method: vidstabFfmpeg ? 'vidstabdetect' : 'frame-estimate',
      vidstabFfmpeg,
    },
    fix: valid ? undefined : ffprobeSetupGuidance,
    ...(xSession ? { xSession } : {}),
    versions: {
      ytDlp: health.missing.includes('yt-dlp') ? null : await binaryVersion(binaries.ytDlpPath, ['--version']),
      ffmpeg: health.missing.includes('ffmpeg') ? null : await binaryVersion(binaries.ffmpegPath, ['-version']),
      ffprobe: missing.includes('ffprobe') ? null : await binaryVersion(ffprobePath, ['-version']),
    },
  };

  if (options.json) {
    writeJson(result);
  } else if (result.valid) {
    banner('doctor  ·  binary health', readPackageVersion());
    ok(`yt-dlp   ${c.white(result.versions.ytDlp ?? binaries.ytDlpPath)}`);
    ok(`ffmpeg   ${c.white((result.versions.ffmpeg ?? binaries.ffmpegPath).split(' ')[0] ?? '')}`);
    ok(`ffprobe  ${c.white((result.versions.ffprobe ?? ffprobePath).split(' ')[0] ?? '')}`);
    ok(`camera   ${c.white(vidstabFfmpeg ? `vidstabdetect (${vidstabFfmpeg})` : 'frame-estimate (no libvidstab)')}`);
    if (xSession) renderXSessionStatus(xSession);
    writeStatus('');
  } else {
    banner('doctor  ·  binary health', readPackageVersion());
    writeError(`Missing binaries: ${result.missing.join(', ')}. ${result.fix}`);
    if (xSession) renderXSessionStatus(xSession);
  }

  return result.valid ? 0 : 3;
};

const installAgentSkill = (options: CliOptions): number => {
  const skillName = options.skillName ?? 'searching-social-media';
  const home = process.env.HOME ?? process.env.USERPROFILE ?? os.homedir();
  const roots: Record<string, string> = {
    pi: path.join(home, '.pi', 'agent', 'skills'),
    codex: path.join(home, '.agents', 'skills'),
    claude: path.join(home, '.claude', 'skills'),
  };
  // Pi discovers ~/.agents/skills too; share the Codex copy rather than create a duplicate skill name.
  const agents = options.agent === 'all' ? ['codex', 'claude'] : [options.agent ?? ''];
  const source = path.resolve(moduleDir, '../../skills', skillName);
  if (!fs.existsSync(path.join(source, 'SKILL.md')) || (skillName === 'searching-social-media' && !fs.existsSync(path.join(source, 'scripts/social_search.py')))) {
    writeError(`Bundled ${skillName} skill is missing. Reinstall Flucto or use the source checkout.`);
    return 2;
  }
  const targets = agents.map((agent) => ({ agent, target: path.join(roots[agent], skillName) }));
  const exists = (target: string): boolean => {
    try { fs.lstatSync(target); return true; } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    }
  };
  // Accumulate per-target outcomes so agents can distinguish preserved files from new installations.
  const results: { readonly agent: string; readonly target: string; readonly status: 'planned' | 'installed' | 'skipped' }[] = [];
  const conflicts = targets.filter(({ target }) => exists(target));
  if (conflicts.length && !options.force && !options.dryRun && !options.ifMissing) {
    for (const { agent, target } of conflicts) writeError(`${agent}: destination exists (${target}); inspect it or use --force to back up and replace.`);
    return 2;
  }
  if (options.dryRun) {
    for (const { agent, target } of targets) {
      results.push({ agent, target, status: 'planned' });
      if (!options.json) info(`${agent}: ${source} -> ${target}${exists(target) ? (options.ifMissing ? ' (preserve existing)' : ' (backup required)') : ''}`);
    }
    if (options.json) writeJson({ skill: skillName, dryRun: true, results });
    return 0;
  }
  for (const { agent, target } of targets) {
    if (options.ifMissing && exists(target)) {
      results.push({ agent, target, status: 'skipped' });
      if (!options.json) info(`${agent}: preserved existing ${target}; inspect it before an explicit --force update.`);
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let backup: string | undefined;
    if (exists(target)) {
      if (!options.force) return 2;
      backup = `${target}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      fs.renameSync(target, backup);
    }
    const stagingRoot = fs.mkdtempSync(path.join(path.dirname(target), '.flucto-skill-install-'));
    const staging = path.join(stagingRoot, skillName);
    try {
      fs.cpSync(source, staging, { recursive: true, errorOnExist: true, force: false });
      fs.renameSync(staging, target);
      fs.rmSync(stagingRoot, { recursive: true, force: true });
      results.push({ agent, target, status: 'installed' });
      if (!options.json) ok(`${agent}: installed ${target}`);
    } catch (error) {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
      if (backup && !fs.existsSync(target)) fs.renameSync(backup, target);
      writeError(error instanceof Error ? error.message : String(error));
      return 2;
    }
  }
  if (options.json) writeJson({ skill: skillName, results });
  return 0;
};

const runSetup = async (options: CliOptions): Promise<number> => {
  const result = await setupUtilities({
    binDir: setupBinDir(options),
    ytDlpPath: options.ytDlpPath,
    ffmpegPath: options.ffmpegPath,
    force: options.force,
    checkOnly: options.checkOnly,
    only: options.ytDlpOnly ? ['yt-dlp'] : undefined,
    onStatus: options.json ? undefined : writeStatus,
  });

  if (options.json) {
    writeJson(result);
  } else if (result.valid) {
    writeHuman(`Binary directory: ${result.binDir}`);
    for (const utility of result.utilities) {
      writeHuman(`${utility.name}: ${utility.status}${utility.version ? ` (${utility.version})` : ''}`);
    }
  } else {
    writeError(`Missing binaries: ${result.missing.join(', ') || 'unknown'}. ${result.fix ?? 'Run `flucto setup`.'}`);
  }

  return result.valid ? 0 : 3;
};

const runUpdate = async (options: CliOptions): Promise<number> => {
  const currentVersion = readPackageVersion();
  try {
    if (options.updateAction === 'download') {
      const result = await downloadCliUpdate({ currentVersion, outputDir: options.outputDir });
      if (options.json) writeJson(result);
      else writeHuman(result.downloaded ? `${result.path}\n${result.next}` : result.next);
      return result.downloaded ? 0 : 4;
    }
    if (options.updateAction === 'apply') {
      const result = await applyCliUpdate({ currentVersion });
      if (options.json) writeJson(result);
      else if (result.applied) writeHuman(result.next);
      else if (result.upToDate) writeHuman(result.reason ?? 'Flucto is up to date.');
      else writeError(`${result.reason ?? 'Update was not applied.'} ${result.next}`);
      return result.applied || result.upToDate ? 0 : 4;
    }

    const result = await checkForCliUpdate({ currentVersion });
    if (options.json) {
      writeJson(result);
    } else if (result.updateAvailable) {
      writeHuman(`Flucto ${result.latestVersion} is available (${detectInstallMode(moduleFile)} install): ${result.releaseUrl}`);
      if (result.recommendedAsset) writeHuman(`Recommended asset: ${result.recommendedAsset}`);
      if (privateInstallRoot || detectInstallMode(moduleFile) === 'npm') writeHuman('Apply with: `flucto update apply`');
    } else {
      writeHuman(`Flucto is up to date (${result.currentVersion}).`);
    }
    return 0;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      writeJson({ success: false, command: 'update', action: options.updateAction, message, currentVersion });
    } else {
      writeError(message);
    }
    return 4;
  }
};

const runDownload = async (options: CliOptions): Promise<number> => {
  const binaries = resolveBinaries(options);
  const response = await runMediaDownload(
    {
      url: options.positional[0],
      format: options.format === 'mp3' ? 'mp3' : 'mp4',
      outputDir: outputDir(options),
      network: resolveNetwork(options),
      xPlaylistItems: options.xItems,
      quality: {
        video: options.quality,
        audio: options.audioQuality,
      },
    },
    {
      binaries,
      onProgress: (progress) => renderDownloadProgress(progress, options.progressJson),
    },
  );

  if (options.json) {
    writeJson(response);
  } else if (response.success) {
    writeHuman(response.filePath ?? response.message);
  } else {
    writeError(response.message);
  }

  return response.success ? 0 : 4;
};

const transcriptRequest = (url: string, options: CliOptions): TranscriptRequest => ({
  url,
  settings: {
    language: options.language,
    includeTimestamps: options.timestamps ?? true,
    includeMetadata: options.metadata ?? true,
    paragraphGapSeconds: 3,
    saveMarkdownFile: !options.stdout,
    copyMarkdownToClipboard: false,
  },
});

const runTranscript = async (options: CliOptions): Promise<number> => {
  const binaries = resolveBinaries(options);
  const response = await convertTranscriptToMarkdown(
    transcriptRequest(options.positional[0], options),
    {
      binaries,
      outputDir: outputDir(options),
      network: resolveNetwork(options),
      onProgress: options.stdout ? undefined : (progress) => renderTranscriptProgress(progress, options.progressJson),
      refreshYtDlp: refreshYtDlp(options),
    },
  );

  if (options.stdout && response.markdown) {
    process.stdout.write(response.markdown);
    if (!response.markdown.endsWith('\n')) process.stdout.write('\n');
  } else if (options.json) {
    writeJson(response);
  } else if (response.success) {
    writeHuman(response.filePath ?? response.message);
  } else {
    writeError(response.message);
  }

  return response.success ? 0 : 5;
};

const runMd = async (options: CliOptions): Promise<number> => {
  const binaries = resolveBinaries(options);
  const registry = createPlatformRegistry();
  const orchestrator = new MediaOrchestrator(registry);
  const pipeline = new MarkdownPipeline(orchestrator, binaries);

  const result = await pipeline.convert(options.positional[0], {
    language: options.language ?? undefined,
    stdout: options.stdout,
    outputDir: outputDir(options),
    network: resolveNetwork(options),
    refreshYtDlp: refreshYtDlp(options),
  });

  if (options.stdout && result.markdown) {
    process.stdout.write(result.markdown);
    if (!result.markdown.endsWith('\n')) process.stdout.write('\n');
  } else if (options.json) {
    writeJson(result);
  } else if (result.success) {
    writeHuman(result.filePath ?? result.message ?? 'Markdown conversion complete.');
  } else {
    writeError(result.message ?? 'Markdown conversion failed.');
  }

  await registry.dispose();
  return result.success ? 0 : 5;
};

const runBatch = async (options: CliOptions): Promise<number> => {
  const source = options.positional[0];
  const profileUrl = /^https?:\/\/(?:www\.)?threads\.(?:com|net)\/@[^/]+(?:\/media)?\/?(?:\?.*)?$/.test(source);
  const filePath = profileUrl ? undefined : path.resolve(source);
  const batchRegistry = profileUrl ? createPlatformRegistry() : undefined;
  const adapter = profileUrl ? batchRegistry!.resolve(source) : undefined;
  if (profileUrl && !adapter?.extractBatch) {
    throw new Error('Threads profile batch extraction is unavailable.');
  }
  const batch = profileUrl
    ? await adapter!.extractBatch!(source)
    : undefined;
  const urls = batch
    ? batch.entries.map((entry) => typeof entry === 'string' ? entry : entry.originalUrl ?? '')
      .filter(Boolean)
    : parseBatchFileContent(fs.readFileSync(filePath!, 'utf8'));
  if (urls.length === 0) throw new Error('No video posts found in Threads profile.');
  const formatKind = options.format === 'md' ? 'batch-md' : options.format === 'mp3' ? 'batch-mp3' : 'batch-mp4';
  const batchLabel = batch?.channelTitle ?? (filePath ? path.parse(filePath).name || 'batch' : 'threads');
  const jobDir = createMultiJobOutputDir(outputBaseDir(options), formatKind, batchLabel);
  const startedAt = Date.now();

  if (!options.json) {
    banner(`batch · ${options.format.toUpperCase()} · ${urls.length} items`, readPackageVersion());
    step(`source  ${filePath ?? source}`);
    ok(`job folder  ${jobDir}`);
    step(`running with concurrency ${options.concurrency}`);
  }

  let completed = 0;
  const results = await runWithConcurrency(urls, options.concurrency, async (url) => {
    const result = options.format === 'md'
      ? await convertTranscriptToMarkdown(transcriptRequest(url, options), {
        binaries: resolveBinaries(options),
        outputDir: jobDir,
        network: resolveNetwork(options),
        onProgress: options.progressJson
          ? (progress) => renderTranscriptProgress(progress, true)
          : undefined,
        refreshYtDlp: refreshYtDlp(options),
      })
      : await runMediaDownload(
        {
          url,
          format: options.format === 'mp3' ? 'mp3' : 'mp4',
          outputDir: jobDir,
          xPlaylistItems: options.xItems,
          quality: {
            video: options.quality,
            audio: options.audioQuality,
          },
        },
        {
          binaries: resolveBinaries(options),
          onProgress: options.progressJson
            ? (progress) => renderDownloadProgress(progress, true)
            : undefined,
        },
      );

    completed += 1;
    if (!options.json && !options.progressJson) {
      const title = ('title' in result && result.title) ? String(result.title) : url;
      renderJobProgress({
        done: completed,
        total: urls.length,
        title,
        filePath: result.success ? result.filePath : undefined,
        error: result.success ? undefined : result.message,
      });
    }
    return result;
  });
  const failed = results.filter((result) => !result.success);
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);

  if (options.json) {
    writeJson({
      success: failed.length === 0,
      total: results.length,
      failed: failed.length,
      outputDir: jobDir,
      results,
    });
  } else {
    renderSummaryBox([
      c.bold(failed.length === 0 ? c.green('Batch complete') : c.yellow('Batch finished with errors')),
      `${c.dim('processed')}  ${results.length - failed.length}/${results.length} ok`,
      `${c.dim('folder')}     ${jobDir}`,
      `${c.dim('time')}       ${elapsed}s`,
    ]);
  }

  return failed.length === 0 ? 0 : 7;
};

const runInfo = async (options: CliOptions): Promise<number> => {
  const result = await getMediaInfo(options.positional[0], resolveBinaries(options));
  if (options.json) {
    writeJson(result);
  } else {
    writeHuman(`${result.title}\n${result.uploader}`);
  }
  return 0;
};

const runFormats = async (options: CliOptions): Promise<number> => {
  const result = await getAvailableFormats(options.positional[0], resolveBinaries(options));
  if (options.json) {
    writeJson(result);
  } else {
    writeHuman(result.map((format) => `${format.formatId}\t${format.ext ?? ''}\t${format.resolution ?? ''}\t${format.note ?? ''}`).join('\n'));
  }
  return 0;
};

const runLanguages = async (options: CliOptions): Promise<number> => {
  const result = await listTranscriptLanguages(options.positional[0], resolveBinaries(options), resolveNetwork(options));
  if (options.json) {
    writeJson(result);
  } else {
    writeHuman(result.map((language) => `${language.code}\t${language.name}${language.isAuto ? '\t(auto)' : ''}`).join('\n'));
  }
  return 0;
};

const runChannelToMd = async (options: CliOptions): Promise<number> => {
  const version = readPackageVersion();
  const binaries = resolveBinaries(options);
  const targetInput = options.positional[0];
  const channelUrl = normalizeChannelTarget(targetInput);
  const startedAt = Date.now();

  if (!options.json) {
    banner('channel to-md  ·  captions → Markdown', version);
    step(`resolving  ${c.white(targetInput)}`);
  }

  let listed;
  try {
    listed = await listChannelVideos(channelUrl, binaries, { limit: options.limit });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      writeJson({ success: false, command: 'channel-to-md', message, channelUrl });
    } else {
      writeError(message);
    }
    return 5;
  }

  const videos = listed.videos;
  // Dedicated job folder under --out / cwd (never dump loose files into base)
  const outDir = createMultiJobOutputDir(
    outputBaseDir(options),
    'channel-md',
    listed.channelTitle || slugifyJobLabel(targetInput),
  );

  if (!options.json) {
    ok(`channel   ${c.bold(listed.channelTitle)}`);
    ok(`folder    ${c.cyan(outDir)}`);
    ok(`videos    ${c.bold(String(videos.length))}  ${c.dim(`(limit ${options.limit})`)}`);
    step('extracting captions → markdown');
    writeStatus('');
  }

  if (videos.length === 0) {
    if (options.json) {
      writeJson({
        success: true,
        command: 'channel-to-md',
        channelTitle: listed.channelTitle,
        channelUrl: listed.channelUrl,
        total: 0,
        succeeded: 0,
        failed: 0,
        outputDir: outDir,
        results: [],
      });
    } else {
      info('No videos found on this channel.');
      kv('folder', outDir);
    }
    return 0;
  }

  type ItemResult = {
    index: number;
    id: string;
    title: string;
    url: string;
    success: boolean;
    filePath?: string;
    message: string;
  };

  const results: ItemResult[] = new Array(videos.length);
  let completed = 0;

  await runWithConcurrency(videos.map((video, index) => ({ video, index })), options.concurrency, async ({ video, index }) => {
    const url = video.originalUrl || `https://www.youtube.com/watch?v=${video.id}`;
    const response: TranscriptMarkdownResponse = await convertTranscriptToMarkdown(
      {
        ...transcriptRequest(url, options),
        title: video.title,
      },
      {
        binaries,
        outputDir: outDir,
        network: resolveNetwork(options),
        onProgress: options.json || options.stdout
          ? undefined
          : (progress) => {
            if (options.progressJson) renderTranscriptProgress(progress, true);
          },
        refreshYtDlp: refreshYtDlp(options),
      },
    );

    let filePath = response.filePath;
    // Rename to ordered 001_title.md when possible
    if (response.success && filePath && fs.existsSync(filePath)) {
      const pad = String(index + 1).padStart(3, '0');
      const safe = path.parse(sanitizeMarkdownFilename(response.title || video.title)).name;
      const dest = path.join(outDir, `${pad}_${safe}.md`);
      if (path.resolve(filePath) !== path.resolve(dest)) {
        try {
          if (fs.existsSync(dest)) fs.unlinkSync(dest);
          fs.renameSync(filePath, dest);
          filePath = dest;
        } catch {
          // keep original path if rename fails
        }
      }
    }

    const item: ItemResult = {
      index: index + 1,
      id: video.id,
      title: response.title || video.title,
      url,
      success: response.success,
      filePath,
      message: response.message,
    };
    results[index] = item;
    completed += 1;

    if (!options.json && !options.progressJson) {
      renderJobProgress({
        done: completed,
        total: videos.length,
        title: item.title || video.title,
        filePath: item.success ? item.filePath : undefined,
        error: item.success ? undefined : item.message,
      });
    }

    return item;
  });

  const ordered = results.filter(Boolean);
  const failed = ordered.filter((item) => !item.success);
  const succeeded = ordered.length - failed.length;
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const avg = ordered.length > 0 ? ((Date.now() - startedAt) / 1000 / ordered.length).toFixed(1) : '0';

  const payload = {
    success: failed.length === 0,
    command: 'channel-to-md',
    channelTitle: listed.channelTitle,
    channelUrl: listed.channelUrl,
    outputDir: outDir,
    limit: options.limit,
    total: ordered.length,
    succeeded,
    failed: failed.length,
    elapsedSeconds: Number(elapsedSec),
    averageSecondsPerVideo: Number(avg),
    results: ordered,
  };

  if (options.json) {
    writeJson(payload);
  } else {
    renderSummaryBox([
      c.bold(failed.length === 0 ? c.green('Complete') : c.yellow('Finished with some failures')),
      `${c.dim('channel')}   ${listed.channelTitle}`,
      `${c.dim('markdown')}  ${succeeded}/${ordered.length} files` + (failed.length ? c.red(`  ·  ${failed.length} failed`) : ''),
      `${c.dim('folder')}    ${outDir}`,
      `${c.dim('time')}      ${elapsedSec}s  ·  avg ${avg}s / video`,
      `${c.dim('agent')}     채널 1 → 영상 ${ordered.length} → MD ${succeeded}`,
    ]);
  }

  return failed.length === 0 ? 0 : 7;
};

const runDiscovery = async (options: CliOptions): Promise<number> => {
  const result = await discoverAiVideos({
    query: options.positional[0],
    platform: options.platform ?? 'all',
    limit: options.limit,
    status: options.status,
    sort: options.sort,
  }, { binaries: resolveBinaries(options), xCookiesPath: options.xCookies, xApiToken: process.env.FLUCTO_X_API_TOKEN });
  if (options.json) {
    writeJson(result);
  } else {
    writeHuman(`Discovery query: ${result.query || 'AI videos (general)'}\n`);
    for (const candidate of result.candidates) {
      const views = candidate.view_count === undefined ? 'views unavailable' : `${candidate.view_count} views`;
      const popularity = candidate.popularityScore === undefined
        ? 'popularity unknown'
        : `platform-relative views percentile ${Math.round(candidate.popularityScore)}`;
      const evidence = candidate.evidence.length
        ? candidate.evidence.map((item) => `  Evidence (${item.source}): ${item.text}`).join('\n')
        : candidate.aiMediaStatus === 'unavailable'
          ? '  Evidence: required disclosure metadata unavailable'
          : '  Evidence: no direct public media-generation disclosure found';
      writeHuman(`[${candidate.platform} · ${candidate.searchMethod}] ${candidate.title}\n`
        + `${candidate.aiMediaStatus} · ${candidate.aiAssistedStatus} · ${views} · ${popularity}\n`
        + `Reason: ${candidate.reasonCodes.join(', ')}\n${candidate.originalUrl}\n`
        + `Queries: ${candidate.matchedQueries.join(' | ')}\n${evidence}\n`);
    }
    for (const source of result.sourceReports) {
      const line = `[${source.platform} · ${source.method}] ${source.query}: ${source.count} result(s) — ${source.searchUrl}`;
      if (source.error) writeError(`${line}: ${source.error}`);
      else info(line);
    }
    if (result.error) writeError(result.error);
    else if (result.candidates.length === 0) writeHuman('No discovery candidates found.');
    info('AI-media classifications use public text disclosures, not video analysis. Public availability does not grant reuse rights.');
  }
  return result.error ? 4 : 0;
};

const writeAnalysisProgress = (options: CliOptions, progress: AnalysisProgress): void => {
  if (options.progressJson) {
    process.stderr.write(`${JSON.stringify({ type: 'craft-analysis-progress', ...progress })}\n`);
  } else if (!options.json) {
    writeStatus(`[${progress.stage}] ${progress.shotsDone}/${progress.shotsTotal} ${progress.message ?? ''}`);
  }
};

const runCraftBuild = async (options: CliOptions): Promise<number> => {
  const crafted = buildCraftTaxonomy({
    outputDir: outputBaseDir(options),
    skillsRoot: options.skillsRoot ?? null,
    bookExtractsPath: options.bookExtracts ?? null,
  });
  if (options.json) {
    writeJson({
      success: true,
      taxonomyPath: crafted.taxonomyPath,
      manifestPath: crafted.manifestPath,
      techniqueCount: crafted.techniqueCount,
      unverifiedCount: crafted.unverifiedCount,
      rejectedBookEntries: crafted.rejectedBookEntries,
      taxonomyVersion: crafted.manifest.taxonomyVersion,
    });
  } else {
    banner('craft  ·  taxonomy build', readPackageVersion());
    ok(`techniques: ${crafted.techniqueCount} (unverified ${crafted.unverifiedCount})`);
    if (crafted.rejectedBookEntries > 0) {
      info(`rejected book extract entries (oversized/unshaped): ${crafted.rejectedBookEntries}`);
    }
    kv('taxonomy', crafted.taxonomyPath);
    kv('manifest', crafted.manifestPath);
  }
  return 0;
};

const resolveAnalyzeVideoPath = async (options: CliOptions, explicitTarget?: string): Promise<string> => {
  const positionalTarget = explicitTarget ?? (options.positional.length === 1 ? options.positional[0] : '');
  if (positionalTarget.trim()) {
    const target = positionalTarget.trim();
    return /^https:\/\//i.test(target) ? target : path.resolve(target);
  }
  const historyIndex = Number.parseInt(options.history ?? '', 10);
  if (!Number.isInteger(historyIndex) || historyIndex < 0) {
    throw new Error('--history requires a zero-based index (0 = most recent successful mp4).');
  }
  const { getHistoryEntries } = await import('../main/historyStore.js');
  const entries = getHistoryEntries().filter(
    (entry) => entry.status === 'success' && entry.format === 'mp4' && entry.filePath,
  );
  if (historyIndex >= entries.length) {
    throw new Error(`History index ${historyIndex} is out of range; ${entries.length} successful mp4 download(s) recorded.`);
  }
  return path.resolve(entries[historyIndex].filePath as string);
};

interface AnalyzeSource {
  videoPath: string;
  sourceUrl?: string;
  /** Job dir holding a downloaded source; null for local files (the caller picks one). */
  jobDir: string | null;
}

/**
 * Validates the analyze input, checks the binaries it needs and downloads URL inputs.
 * `fixedJobDir` is used instead of a fresh job dir for URL downloads (`analyze prepare -o <dir>`);
 * a previous download recorded there is reused unless `--force`.
 */
const resolveAnalyzeSource = async (
  options: CliOptions,
  settings: { target?: string; fixedJobDir?: string } = {},
): Promise<AnalyzeSource> => {
  let videoPath = '';
  let sourceUrl: string | undefined;
  const target = await resolveAnalyzeVideoPath(options, settings.target);
  if (/^https:\/\//i.test(target)) {
    let parsed: URL;
    try { parsed = new URL(target); } catch { throw new Error('Enter a valid HTTPS video URL.'); }
    if (parsed.username || parsed.password) throw new Error('Video URLs must not contain embedded credentials.');
    const adapter = createPlatformRegistry().resolve(target);
    if (!adapter || adapter.id === 'generic') throw new Error('This platform is not supported for direct analyze-and-download.');
    sourceUrl = target;
  } else {
    videoPath = target;
    if (!fs.existsSync(videoPath)) throw new Error(`Video file not found: ${videoPath}`);
  }
  const binaries = resolveBinaries(options);
  const health = checkBinaryHealth(binaries);
  if (health.missing.includes('ffmpeg')) throw new Error('Missing ffmpeg binary. Run `flucto setup` or pass --ffmpeg/--bin-dir.');
  if (sourceUrl && health.missing.includes('yt-dlp')) throw new Error('Missing yt-dlp binary required to download the video URL. Run `flucto setup` or pass --yt-dlp/--bin-dir.');
  if (!fs.existsSync(resolveFfprobePath(binaries.ffmpegPath))) {
    throw new Error(`ffprobe not found next to ffmpeg. ${ffprobeSetupGuidance}`);
  }

  const jobDir = sourceUrl
    ? settings.fixedJobDir ?? createMultiJobOutputDir(analysisOutputBaseDir(options), 'craft', new URL(sourceUrl).hostname)
    : null;
  if (sourceUrl && jobDir) {
    const reused = settings.fixedJobDir && !options.force ? reusablePreparedDownload(jobDir, sourceUrl) : null;
    if (reused) {
      videoPath = reused;
    } else {
      const downloaded = await runMediaDownload({
        url: sourceUrl,
        format: 'mp4',
        outputDir: path.join(jobDir, 'source'),
        quality: { video: options.quality, audio: options.audioQuality },
      }, {
        binaries,
        onProgress: (progress) => writeAnalysisProgress(options, {
          stage: 'download', shotsTotal: 0, shotsDone: 0, status: 'running',
          message: progress.error ?? `${progress.status} ${Math.round(progress.progress)}%`,
        }),
      });
      if (!downloaded.success || !downloaded.filePath) throw new Error(`Video download failed: ${downloaded.message}`);
      videoPath = downloaded.filePath;
    }
  }
  return { videoPath, ...(sourceUrl ? { sourceUrl } : {}), jobDir };
};

const runAnalyze = async (options: CliOptions): Promise<number> => {
  try {
    const { videoPath, sourceUrl, jobDir } = await resolveAnalyzeSource(options);
    const binaries = resolveBinaries(options);
    const deps = { ffmpegPath: binaries.ffmpegPath, onProgress: (progress: AnalysisProgress) => writeAnalysisProgress(options, progress) };
    const sceneThreshold = options.sceneThreshold;

    if (options.dryRun) {
      const estimate = await estimateAnalysisCost({ videoPath, sceneThreshold, minCutGapS: options.minCutGapS }, deps);
      if (options.json) {
        writeJson({ success: true, dryRun: true, videoPath, ...estimate });
      } else {
        banner('craft  ·  analyze (dry run)', readPackageVersion());
        kv('video', videoPath);
        kv('fps', String(estimate.fps));
        kv('duration_s', estimate.durationS.toFixed(3));
        kv('scene candidates', String(estimate.sceneRows));
        kv('estimated shots', String(estimate.estimatedShots));
        kv('estimated frames', String(estimate.estimatedFrames));
        kv('estimated api calls', String(estimate.estimatedApiCalls));
        kv('segmentation', estimate.segmentation.mode + (estimate.segmentation.reason ? ` (${estimate.segmentation.reason})` : ''));
        if (!estimate.visionEnabled) info('Vision provider env not set: csv-only run costs 0 API calls.');
      }
      return 0;
    }

    const analysisJobDir = jobDir ?? createMultiJobOutputDir(analysisOutputBaseDir(options), 'craft', path.parse(videoPath).name);
    const request: AnalysisRequest = {
      videoPath,
      ...(sourceUrl ? { sourceUrl } : {}),
      craftDir: path.resolve(options.craftDir ?? ''),
      outputDir: analysisJobDir,
      budget: {
        maxFramesPerShot: options.maxFramesPerShot,
        maxApiCalls: options.maxApiCalls,
      },
      vision: {
        enabled: options.allowVisionApi,
        provider: options.allowVisionApi ? resolveVisionProviderConfig() : null,
      },
      sceneThreshold,
      minCutGapS: options.minCutGapS,
    };
    const result = await runCraftAnalysis(request, deps);
    if (options.json) {
      writeJson(result);
    } else {
      banner('craft  ·  analyze', readPackageVersion());
      kv('shots', String(result.shotCount));
      kv('segmentation', result.segmentationMode.mode + (result.segmentationMode.reason ? ` (${result.segmentationMode.reason})` : ''));
      kv('labeled / signal-only', `${result.labeledShots} / ${result.signalOnlyShots}`);
      if (result.visionSummary) {
        kv('vision calls', `${result.visionSummary.attemptedModelCalls}/${result.visionSummary.modelCallLimit}`);
        if (result.visionSummary.partialReasons.length) info(`vision outcomes: ${result.visionSummary.partialReasons.join(', ')}`);
      }
      if (result.budgetExceeded) writeError('Vision budget exceeded; remaining shots kept signal-only rows.');
      if (result.rowsIncomplete) info('rows_incomplete=true: some rows carry ESTIMATED/UNKNOWN gaps by design.');
      if (result.error) info(`vision: ${result.error}`);
      ok(`shotlog: ${result.shotlogPath}`);
      ok(`techniques: ${result.techniquesPath}`);
      ok(`structured report: ${result.analysisJsonPath}`);
      ok(`tool recommendations: ${result.toolRecommendationsPath}`);
    }
    return 0;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      writeJson({ success: false, error: message, rows_incomplete: false, exit_code: 5 });
    } else {
      writeError(`analyze failed: ${message}`);
    }
    return 5;
  }
};

const reportAnalyzeFailure = (options: CliOptions, label: string, error: unknown): number => {
  const message = error instanceof Error ? error.message : String(error);
  if (options.json) {
    writeJson({ success: false, error: message, exit_code: 5 });
  } else {
    writeError(`${label} failed: ${message}`);
  }
  return 5;
};

/** merge/status operate on an existing prepared job dir. */
const requirePreparedDir = (options: CliOptions): string => {
  const dir = path.resolve(options.positional[1]);
  if (!fs.existsSync(path.join(dir, PREPARE_STATE_FILE))) {
    throw new Error(`${dir} has no ${PREPARE_STATE_FILE}; run \`flucto analyze prepare <video> -o ${dir}\` first.`);
  }
  return dir;
};

const runAnalyzePrepare = async (options: CliOptions): Promise<number> => {
  try {
    const target = options.positional[1].trim();
    const explicitDir = options.outputDirExplicit && options.outputDir ? path.resolve(options.outputDir) : undefined;
    // A URL would download into <dir>/source/ first; the job dir has to be usable before that.
    if (explicitDir) {
      ensureDirReadyForPrepare(explicitDir, {
        sourceUrl: /^https:\/\//i.test(target) ? target : null,
        force: options.force,
      });
    }
    const source = await resolveAnalyzeSource(options, { target, ...(explicitDir ? { fixedJobDir: explicitDir } : {}) });
    const outputDir = source.jobDir
      ?? explicitDir
      ?? createMultiJobOutputDir(
        analysisOutputBaseDir(options),
        'craft',
        source.sourceUrl ? new URL(source.sourceUrl).hostname : path.parse(source.videoPath).name,
      );
    fs.mkdirSync(outputDir, { recursive: true });
    const binaries = resolveBinaries(options);
    const result = await prepareAgentLabeling({
      videoPath: source.videoPath,
      ...(source.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
      outputDir,
      sceneThreshold: options.sceneThreshold,
      minCutGapS: options.minCutGapS,
      batchSize: options.batchSize,
      detail: options.detail ?? null,
      subsPath: options.subs ?? null,
      subLang: options.subLang ?? null,
      transitions: options.transitions,
      force: options.force,
    }, {
      ffmpegPath: binaries.ffmpegPath,
      ...(binaries.ytDlpPath ? { ytDlpPath: binaries.ytDlpPath } : {}),
      captionNetwork: resolveNetwork(options),
      onProgress: (progress) => writeAnalysisProgress(options, progress),
    });
    if (options.json) {
      writeJson({
        success: true,
        dir: result.dir,
        requestPath: result.requestPath,
        shotCount: result.shotCount,
        batchCount: result.batchCount,
        sheetCount: result.sheetCount,
        dialogueCues: result.dialogueCues,
        ...(result.transitions ? { transitions: result.transitions } : {}),
        warnings: result.warnings,
      });
    } else {
      banner('analyze  ·  prepare', readPackageVersion());
      kv('shots', String(result.shotCount));
      kv('label batches', String(result.batchCount));
      kv('contact sheets', String(result.sheetCount));
      kv('dialogue cues', String(result.dialogueCues));
      if (result.transitions) {
        kv('transitions', `${result.transitions.mode} (flash -${result.transitions.removedFlashCuts}, gradual +${result.transitions.addedGradualCuts})`);
      }
      for (const warning of result.warnings) info(warning);
      ok(`job dir: ${result.dir}`);
      ok(`labeling request: ${result.requestPath}`);
      info(`Next: label each batch from ${result.requestPath}, write labels/<batchId>.json, then run \`flucto analyze merge ${result.dir}\`.`);
    }
    return 0;
  } catch (error: unknown) {
    return reportAnalyzeFailure(options, 'analyze prepare', error);
  }
};

const runAnalyzeMerge = async (options: CliOptions): Promise<number> => {
  try {
    const dir = requirePreparedDir(options);
    const result = await mergeAgentLabels(dir, {
      craftDir: options.craftDir ? path.resolve(options.craftDir) : null,
      keepFrames: options.keepFrames,
      exports: options.exports,
    }, { onProgress: (progress) => writeAnalysisProgress(options, progress) });
    if (options.json) {
      writeJson(result);
    } else {
      banner('analyze  ·  merge', readPackageVersion());
      kv('shots', String(result.shotCount));
      kv('labeled / signal-only', `${result.labeledShots} / ${result.signalOnlyShots}`);
      for (const message of result.labelErrors) writeError(message);
      for (const message of result.labelWarnings) info(message);
      if (result.continuityDiff?.warningCount > 0) {
        info(`continuity warnings: ${result.continuityDiff.warningCount} transition(s) with dropped cast/props or flipped direction`);
      }
      if (result.actionLintSummary) {
        info(`DES-12 action lint: ${result.actionLintSummary.passed ? 'PASS' : `${result.actionLintSummary.findings.length} finding(s)`}`);
      }
      if (result.analysisJsonPath) ok(`structured report: ${result.analysisJsonPath}`);
      for (const timelinePath of result.timelinePaths) ok(`timeline: ${timelinePath}`);
      const timelineMd = result.timelinePaths.find((timelinePath) => path.basename(timelinePath) === 'timeline.md');
      if (timelineMd) writeHuman(`\n${c.bold('Timeline:')} ${timelineMd}`);
    }
    return 0;
  } catch (error: unknown) {
    return reportAnalyzeFailure(options, 'analyze merge', error);
  }
};

const runAnalyzeStatus = async (options: CliOptions): Promise<number> => {
  try {
    const dir = requirePreparedDir(options);
    const status = labelingStatus(dir);
    if (options.json) {
      writeJson({ success: true, dir, ...status });
    } else {
      banner('analyze  ·  status', readPackageVersion());
      writeHuman(`labeled ${status.labeledShots}/${status.shotCount} shots`);
      if (status.pendingBatches.length > 0) writeHuman(`pending batches: ${status.pendingBatches.join(', ')}`);
      for (const incomplete of status.incompleteBatches) {
        writeHuman(`incomplete batch ${incomplete.batchId}: ${incomplete.missingShotIds.join(', ')} still unlabeled`);
      }
      for (const name of status.unexpectedFiles) info(`labels/${name} is not a batch file of this run; merge ignores it.`);
      for (const invalid of status.invalidBatches) {
        writeError(`invalid batch ${invalid.batchId}:`);
        for (const message of invalid.errors) writeHuman(`  - ${message}`);
      }
    }
    return 0;
  } catch (error: unknown) {
    return reportAnalyzeFailure(options, 'analyze status', error);
  }
};

const dispatch = async (options: CliOptions): Promise<number> => {
  const binaryDependentCommands = new Set(['download', 'batch', 'transcript', 'md', 'channel-to-md', 'info', 'formats', 'languages']);
  if (binaryDependentCommands.has(options.command)) {
    await ensureBinaries(options);
  }

  switch (options.command) {
    case 'help':
      writeHuman(helpText);
      return 0;
    case 'version':
      writeHuman(readPackageVersion());
      return 0;
    case 'doctor':
      return runDoctor(options);
    case 'skill':
      return installAgentSkill(options);
    case 'setup':
      return runSetup(options);
    case 'update':
      return runUpdate(options);
    case 'search': {
      const result = await searchVideos({
        platform: options.platform ?? 'all',
        query: options.positional[0],
        limit: options.limit,
      }, { binaries: resolveBinaries(options), xCookiesPath: options.xCookies, xApiToken: process.env.FLUCTO_X_API_TOKEN });
      if (options.json) {
        writeJson(searchJson(result));
      } else {
        const sources = result.sources;
        for (const video of result.videos) {
          const siteName = VIDEO_SEARCH_SITES[video.platform].name;
          const method = video.searchMethod === 'native'
            ? 'native'
            : video.searchMethod === 'native-auth' ? 'session' : 'index';
          writeHuman(`[${siteName} · ${method}] ${video.title}\n${video.originalUrl}\n`);
        }
        for (const source of sources) {
          const siteName = VIDEO_SEARCH_SITES[source.platform].name;
          const method = source.method === 'native'
            ? 'native'
            : source.method === 'native-auth' ? 'session' : 'index';
          if (source.error) {
            writeError(`${siteName} (${method}): ${source.error} — ${source.searchUrl}`);
          } else {
            info(`${siteName} (${method}): ${source.count} result${source.count === 1 ? '' : 's'}${
              source.nativeError ? ` — native search unavailable: ${source.nativeError}` : ''} — ${source.searchUrl}`);
          }
        }
        if (result.error) {
          writeError(result.error);
        } else if (!result.videos.length) {
          writeHuman('No videos found.');
        }
        if (sources.some((source) => source.method === 'web-index')) {
          info('Public indexes can miss videos or require verification; indexed videos may require a site session or be unavailable for download.');
        }
      }
      return result.error ? 4 : 0;
    }
    case 'discover':
      return runDiscovery(options);
    case 'craft':
      return runCraftBuild(options);
    case 'analyze':
      if (options.analyzeSubcommand === 'prepare') return runAnalyzePrepare(options);
      if (options.analyzeSubcommand === 'merge') return runAnalyzeMerge(options);
      if (options.analyzeSubcommand === 'status') return runAnalyzeStatus(options);
      return runAnalyze(options);
    case 'download':
      return runDownload(options);
    case 'batch':
      return runBatch(options);
    case 'transcript':
      return runTranscript(options);
    case 'md':
      return runMd(options);
    case 'channel-to-md':
      return runChannelToMd(options);
    case 'info':
      return runInfo(options);
    case 'formats':
      return runFormats(options);
    case 'languages':
      return runLanguages(options);
    default:
      writeError('Unhandled command.');
      return 1;
  }
};

try {
  const options = parseCliArgs(process.argv.slice(2));
  const exitCode = await dispatch(options);
  process.exitCode = exitCode;
} catch (error: unknown) {
  if (error instanceof CliUsageError) {
    writeError(error.message);
    writeStatus(helpText);
    process.exitCode = error.exitCode;
  } else {
    writeError(error instanceof Error ? error.message : String(error));
    process.exitCode = 4;
  }
}
