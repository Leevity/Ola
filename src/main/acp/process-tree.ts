import * as childProcess from 'node:child_process'

/**
 * Terminate an ACP CLI child process and any descendants it spawned.
 * On POSIX, requires spawning the child with `detached: true` so its pid equals its process group id.
 */
export function killProcessTree(
  child: childProcess.ChildProcess,
  signal: NodeJS.Signals,
  sync = false
): void {
  const pid = child.pid
  if (typeof pid !== 'number' || pid <= 0) {
    try {
      child.kill(signal)
    } catch {
      // Child already exited.
    }
    return
  }

  if (process.platform === 'win32') {
    if (sync && typeof childProcess.execFileSync === 'function') {
      try {
        childProcess.execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        })
        return
      } catch {
        // Fall through to direct child.kill below.
      }
    } else if (typeof childProcess.spawn === 'function') {
      try {
        const killer = childProcess.spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          detached: true,
          windowsHide: true,
          stdio: 'ignore'
        })
        killer.unref()
        return
      } catch {
        // Fall through to direct child.kill below.
      }
    }
  } else {
    try {
      process.kill(-pid, signal)
      return
    } catch {
      // Fallback if process is not a process group leader or already exited.
    }
  }

  try {
    child.kill(signal)
  } catch {
    // Child already exited.
  }
}
