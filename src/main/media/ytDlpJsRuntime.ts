import fs from 'fs';
import path from 'path';

/**
 * YouTube serves player JS challenges ("n"/signature) that yt-dlp can only solve with an
 * external JavaScript runtime plus the EJS solver script. Without them yt-dlp falls back to
 * bot-gated clients and downloads/captions fail with "Sign in to confirm you're not a bot"
 * or "Requested format is not available". yt-dlp enables only deno by default, and the
 * Linux zipapp build Flucto prefers does not bundle the solver, so Flucto supplies both.
 * See https://github.com/yt-dlp/yt-dlp/wiki/EJS
 */

export type YtDlpJsRuntimeName = 'deno' | 'node' | 'bun';

export interface YtDlpJsRuntime {
  readonly name: YtDlpJsRuntimeName;
  readonly path: string;
}

export interface JsRuntimeProbe {
  /** True inside the Electron app, where process.execPath is Electron, not Node. */
  readonly isElectron: boolean;
  readonly execPath: string;
  readonly which: (command: string) => string | null;
}

const findOnPath = (command: string): string | null => {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${command}${ext}`);
      try {
        if (fs.statSync(candidate).isFile()) {
          fs.accessSync(candidate, fs.constants.X_OK);
          return candidate;
        }
      } catch {
        // not present or not executable here
      }
    }
  }
  return null;
};

const defaultProbe = (): JsRuntimeProbe => ({
  isElectron: Boolean(process.versions.electron),
  execPath: process.execPath,
  which: findOnPath,
});

/** Picks deno (yt-dlp's preferred runtime), then the Node running the CLI, then node/bun on PATH. */
export const resolveYtDlpJsRuntime = (probe: JsRuntimeProbe = defaultProbe()): YtDlpJsRuntime | null => {
  const deno = probe.which('deno');
  if (deno) return { name: 'deno', path: deno };
  if (!probe.isElectron && probe.execPath) return { name: 'node', path: probe.execPath };
  const node = probe.which('node');
  if (node) return { name: 'node', path: node };
  const bun = probe.which('bun');
  if (bun) return { name: 'bun', path: bun };
  return null;
};

export const buildYouTubeChallengeArgs = (runtime: YtDlpJsRuntime | null): string[] => [
  ...(runtime ? ['--js-runtimes', `${runtime.name}:${runtime.path}`] : []),
  // Fetches yt-dlp's official EJS solver (cached under the yt-dlp cache dir) when the
  // build does not bundle it; harmless for builds that do.
  '--remote-components', 'ejs:github',
];

let cachedArgs: string[] | null = null;

/** Challenge-solver args for YouTube yt-dlp runs; resolved once per process. */
export const getYouTubeChallengeArgs = (): string[] => {
  cachedArgs ??= buildYouTubeChallengeArgs(resolveYtDlpJsRuntime());
  return [...cachedArgs];
};
