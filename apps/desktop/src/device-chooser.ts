import type {
  DesktopWebViewDeviceChooserEvent,
  DesktopWebViewDeviceChooserResponse,
  DesktopWebViewDeviceItem,
  DesktopWebViewDeviceKind,
} from '@chatbot/shared-util-desktop';
import {
  webContents as electronWebContents,
  type BluetoothDevice,
  type HIDDevice,
  type SerialPort,
  type Session,
  type USBDevice,
  type WebContents,
  type WebFrameMain,
} from 'electron';

export const DEFAULT_DEVICE_CHOOSER_TIMEOUT_MS = 5 * 60_000;

export interface DeviceChooserGuestLookupResult {
  readonly tabKey: string;
  readonly url: string;
  readonly visible: boolean;
}

export interface DeviceChooserControllerDeps {
  readonly resolveGuestByWebContentsId: (
    webContentsId: number
  ) => DeviceChooserGuestLookupResult | null;
  readonly sendDeviceChooserEvent: (
    event: DesktopWebViewDeviceChooserEvent
  ) => void;
  readonly onChooserOpenChange?: (tabKey: string, open: boolean) => void;
  readonly webContentsFromFrame?: (
    frame: WebFrameMain
  ) => WebContents | undefined;
  readonly timeoutMs?: number;
}

interface PendingChooserEntry {
  readonly requestId: string;
  readonly tabKey: string;
  readonly ownerId: number;
  readonly pendingDevices: DesktopWebViewDeviceItem[];
  readonly settle: (deviceId: string | undefined, notifyClose: boolean) => void;
}

const hex4 = (value: number): string =>
  Math.max(0, Math.floor(value)).toString(16).padStart(4, '0');

function formatHidItem(device: HIDDevice): DesktopWebViewDeviceItem {
  const name = device.name?.trim() || 'Unknown HID device';
  return {
    id: device.deviceId,
    label: `${name} (${hex4(device.vendorId)}:${hex4(device.productId)})`,
  };
}

function formatUsbItem(device: USBDevice): DesktopWebViewDeviceItem {
  const name = device.productName?.trim() || 'Unknown USB device';
  return {
    id: device.deviceId,
    label: `${name} (${hex4(device.vendorId)}:${hex4(device.productId)})`,
  };
}

function formatSerialItem(port: SerialPort): DesktopWebViewDeviceItem {
  return {
    id: port.portId,
    label: port.displayName?.trim() || port.portName,
  };
}

function formatBluetoothItem(
  device: BluetoothDevice
): DesktopWebViewDeviceItem {
  const name = device.deviceName?.trim() || 'Bluetooth device';
  return {
    id: device.deviceId,
    label: `${name} (${device.deviceId})`,
  };
}

function normalizeOriginKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

export class DeviceChooserController {
  private readonly deps: DeviceChooserControllerDeps;
  private readonly configuredSessions = new WeakSet<Session>();
  private readonly activeByRequestId = new Map<string, PendingChooserEntry>();
  private readonly activeByOwnerId = new Map<number, PendingChooserEntry>();
  private readonly grantedDevices = new Set<string>();
  private readonly timeoutMs: number;
  private nextSeq = 1;

  constructor(deps: DeviceChooserControllerDeps) {
    this.deps = deps;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_DEVICE_CHOOSER_TIMEOUT_MS;
  }

