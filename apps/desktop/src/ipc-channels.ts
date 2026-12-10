export const IPC_CHANNELS = {
  GET_CAPABILITIES: 'desktop:get-capabilities',
  SHOW_NOTIFICATION: 'desktop:show-notification',
  SET_BADGE_COUNT: 'desktop:set-badge-count',
  COPY_TEXT: 'desktop:copy-text',
  OPEN_EXTERNAL: 'desktop:open-external',
  REQUEST_LOCAL_AGENT_CONSENT: 'desktop:request-local-agent-consent',
  WINDOW_STATE_CHANGED: 'desktop:window-state-changed',
  NOTIFICATION_CLICK: 'desktop:notification-click',

  WEBVIEW_SHOW: 'desktop:webview:show',
  WEBVIEW_SET_BOUNDS: 'desktop:webview:set-bounds',
  WEBVIEW_SET_VISIBLE: 'desktop:webview:set-visible',
  WEBVIEW_NAVIGATE: 'desktop:webview:navigate',
  WEBVIEW_GO_BACK: 'desktop:webview:go-back',
  WEBVIEW_GO_FORWARD: 'desktop:webview:go-forward',
  WEBVIEW_RELOAD: 'desktop:webview:reload',
  WEBVIEW_DESTROY: 'desktop:webview:destroy',
  WEBVIEW_STATE_CHANGED: 'desktop:webview:state-changed',

  DAEMON_GET_STATUS: 'desktop:daemon:get-status',
  DAEMON_CONFIGURE_AND_START: 'desktop:daemon:configure-and-start',
  DAEMON_START: 'desktop:daemon:start',
  DAEMON_STOP: 'desktop:daemon:stop',
  DAEMON_RESTART: 'desktop:daemon:restart',
  DAEMON_PROBE: 'desktop:daemon:probe',
  DAEMON_STATUS_CHANGED: 'desktop:daemon:status-changed',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
