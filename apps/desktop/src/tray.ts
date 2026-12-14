import { deflateSync } from 'node:zlib';
import type {
  ManagedDaemonRunState,
  ManagedDaemonStatus,
} from '@chatbot/shared-util-desktop';
import {
  Menu,
  Tray,
  nativeImage,
  type MenuItemConstructorOptions,
} from 'electron';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii');
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuffer, data]);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer]);
}

function sampleTrayGlyphAlpha(nx: number, ny: number): number {
  const cx = 0.5;
  const cy = 0.45;
  const rx = 0.37;
  const ry = 0.3;
  const dx = (nx - cx) / rx;
  const dy = (ny - cy) / ry;
  const dist = Math.hypot(dx, dy);

  const inBubble = dist <= 1.0;
  const inTail =
    nx >= 0.24 &&
    nx <= 0.44 &&
    ny >= 0.68 &&
    ny <= 0.88 &&
    ny <= 0.88 - (nx - 0.24) * 0.9;

  if (!inBubble && !inTail) {
    return 0;
  }

  // Carve three chat dots inside the bubble so the monochrome template reads clearly.
  const dotY = 0.45;
  const dotRadius = 0.068;
  const dotCenters = [0.34, 0.5, 0.66];
  for (const dotX of dotCenters) {
    if (Math.hypot(nx - dotX, ny - dotY) <= dotRadius) {
      return 0;
    }
  }

  return 255;
}

export function createTemplateTrayPngBuffer(size: number): Buffer {
  const dimension = Math.max(8, Math.round(size));
  const rowStride = dimension * 4 + 1;
  const raw = Buffer.alloc(rowStride * dimension);

  for (let y = 0; y < dimension; y += 1) {
    const rowOffset = y * rowStride;
    raw[rowOffset] = 0; // PNG filter type: None
    for (let x = 0; x < dimension; x += 1) {
      const alpha = sampleTrayGlyphAlpha(
        (x + 0.5) / dimension,
        (y + 0.5) / dimension
      );
      const pixelOffset = rowOffset + 1 + x * 4;
      raw[pixelOffset] = 0;
      raw[pixelOffset + 1] = 0;
      raw[pixelOffset + 2] = 0;
      raw[pixelOffset + 3] = alpha;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(dimension, 0);
  ihdr.writeUInt32BE(dimension, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw);

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function formatDaemonStateLabel(state: ManagedDaemonRunState): string {
  switch (state) {
    case 'running':
      return '运行中';
    case 'starting':
      return '启动中';
    case 'external':
      return '外部运行中';
    case 'stopped':
      return '未启动';
    case 'not_configured':
      return '未配置';
    case 'error':
      return '异常';
  }
}

export interface DesktopTrayState {
  readonly windowVisible: boolean;
  readonly badgeCount: number;
  readonly daemonStatus: ManagedDaemonStatus;
}

export interface DesktopTrayCallbacks {
  readonly onToggleWindow: () => void;
  readonly onStartDaemon: () => void;
  readonly onRestartDaemon: () => void;
  readonly onStopDaemon: () => void;
  readonly onQuit: () => void;
}

export interface DesktopTrayController {
  update(nextState: Partial<DesktopTrayState>): void;
  destroy(): void;
}

export function createDesktopTray(
  initialState: DesktopTrayState,
  callbacks: DesktopTrayCallbacks
): DesktopTrayController {
  const icon = nativeImage.createEmpty();
  icon.addRepresentation({
    scaleFactor: 1,
    width: 18,
    height: 18,
    buffer: createTemplateTrayPngBuffer(18),
  });
  icon.addRepresentation({
    scaleFactor: 2,
    width: 36,
    height: 36,
    buffer: createTemplateTrayPngBuffer(36),
  });
  if (process.platform === 'darwin') {
    icon.setTemplateImage(true);
  }

  const tray = new Tray(icon);
  tray.setToolTip('ChatBot');

  let state: DesktopTrayState = { ...initialState };

  const rebuildMenu = (): void => {
    if (tray.isDestroyed()) {
      return;
    }

    const daemonState = state.daemonStatus.state;
    const isRunningOrExternal =
      daemonState === 'running' || daemonState === 'external';
    const canStart =
      state.daemonStatus.binaryFound &&
      state.daemonStatus.configured &&
      (daemonState === 'stopped' || daemonState === 'error');
    const canStop = isRunningOrExternal || daemonState === 'starting';

    const template: MenuItemConstructorOptions[] = [
      {
        label: state.windowVisible ? '隐藏窗口' : '打开 ChatBot 窗口',
        click: () => callbacks.onToggleWindow(),
      },
    ];

    if (state.badgeCount > 0) {
      template.push({
        label: `未读消息：${state.badgeCount}`,
        enabled: false,
      });
    }

    template.push(
      { type: 'separator' },
      {
        label: `本机 Daemon：${formatDaemonStateLabel(daemonState)}`,
        enabled: false,
      },
      {
        label: '启动本机 Daemon',
        enabled: canStart,
        click: () => callbacks.onStartDaemon(),
      },
      {
        label: '重启本机 Daemon',
        enabled: isRunningOrExternal,
        click: () => callbacks.onRestartDaemon(),
      },
      {
        label: '停止本机 Daemon',
        enabled: canStop,
        click: () => callbacks.onStopDaemon(),
      },
      { type: 'separator' },
      {
        label: '退出 ChatBot',
        click: () => callbacks.onQuit(),
      }
    );

    tray.setContextMenu(Menu.buildFromTemplate(template));
    tray.setToolTip(
      state.badgeCount > 0 ? `ChatBot（${state.badgeCount} 条未读）` : 'ChatBot'
    );
  };

  tray.on('click', () => {
    callbacks.onToggleWindow();
  });

  rebuildMenu();

  return {
    update(nextState: Partial<DesktopTrayState>): void {
      state = {
        ...state,
        ...nextState,
      };
      rebuildMenu();
    },
    destroy(): void {
      if (!tray.isDestroyed()) {
        tray.destroy();
      }
    },
  };
}
