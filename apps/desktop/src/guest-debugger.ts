import type { Debugger } from 'electron';

/**
 * Shared CDP session helper for main-process guest `WebContents.debugger`
 * consumers (`GuestFileChooserController`, `SidebarBrowserAgentDriver`, and
 * `GuestWebMcpController`). Every consumer attaches exclusively through this
 * helper and avoids detaching the shared session on cleanup so other active
 * domains remain intact.
 */
export function ensureGuestDebuggerAttached(dbg: Debugger | undefined): boolean {
  if (!dbg || typeof dbg.attach !== 'function') {
    return false;
  }
  if (dbg.isAttached?.()) {
    return true;
  }
  try {
    dbg.attach('1.3');
  } catch {
    // Another main-process consumer attached concurrently; reuse if live.
  }
  return Boolean(dbg.isAttached?.());
}
