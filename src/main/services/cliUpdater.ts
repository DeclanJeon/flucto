import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import AdmZip from 'adm-zip';
import { compareVersions, fetchLatestRelease, type GitHubReleaseAsset, type GitHubReleaseInfo } from './githubRelease.js';
import { detectInstallMode, selectCliSetupAsset, type InstallMode } from './platformAssets.js';
import { downloadReleaseAsset, parseChecksumManifest, verifySha256, type ReleaseDownloadProgress } from './releaseDownload.js';
import { execa } from '../spawn.js';

export { parseChecksumManifest, verifySha256 };

export interface CliUpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  publishedAt: string;
  recommendedAsset: string | null;
  assets: string[];
}

export interface CliUpdateDownloadResult extends CliUpdateCheckResult {
  downloaded: boolean;
  path: string | null;
  checksumVerified: boolean | null;
  next: string;
}

export interface CliUpdateApplyResult {
  applied: boolean;
  installMode: InstallMode;
  /** True when the installed CLI already matches the latest release; nothing to apply. */
  upToDate?: boolean;
  /** Version read back from the installed package after applying. */
  installedVersion?: string;
  reason?: string;
  next: string;
}

type ExecImpl = (
  file: string,
  args?: string[],
  options?: { reject?: boolean },
) => PromiseLike<{ failed: boolean; stdout?: string; stderr?: string }>;

export interface CliUpdateOptions {
  currentVersion: string;
  outputDir?: string;
  env?: NodeJS.ProcessEnv;
  release?: GitHubReleaseInfo;
  onProgress?: (progress: ReleaseDownloadProgress) => void;
  /** Overrides install-mode detection (tests, wrappers). */
  installMode?: InstallMode;
  /** Module path used to locate a private bootstrap install marker (tests). */
  modulePath?: string;
  /** Network and process seams for tests. */
  fetchImpl?: typeof fetch;
  execImpl?: ExecImpl;
}

/**
 * A CLI installed by the Flucto-*-cli-setup.zip bootstrap. `root` is the user-scope
 * install prefix; Node and npm live inside it so updates never touch global npm.
 */
export interface PrivateInstall {
  root: string;
  nodePath: string;
  npmCliPath: string;
}


/** Marker the CLI bootstrap writes at the install root; also the updater's anchor for the private prefix. */
export const PRIVATE_INSTALL_MARKER = 'flucto-cli-install.json';

const releaseFor = async (options: CliUpdateOptions): Promise<GitHubReleaseInfo> => {
  return options.release ?? fetchLatestRelease('DeclanJeon/flucto', options.env);
};
const toCheckResult = (
  currentVersion: string,
  release: GitHubReleaseInfo,
  asset: GitHubReleaseAsset | null,
): CliUpdateCheckResult => ({
  currentVersion,
  latestVersion: release.version,
  updateAvailable: compareVersions(release.version, currentVersion) > 0,
  releaseUrl: release.url,
  publishedAt: release.publishedAt,
  recommendedAsset: asset?.name ?? null,
  assets: release.assets.map((entry) => entry.name),
});

export const checkForCliUpdate = async (options: CliUpdateOptions): Promise<CliUpdateCheckResult> => {
  const release = await releaseFor(options);
  return toCheckResult(options.currentVersion, release, selectCliSetupAsset(release));
};