  configureSession(targetSession: Session): () => void {
    if (this.configuredSessions.has(targetSession)) {
      return () => undefined;
    }
    this.configuredSessions.add(targetSession);

    const resolveOwnerFromFrame = (
      frame: WebFrameMain | undefined | null
    ): WebContents | undefined => {
      if (!frame) {
        return undefined;
      }
      if (this.deps.webContentsFromFrame) {
        return this.deps.webContentsFromFrame(frame);
      }
      try {
        return electronWebContents.fromFrame(frame) ?? undefined;
      } catch {
        return undefined;
      }
    };

    const onSelectHid = (
      event: Electron.Event,
      details: Electron.SelectHidDeviceDetails,
      callback: (deviceId?: string | null) => void
    ): void => {
      const owner = resolveOwnerFromFrame(details.frame);
      if (!owner) {
        return;
      }
      const guest = this.deps.resolveGuestByWebContentsId(owner.id);
      if (!guest) {
        return;
      }
      event.preventDefault();
      this.startRequest({
        targetSession,
        kind: 'hid',
        owner,
        tabKey: guest.tabKey,
        origin: details.frame?.origin || owner.getURL?.() || guest.url || '',
        initialDevices: (details.deviceList ?? []).map(formatHidItem),
        resolveOwnerFromFrame,
        respondToElectron: (deviceId) => callback(deviceId),
      });
    };

    const onSelectUsb = (
      event: Electron.Event,
      details: Electron.SelectUsbDeviceDetails,
      callback: (deviceId?: string) => void
    ): void => {
      const owner = resolveOwnerFromFrame(details.frame);
      if (!owner) {
        return;
      }
      const guest = this.deps.resolveGuestByWebContentsId(owner.id);
      if (!guest) {
        return;
      }
      event.preventDefault();
      this.startRequest({
        targetSession,
        kind: 'usb',
        owner,
        tabKey: guest.tabKey,
        origin: details.frame?.origin || owner.getURL?.() || guest.url || '',
        initialDevices: (details.deviceList ?? []).map(formatUsbItem),
        resolveOwnerFromFrame,
        respondToElectron: (deviceId) => callback(deviceId),
      });
    };

    const onSelectSerial = (
      event: Electron.Event,
      portList: SerialPort[],
      owner: WebContents,
      callback: (portId: string) => void
    ): void => {
      const guest = this.deps.resolveGuestByWebContentsId(owner.id);
      if (!guest) {
        return;
      }
      event.preventDefault();
      this.startRequest({
        targetSession,
        kind: 'serial',
        owner,
        tabKey: guest.tabKey,
        origin: owner.getURL?.() || guest.url || '',
        initialDevices: (portList ?? []).map(formatSerialItem),
        resolveOwnerFromFrame,
        respondToElectron: (deviceId) => callback(deviceId ?? ''),
      });
    };

    targetSession.on('select-hid-device', onSelectHid);
    targetSession.on('select-usb-device', onSelectUsb);
    targetSession.on('select-serial-port', onSelectSerial);

    return () => {
      targetSession.off('select-hid-device', onSelectHid);
      targetSession.off('select-usb-device', onSelectUsb);
      targetSession.off('select-serial-port', onSelectSerial);
      this.configuredSessions.delete(targetSession);
    };
  }

  attachGuestWebContents(wc: WebContents, tabKey: string): () => void {
    const onSelectBluetooth = (
      event: Electron.Event,
      devices: BluetoothDevice[],
      callback: (deviceId: string) => void
    ): void => {
      const guest = this.deps.resolveGuestByWebContentsId(wc.id);
      if (!guest) {
        return;
      }
      event.preventDefault();
      const formatted = (devices ?? []).map(formatBluetoothItem);
      const existing = this.activeByOwnerId.get(wc.id);
      if (existing && existing.requestId.startsWith('device-chooser-bt-')) {
        existing.pendingDevices.splice(
          0,
          existing.pendingDevices.length,
          ...formatted
        );
        this.deps.sendDeviceChooserEvent({
          type: 'update',
          requestId: existing.requestId,
          tabKey: existing.tabKey,
          kind: 'bluetooth',
          devices: [...existing.pendingDevices],
        });
        return;
      }

      this.startRequest({
        kind: 'bluetooth',
        owner: wc,
        tabKey,
        origin: wc.getURL?.() || guest.url || '',
        initialDevices: formatted,
        prefix: 'device-chooser-bt-',
        respondToElectron: (deviceId) => callback(deviceId ?? ''),
      });
    };

    wc.on('select-bluetooth-device', onSelectBluetooth);

    return () => {
      this.cancelForOwner(wc.id);
      if (wc.isDestroyed() || typeof wc.removeListener !== 'function') {
        return;
      }
      wc.removeListener('select-bluetooth-device', onSelectBluetooth);
    };
  }

