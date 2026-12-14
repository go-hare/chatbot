import { createGetUrl } from 'fumadocs-core/source';

export const appName = 'ChatBot';
export const githubRepoUrl = 'https://github.com/go-hare/chatbot';
export const appTagline = '原生多 Agent 协作桌面工作台';
export const appDescription =
  '在同一个桌面工作台中连接人类同事与 Claude Code、Codex、Antigravity、OpenCode 等多位本地 Agent，并排完成群聊编排、网页接管、文档阅读与代码评审。';

export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';

export const desktopProtocol = 'chatbot';
export const webAppBaseUrl = (
  process.env.NEXT_PUBLIC_CHATBOT_WEB_URL || 'http://localhost:4200'
).replace(/\/+$/, '');
export const gatewayApiBaseUrl = (
  process.env.CHATBOT_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_CHATBOT_API_URL ||
  'http://127.0.0.1:7900'
).replace(/\/+$/, '');
export const macDownloadUrl = (
  process.env.NEXT_PUBLIC_MAC_DOWNLOAD_URL ||
  '/releases/ChatBot-latest-darwin-arm64.dmg'
).trim();
export const winDownloadUrl = (
  process.env.NEXT_PUBLIC_WIN_DOWNLOAD_URL ||
  '/releases/ChatBot-latest-win32-x64-Setup.exe'
).trim();

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, 'image.png'];

  return { segments, url: getImageUrl(segments, page.locale) };
}