/** Locate the private prefix that owns this module, independently of shell/global npm state. */
export const findPrivateInstallRoot = (modulePath: string): string | null => {
  let directory = path.dirname(path.resolve(modulePath));
  for (let depth = 0; depth < 12; depth += 1) {
    if (fs.existsSync(path.join(directory, PRIVATE_INSTALL_MARKER))) return directory;
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return null;
};

// Official Node archives unpack to <root>/bin/node + <root>/lib/node_modules/npm on
// POSIX and <root>/node.exe + <root>/node_modules/npm on Windows.
const PRIVATE_LAYOUTS: { nodePath: string; npmCliPath: string }[] = [
  { nodePath: 'node.exe', npmCliPath: path.join('node_modules', 'npm', 'bin', 'npm-cli.js') },
  { nodePath: path.join('bin', 'node'), npmCliPath: path.join('lib', 'node_modules', 'npm', 'bin', 'npm-cli.js') },
];

const resolvePrivateInstall = (root: string): PrivateInstall | null => {
  for (const layout of PRIVATE_LAYOUTS) {
    const nodePath = path.join(root, layout.nodePath);
    const npmCliPath = path.join(root, layout.npmCliPath);
    if (fs.existsSync(nodePath) && fs.existsSync(npmCliPath)) return { root, nodePath, npmCliPath };
  }
  return null;
};

const failureReason = (result: { stderr?: string; stdout?: string }): string =>
  result.stderr?.trim() || result.stdout?.trim() || 'npm exited with a failure status.';

/** Reads the version of the flucto package installed under a private prefix (POSIX and Windows layouts). */
const readInstalledVersion = (root: string): string | null => {
  for (const dir of [path.join(root, 'lib', 'node_modules', 'flucto'), path.join(root, 'node_modules', 'flucto')]) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: unknown };
      if (typeof pkg.version === 'string') return pkg.version;
    } catch {
      // try the next layout
    }
  }
  return null;
};

/**
 * Plain npm installs. The npm registry is not where releases are published, so it can lag
 * the GitHub release; reinstalling `flucto@latest` then silently re-installs the old
 * version. Check the registry first and refuse to claim a no-op update as applied.
 */
const applyNpmUpdate = async (installMode: InstallMode, options: CliUpdateOptions): Promise<CliUpdateApplyResult> => {
  const run: ExecImpl = options.execImpl ?? execa;
  const next = 'Update applied. Restart your shell and run `flucto version` to confirm.';
  const manual = 'Run `npm install -g flucto@latest` manually.';
  try {
    const release = await releaseFor(options);
    if (compareVersions(release.version, options.currentVersion) <= 0) {
      return { applied: false, upToDate: true, installMode, reason: `Already on the latest release (${options.currentVersion}).`, next: 'Nothing to do.' };
    }
    const view = await run('npm', ['view', 'flucto', 'version'], { reject: false });
    const registryVersion = (view.stdout ?? '').trim();
    if (!view.failed && registryVersion && compareVersions(registryVersion, release.version) < 0) {
      return {
        applied: false,
        installMode,
        reason: `The npm registry only has flucto ${registryVersion}, but the latest release is ${release.version}.`,
        next: 'Run `flucto update download`, unpack the CLI setup archive, and run its installer.',
      };
    }
    const result = await run('npm', ['install', '-g', 'flucto@latest'], { reject: false });
    if (result.failed) return { applied: false, installMode, reason: failureReason(result), next: manual };
    return { applied: true, installMode, next };
  } catch (error: unknown) {
    return { applied: false, installMode, reason: error instanceof Error ? error.message : String(error), next: manual };
  }
};

/** Extracts the bundled `flucto-*.tgz` from the CLI setup archive into `destDir`. */
const extractTarball = (zipPath: string, destDir: string): string | null => {
  const zip = new AdmZip(zipPath);
  const entry = zip.getEntries().find((candidate) => !candidate.isDirectory && /^flucto-[^/\\]+\.tgz$/i.test(path.basename(candidate.entryName)));
  if (!entry) return null;
  // Only the basename is used, so entry names can never escape destDir.
  const target = path.join(destDir, path.basename(entry.entryName));
  fs.writeFileSync(target, entry.getData());
  return target;
};

/**
 * Private bootstrap installs keep their own Node/npm under the install prefix. The update
 * downloads the checksum-verified CLI setup archive from the GitHub release, extracts the
 * bundled tarball, and installs it into the same prefix with the bundled npm — the system
 * PATH, global npm config, and any other Node installs are untouched. The result is only
 * reported as applied after the installed version is read back and matches the release.
 */