  respond(response: DesktopWebViewDeviceChooserResponse): boolean {
    const entry = this.activeByRequestId.get(response.requestId);
    if (!entry) {
      return false;
    }
    const chosenId =
      typeof response.deviceId === 'string' && response.deviceId.trim()
        ? response.deviceId.trim()
        : undefined;
    if (
      chosenId !== undefined &&
      !entry.pendingDevices.some((device) => device.id === chosenId)
    ) {
      return false;
    }
    entry.settle(chosenId, true);
    return true;
  }

  hasDevicePermission(
    deviceType: 'hid' | 'usb' | 'serial',
    origin: string,
    deviceId: string
  ): boolean {
    const normalizedOrigin = normalizeOriginKey(origin);
    if (!normalizedOrigin || !deviceId) {
      return false;
    }
    return this.grantedDevices.has(`${deviceType}|${normalizedOrigin}|${deviceId}`);
  }

  cancelForOwner(webContentsId: number): void {
    this.activeByOwnerId.get(webContentsId)?.settle(undefined, true);
  }

  dispose(): void {
    for (const entry of [...this.activeByRequestId.values()]) {
      entry.settle(undefined, true);
    }
    this.activeByRequestId.clear();
    this.activeByOwnerId.clear();
    this.grantedDevices.clear();
  }

  private startRequest(options: {
    readonly targetSession?: Session;
    readonly kind: DesktopWebViewDeviceKind;
    readonly owner: WebContents;
    readonly tabKey: string;
    readonly origin: string;
    readonly initialDevices: readonly DesktopWebViewDeviceItem[];
    readonly prefix?: string;
    readonly resolveOwnerFromFrame?: (
      frame: WebFrameMain | undefined | null
    ) => WebContents | undefined;
    readonly respondToElectron: (deviceId: string | undefined) => void;
  }): void {
    const { owner, tabKey, kind, origin } = options;
    const guest = this.deps.resolveGuestByWebContentsId(owner.id);
    if (!guest || !guest.visible) {
      this.cancelForOwner(owner.id);
      options.respondToElectron(undefined);
      return;
    }

    this.cancelForOwner(owner.id);

    const requestId = `${options.prefix ?? 'device-chooser-'}${this.nextSeq++}`;
    const pendingDevices: DesktopWebViewDeviceItem[] = [
      ...options.initialDevices,
    ];
    let settled = false;
    let safetyTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeHotPlug: () => void = () => undefined;

    const onOwnerAbort = (): void => {
      settle(undefined, true);
    };

    const settle = (
      deviceId: string | undefined,
      notifyClose: boolean
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (safetyTimer !== undefined) {
        clearTimeout(safetyTimer);
        safetyTimer = undefined;
      }
      this.activeByRequestId.delete(requestId);
      if (this.activeByOwnerId.get(owner.id) === entry) {
        this.activeByOwnerId.delete(owner.id);
        this.deps.onChooserOpenChange?.(tabKey, false);
      }
      unsubscribeHotPlug();
      if (!owner.isDestroyed?.() && typeof owner.removeListener === 'function') {
        owner.removeListener('destroyed', onOwnerAbort);
        owner.removeListener('did-navigate', onOwnerAbort);
        owner.removeListener('render-process-gone', onOwnerAbort);
      }
      if (
        deviceId &&
        (kind === 'hid' || kind === 'usb' || kind === 'serial')
      ) {
        const normalizedOrigin = normalizeOriginKey(origin);
        if (normalizedOrigin) {
          this.grantedDevices.add(`${kind}|${normalizedOrigin}|${deviceId}`);
        }
      }
      if (notifyClose) {
        this.deps.sendDeviceChooserEvent({
          type: 'close',
          requestId,
          tabKey,
        });
      }
      options.respondToElectron(deviceId);
    };

    const entry: PendingChooserEntry = {
      requestId,
      tabKey,
      ownerId: owner.id,
      pendingDevices,
      settle,
    };

    this.activeByRequestId.set(requestId, entry);
    this.activeByOwnerId.set(owner.id, entry);
    this.deps.onChooserOpenChange?.(tabKey, true);

    if (typeof owner.on === 'function') {
      owner.on('destroyed', onOwnerAbort);
      owner.on('did-navigate', onOwnerAbort);
      owner.on('render-process-gone', onOwnerAbort);
    }

    if (options.targetSession) {
      unsubscribeHotPlug = this.subscribeHotPlug(
        options.targetSession,
        kind,
        owner.id,
        options.resolveOwnerFromFrame,
        (item, present) => {
          if (settled) {
            return;
          }
          const idx = pendingDevices.findIndex((d) => d.id === item.id);
          if (present) {
            if (idx >= 0) {
              pendingDevices[idx] = item;
            } else {
              pendingDevices.push(item);
            }
          } else if (idx >= 0) {
            pendingDevices.splice(idx, 1);
          }
          this.deps.sendDeviceChooserEvent({
            type: 'update',
            requestId,
            tabKey,
            kind,
            devices: [...pendingDevices],
          });
        }
      );
    }

    safetyTimer = setTimeout(() => {
      settle(undefined, true);
    }, this.timeoutMs);
    safetyTimer.unref?.();

    try {
      this.deps.sendDeviceChooserEvent({
        type: 'open',
        requestId,
        tabKey,
        kind,
        origin,
        devices: [...pendingDevices],
      });
    } catch {
      settle(undefined, false);
    }
  }

