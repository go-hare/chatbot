import type { DesktopWebViewDeviceChooserEvent } from '@chatbot/shared-util-desktop';
import type { Session, WebContents, WebFrameMain } from 'electron';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { DeviceChooserController } from './device-chooser';

describe('DeviceChooserController', () => {
  it('handles USB chooser with hot-plug updates and returns selected deviceId', () => {
    const events: DesktopWebViewDeviceChooserEvent[] = [];
    const onChooserOpenChange = vi.fn();

    const sessionEmitter = new EventEmitter();
    const wcEmitter = new EventEmitter();
    const ownerWc = Object.assign(wcEmitter, {
      id: 77,
      getURL: () => 'https://hardware.example.test',
      isDestroyed: () => false,
    }) as unknown as WebContents;

    const controller = new DeviceChooserController({
      resolveGuestByWebContentsId: (id) =>
        id === 77
          ? {
              tabKey: 'grp:hw',
              url: 'https://hardware.example.test',
              visible: true,
            }
          : null,
      sendDeviceChooserEvent: (ev) => events.push(ev),
      onChooserOpenChange,
      webContentsFromFrame: () => ownerWc,
    });

    controller.configureSession(sessionEmitter as unknown as Session);
    controller.attachGuestWebContents(ownerWc, 'grp:hw');

    const callback = vi.fn();
    const selectEvent = { preventDefault: vi.fn() };
    sessionEmitter.emit(
      'select-usb-device',
      selectEvent,
      {
        deviceList: [
          {
            deviceId: 'usb-1',
            productName: 'Arduino Uno',
            vendorId: 0x2341,
            productId: 0x0043,
          },
        ],
        frame: { origin: 'https://hardware.example.test' } as WebFrameMain,
      },
      callback
    );

    expect(selectEvent.preventDefault).toHaveBeenCalled();
    expect(onChooserOpenChange).toHaveBeenCalledWith('grp:hw', true);
    expect(events[0]).toMatchObject({
      type: 'open',
      tabKey: 'grp:hw',
      kind: 'usb',
      devices: [{ id: 'usb-1', label: 'Arduino Uno (2341:0043)' }],
    });

    // Hot-plug USB device added
    sessionEmitter.emit(
      'usb-device-added',
      {},
      {
        deviceId: 'usb-2',
        productName: 'ESP32 Board',
        vendorId: 0x10c4,
        productId: 0xea60,
      },
      ownerWc
    );
    expect(events[1]).toMatchObject({
      type: 'update',
      devices: [
        { id: 'usb-1', label: 'Arduino Uno (2341:0043)' },
        { id: 'usb-2', label: 'ESP32 Board (10c4:ea60)' },
      ],
    });

    // Spoofed/unlisted deviceId is rejected without settling
    expect(
      controller.respond({
        requestId: events[0].requestId,
        deviceId: 'usb-spoofed-999',
      })
    ).toBe(false);
    expect(callback).not.toHaveBeenCalled();

    // User selects usb-2
    expect(
      controller.respond({
        requestId: events[0].requestId,
        deviceId: 'usb-2',
      })
    ).toBe(true);
    expect(callback).toHaveBeenCalledWith('usb-2');
    expect(onChooserOpenChange).toHaveBeenLastCalledWith('grp:hw', false);
    expect(
      controller.hasDevicePermission('usb', 'https://hardware.example.test', 'usb-2')
    ).toBe(true);
    expect(
      controller.hasDevicePermission('usb', 'https://hardware.example.test', 'usb-1')
    ).toBe(false);

    controller.dispose();
    expect(
      controller.hasDevicePermission('usb', 'https://hardware.example.test', 'usb-2')
    ).toBe(false);
  });

  it('handles per-webContents bluetooth device chooser updates and abort', () => {
    const events: DesktopWebViewDeviceChooserEvent[] = [];
    const wcEmitter = new EventEmitter();
    const ownerWc = Object.assign(wcEmitter, {
      id: 88,
      getURL: () => 'https://ble.example.test',
      isDestroyed: () => false,
    }) as unknown as WebContents;

    const controller = new DeviceChooserController({
      resolveGuestByWebContentsId: (id) =>
        id === 88
          ? {
              tabKey: 'grp:ble',
              url: 'https://ble.example.test',
              visible: true,
            }
          : null,
      sendDeviceChooserEvent: (ev) => events.push(ev),
    });

    controller.attachGuestWebContents(ownerWc, 'grp:ble');

    const callback = vi.fn();
    wcEmitter.emit(
      'select-bluetooth-device',
      { preventDefault: vi.fn() },
      [{ deviceId: 'AA:BB:CC:DD', deviceName: 'Heart Rate Sensor' }],
      callback
    );

    expect(events[0]).toMatchObject({
      type: 'open',
      kind: 'bluetooth',
      devices: [{ id: 'AA:BB:CC:DD', label: 'Heart Rate Sensor (AA:BB:CC:DD)' }],
    });

    // Navigating aborts chooser with empty deviceId
    wcEmitter.emit('did-navigate');
    expect(callback).toHaveBeenCalledWith('');
    expect(events[1].type).toBe('close');
  });
});
