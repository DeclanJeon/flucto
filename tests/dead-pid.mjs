import { spawnSync } from 'node:child_process';

/** Pid of a child that has already exited, so `process.kill(pid, 0)` reports ESRCH (unlike a hard-coded pid that may be live). */
export const deadPid = () => {
  const child = spawnSync(process.execPath, ['-e', '']);
  if (typeof child.pid !== 'number') throw new Error('Could not spawn a child process to obtain a dead pid.');
  return child.pid;
};
