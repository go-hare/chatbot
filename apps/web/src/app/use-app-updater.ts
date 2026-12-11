import { useCallback, useEffect, useState } from 'react';
import {
  getDesktopBridge,
  type AppUpdateState,
} from '@chatbot/shared-util-desktop';

export interface UseAppUpdaterResult {
  readonly updateState: AppUpdateState | null;
  readonly isDismissed: boolean;
  readonly dismissVersion: (version: string) => void;
  readonly checkForUpdates: () => Promise<void>;
  readonly downloadUpdate: () => Promise<void>;
  readonly installUpdate: () => Promise<void>;
}

export function useAppUpdater(): UseAppUpdaterResult {
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  useEffect(() => {
    const updater = getDesktopBridge().updater;
    if (!updater) {
      return;
    }
    let cancelled = false;
    const unsubscribe = updater.onStateChange((next) => {
      if (!cancelled) {
        setUpdateState(next);
      }
    });
    void updater
      .getState()
      .then((initial) => {
        if (!cancelled) {
          setUpdateState(initial);
        }
      })
      .catch(() => {
        // Ignore startup read errors so the workspace stays unaffected.
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const dismissVersion = useCallback((version: string) => {
    setDismissedVersion(version);
  }, []);

  const checkForUpdates = useCallback(async () => {
    const updater = getDesktopBridge().updater;
    if (!updater) {
      return;
    }
    setDismissedVersion(null);
    const next = await updater.checkForUpdates();
    setUpdateState(next);
  }, []);

  const downloadUpdate = useCallback(async () => {
    const updater = getDesktopBridge().updater;
    if (!updater) {
      return;
    }
    setDismissedVersion(null);
    const next = await updater.downloadUpdate();
    setUpdateState(next);
  }, []);

  const installUpdate = useCallback(async () => {
    const updater = getDesktopBridge().updater;
    if (!updater) {
      return;
    }
    await updater.installUpdate();
  }, []);

  const isDismissed = Boolean(
    dismissedVersion &&
      updateState?.available &&
      !updateState.available.mandatory &&
      updateState.available.version === dismissedVersion
  );

  return {
    updateState,
    isDismissed,
    dismissVersion,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
  };
}