const applyPrivateUpdate = async (install: PrivateInstall, options: CliUpdateOptions): Promise<CliUpdateApplyResult> => {
  const run: ExecImpl = options.execImpl ?? execa;
  const retry = 'Re-download the CLI setup archive for the latest release and run its installer again.';
  let workDir: string | null = null;
  try {
    const release = await releaseFor(options);
    if (compareVersions(release.version, options.currentVersion) <= 0) {
      return { applied: false, upToDate: true, installMode: 'npm', installedVersion: options.currentVersion, reason: `Already on the latest release (${options.currentVersion}).`, next: 'Nothing to do.' };
    }
    const asset = selectCliSetupAsset(release);
    if (!asset) {
      return { applied: false, installMode: 'npm', reason: `Release ${release.tagName} has no CLI setup archive.`, next: retry };
    }

    workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'flucto-update-'));
    const download = await downloadReleaseAsset({ release, asset, outputDir: workDir, fetchImpl: options.fetchImpl, onProgress: options.onProgress });
    const tarball = extractTarball(download.path, workDir);
    if (!tarball) {
      return { applied: false, installMode: 'npm', reason: `${asset.name} does not contain a flucto tarball.`, next: retry };
    }

    const result = await run(
      install.nodePath,
      [install.npmCliPath, 'install', '-g', '--prefix', install.root, tarball],
      { reject: false },
    );
    if (result.failed) {
      return {
        applied: false,
        installMode: 'npm',
        reason: failureReason(result),
        next: `Re-run the CLI setup archive installer, or install into the same prefix manually: "${install.nodePath}" "${install.npmCliPath}" install -g --prefix "${install.root}" <path-to-flucto-${release.version}.tgz>`,
      };
    }
    if (process.platform === 'win32') {
      await fs.promises.rm(path.join(install.root, 'flucto.ps1'), { force: true });
      await fs.promises.rm(path.join(install.root, 'fl.ps1'), { force: true });
    }

    const installedVersion = readInstalledVersion(install.root);
    if (installedVersion !== release.version) {
      return {
        applied: false,
        installMode: 'npm',
        installedVersion: installedVersion ?? undefined,
        reason: `Install finished but the installed version is ${installedVersion ?? 'unknown'}, expected ${release.version}.`,
        next: retry,
      };
    }
    return {
      applied: true,
      installMode: 'npm',
      installedVersion,
      next: `Updated to ${installedVersion} in place. Run \`flucto version\` to confirm.`,
    };
  } catch (error: unknown) {
    return { applied: false, installMode: 'npm', reason: error instanceof Error ? error.message : String(error), next: retry };
  } finally {
    if (workDir) await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

export const applyCliUpdate = async (options: CliUpdateOptions): Promise<CliUpdateApplyResult> => {
  const modulePath = options.modulePath ?? fileURLToPath(import.meta.url);
  const root = findPrivateInstallRoot(modulePath);
  if (root) {
    const privateInstall = resolvePrivateInstall(root);
    if (privateInstall) return applyPrivateUpdate(privateInstall, options);
    return {
      applied: false,
      installMode: 'npm',
      reason: `Private install at ${root} is missing its bundled Node/npm runtime.`,
      next: 'Re-run the installer from the CLI setup archive to repair this install.',
    };
  }
  const installMode = options.installMode ?? detectInstallMode(modulePath);
  if (installMode === 'npm') return applyNpmUpdate(installMode, options);

  if (installMode === 'source') {
    return {
      applied: false,
      installMode,
      reason: 'Source installs are updated with git, not release assets.',
      next: 'Run `git pull && npm install && npm run build:electron` to update.',
    };
  }

  return {
    applied: false,
    installMode,
    reason: 'This CLI installation has no identifiable npm or source prefix.',
    next: 'Download the latest CLI setup ZIP, extract it, and run its installer.',
  };
};

export const downloadCliUpdate = async (options: CliUpdateOptions): Promise<CliUpdateDownloadResult> => {
  const release = await releaseFor(options);
  const asset = selectCliSetupAsset(release);
  const base = toCheckResult(options.currentVersion, release, asset);
  if (!asset) {
    return { ...base, downloaded: false, path: null, checksumVerified: null, next: 'No CLI setup archive was found in this release.' };
  }

  const result = await downloadReleaseAsset({
    release,
    asset,
    outputDir: options.outputDir ?? process.cwd(),
    onProgress: options.onProgress,
  });

  return {
    ...base,
    downloaded: true,
    path: result.path,
    checksumVerified: result.checksumVerified,
    next: `Unpack ${asset.name} and run its installer (install.cmd / install.ps1 on Windows, install.sh on macOS/Linux).`,
  };
};