  private subscribeHotPlug(
    targetSession: Session,
    kind: DesktopWebViewDeviceKind,
    ownerId: number,
    resolveOwnerFromFrame:
      | ((frame: WebFrameMain | undefined | null) => WebContents | undefined)
      | undefined,
    onChange: (item: DesktopWebViewDeviceItem, present: boolean) => void
  ): () => void {
    if (kind === 'hid') {
      const makeHandler =
        (present: boolean) =>
        (_e: Electron.Event, details: Electron.HidDeviceAddedDetails) => {
          if (resolveOwnerFromFrame?.(details.frame)?.id === ownerId) {
            onChange(formatHidItem(details.device), present);
          }
        };
      const onAdded = makeHandler(true);
      const onRemoved = makeHandler(false);
      targetSession.on('hid-device-added', onAdded);
      targetSession.on('hid-device-removed', onRemoved);
      return () => {
        targetSession.off('hid-device-added', onAdded);
        targetSession.off('hid-device-removed', onRemoved);
      };
    }

    if (kind === 'usb') {
      const makeHandler =
        (present: boolean) =>
        (
          _e: Electron.Event,
          device: USBDevice,
          wc: WebContents
        ) => {
          if (wc?.id === ownerId) {
            onChange(formatUsbItem(device), present);
          }
        };
      const onAdded = makeHandler(true);
      const onRemoved = makeHandler(false);
      targetSession.on('usb-device-added', onAdded);
      targetSession.on('usb-device-removed', onRemoved);
      return () => {
        targetSession.off('usb-device-added', onAdded);
        targetSession.off('usb-device-removed', onRemoved);
      };
    }

    if (kind === 'serial') {
      const makeHandler =
        (present: boolean) =>
        (_e: Electron.Event, port: SerialPort, wc: WebContents) => {
          if (wc?.id === ownerId) {
            onChange(formatSerialItem(port), present);
          }
        };
      const onAdded = makeHandler(true);
      const onRemoved = makeHandler(false);
      targetSession.on('serial-port-added', onAdded);
      targetSession.on('serial-port-removed', onRemoved);
      return () => {
        targetSession.off('serial-port-added', onAdded);
        targetSession.off('serial-port-removed', onRemoved);
      };
    }

    return () => undefined;
  }
}
