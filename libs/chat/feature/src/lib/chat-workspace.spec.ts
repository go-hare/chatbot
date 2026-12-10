import { describe, expect, it } from 'vitest';
import {
  formatPreviewTabReferenceText,
  formatQuotedComposerText,
} from './chat-workspace';

describe('formatQuotedComposerText', () => {
  it('formats a single-line quote with source URL for an empty composer', () => {
    const result = formatQuotedComposerText('', {
      text: 'WebContentsView replaces BrowserView in Electron 30+.',
      url: 'https://www.electronjs.org/docs/latest',
      nonce: 1,
    });

    expect(result).toBe(
      '> 来源：https://www.electronjs.org/docs/latest\n> WebContentsView replaces BrowserView in Electron 30+.\n\n'
    );
  });

  it('formats multi-line text without source URL and preserves line breaks', () => {
    const result = formatQuotedComposerText('   ', {
      text: '第一行内容\r\n第二行内容',
      nonce: 2,
    });

    expect(result).toBe('> 第一行内容\n> 第二行内容\n\n');
  });

  it('appends cleanly after existing composer text', () => {
    const result = formatQuotedComposerText('请大家评审一下这段规格：   ', {
      text: '所有标签在关闭侧栏时保持保活。',
      url: 'https://docs.example.com/spec',
      nonce: 3,
    });

    expect(result).toBe(
      '请大家评审一下这段规格：\n\n> 来源：https://docs.example.com/spec\n> 所有标签在关闭侧栏时保持保活。\n\n'
    );
  });

  it('returns existing text unchanged when quote text is blank', () => {
    const result = formatQuotedComposerText('已有输入', {
      text: '   \n  ',
      url: 'https://docs.example.com',
      nonce: 4,
    });

    expect(result).toBe('已有输入');
  });
});

describe('formatPreviewTabReferenceText', () => {
  it('formats a webview tab with URL as a Markdown link reference', () => {
    expect(
      formatPreviewTabReferenceText('', {
        tabId: 'tab-web-1',
        kind: 'webview',
        title: 'Electron Docs',
        url: 'https://www.electronjs.org/docs',
      })
    ).toBe('[Electron Docs](https://www.electronjs.org/docs) ');
  });

  it('formats non-webview file/code tabs as inline code tokens without triggering @mentions', () => {
    expect(
      formatPreviewTabReferenceText('请检查一下', {
        tabId: 'tab-file-1',
        kind: 'file',
        title: 'cloudwego-gateway-spec.md',
        url: 'https://cdn.example.test/spec.md',
      })
    ).toBe('请检查一下 `cloudwego-gateway-spec.md` ');
  });
});
