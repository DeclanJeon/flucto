import { spawn } from 'child_process';

export interface ExecaResult {
  stdout: string;
  stderr: string;
  failed: boolean;
  command: string;
  readonly timedOut?: boolean;
  readonly cancelled?: boolean;
}

export interface ExecaOptions {
  reject?: boolean;
}

export interface ExecaProcessOptions extends ExecaOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ExecaChildProcess extends Promise<ExecaResult> {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  kill(signal?: string | number): void;
}

export function execa(
  file: string,
  args?: string[],
  options?: ExecaProcessOptions
): ExecaChildProcess {
  const shouldReject = options?.reject !== false;
  const timeoutMs = options?.timeoutMs;
  const signal = options?.signal;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new RangeError('timeoutMs must be a positive finite number');
  }
  const commandText = `${file} ${(args || []).join(' ')}`.trim();
  if (signal?.aborted) {
    const cancelledPromise: Promise<ExecaResult> = shouldReject
      ? Promise.reject(Object.assign(new Error('Process cancelled'), { stdout: '', stderr: 'Process cancelled', code: null, cancelled: true }))
      : Promise.resolve({ stdout: '', stderr: 'Process cancelled', failed: true, command: commandText, cancelled: true });
    const immediate = cancelledPromise as ExecaChildProcess;
    immediate.stdout = null;
    immediate.stderr = null;
    immediate.kill = () => {};
    return immediate;
  }
  const useDetachedGroup = (timeoutMs !== undefined || signal !== undefined) && process.platform !== 'win32';
  const childProcess = spawn(file, args || [], {
    shell: false,
    windowsHide: true,
    // Isolate bounded/cancellable processes so child groups (e.g. yt-dlp -> ffmpeg) terminate together.
    detached: useDetachedGroup,
  });
  let timedOut = false;
  let cancelled = false;
  let deadline: NodeJS.Timeout | undefined;
  let forceKill: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const clearTimers = (): void => {
    if (deadline) clearTimeout(deadline);
    if (forceKill) clearTimeout(forceKill);
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
      onAbort = undefined;
    }
  };
  const killTree = (sig: NodeJS.Signals = 'SIGTERM'): void => {
    const pid = childProcess.pid;
    if (pid === undefined) return;
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
      killer.once('error', () => { childProcess.kill(sig); });
      return;
    }
    if (useDetachedGroup) {
      try {
        process.kill(-pid, sig);
        return;
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
          return;
        }
      }
    }
    try {
      childProcess.kill(sig);
    } catch {
      // Child already exited.
    }
  };
  const scheduleForceKill = (): void => {
    if (forceKill) clearTimeout(forceKill);
    forceKill = setTimeout(() => { killTree('SIGKILL'); }, 250);
  };
  if (timeoutMs !== undefined) {
    deadline = setTimeout(() => {
      timedOut = true;
      killTree('SIGTERM');
      scheduleForceKill();
    }, timeoutMs);
  }
  if (signal) {
    onAbort = () => {
      cancelled = true;
      killTree('SIGTERM');
      scheduleForceKill();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let stdout = '';
  let stderr = '';

  childProcess.stdout?.on('data', (data) => {
    stdout += data.toString('utf8');
  });

  childProcess.stderr?.on('data', (data) => {
    stderr += data.toString('utf8');
  });

  const promise = new Promise<ExecaResult>((resolve, reject) => {
    childProcess.on('error', (error) => {
      clearTimers();
      if (shouldReject) {
        reject(cancelled ? Object.assign(error, { cancelled: true }) : error);
      } else {
        resolve({
          stdout: '',
          stderr: error.message,
          failed: true,
          command: commandText,
          ...(cancelled ? { cancelled: true } : {}),
        });
      }
    });

    childProcess.on('close', (code) => {
      clearTimers();
      const failureText = cancelled
        ? `${stderr}${stderr ? '\n' : ''}Process cancelled`
        : timedOut
          ? `${stderr}${stderr ? '\n' : ''}Process timed out after ${timeoutMs}ms`
          : stderr;
      if ((code === 0 && !timedOut && !cancelled) || !shouldReject) {
        resolve({
          stdout,
          stderr: failureText,
          failed: cancelled || timedOut || code !== 0,
          command: commandText,
          ...(timedOut ? { timedOut: true } : {}),
          ...(cancelled ? { cancelled: true } : {}),
        });
      } else {
        const error = new Error(cancelled || timedOut ? failureText : `Command failed with exit code ${code}: ${stderr || stdout}`);
        const detailedError: Error & { stdout: string; stderr: string; code: number | null; cancelled?: boolean } = Object.assign(error, {
          stdout,
          stderr: failureText,
          code,
          ...(cancelled ? { cancelled: true } : {}),
        });
        reject(detailedError);
      }
    });
  });

  const result = promise as ExecaChildProcess;
  result.stdout = childProcess.stdout;
  result.stderr = childProcess.stderr;
  result.kill = (sig?: string | number) => {
    killTree(typeof sig === 'string' ? (sig as NodeJS.Signals) : 'SIGTERM');
  };

  return result;
}
