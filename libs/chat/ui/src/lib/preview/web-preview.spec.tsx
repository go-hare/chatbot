import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WebPreview } from './web-preview';

describe('WebPreview', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders an isolated sandbox iframe without allow-same-origin', () => {
    const html = '<h1>Hello Preview</h1><script>console.log(1)</script>';
    render(<WebPreview html={html} title="演示页面" />);

    const iframe = screen.getByTitle('演示页面') as HTMLIFrameElement;
    expect(iframe.tagName).toBe('IFRAME');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('srcdoc')).toBe(html);
  });

  it('toggles between preview iframe and source code view', () => {
    const html = '<div class="demo">Canvas</div>';
    render(<WebPreview html={html} title="卡片示例" />);

    expect(screen.getByTitle('卡片示例')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '源码' }));
    expect(screen.queryByTitle('卡片示例')).toBeNull();
    expect(document.querySelector('[data-slot="shiki-code-block"]')).toBeTruthy();
    expect(screen.getByText(html)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    expect(screen.getByTitle('卡片示例')).toBeTruthy();
  });

  it('remounts iframe cleanly when clicking reload', () => {
    render(<WebPreview html="<p>Reloadable</p>" title="可刷新预览" />);

    const initialIframe = screen.getByTitle('可刷新预览');
    expect(initialIframe.getAttribute('data-reload-key')).toBe('0');

    fireEvent.click(screen.getByRole('button', { name: '刷新预览' }));

    const reloadedIframe = screen.getByTitle('可刷新预览');
    expect(reloadedIframe).not.toBe(initialIframe);
    expect(reloadedIframe.getAttribute('data-reload-key')).toBe('1');
  });

  it('wraps svg content in a centered responsive document', () => {
    render(
      <WebPreview
        html='<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>'
        title="图标"
        language="svg"
      />
    );

    const iframe = screen.getByTitle('图标');
    const srcDoc = iframe.getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain('<!doctype html>');
    expect(srcDoc).toContain('<circle cx="5" cy="5" r="4" />');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('switches desktop, tablet, and mobile viewports in preview mode while keeping strict sandbox', () => {
    render(<WebPreview html="<div>Responsive</div>" title="响应式预览" />);

    const viewportFrame = document.querySelector(
      '[data-slot="web-preview-viewport"]'
    ) as HTMLElement;
    expect(viewportFrame.getAttribute('data-viewport')).toBe('desktop');
    expect(viewportFrame.style.width).toBe('100%');

    fireEvent.click(screen.getByRole('button', { name: '平板' }));
    expect(viewportFrame.getAttribute('data-viewport')).toBe('tablet');
    expect(viewportFrame.style.width).toBe('768px');

    fireEvent.click(screen.getByRole('button', { name: '手机' }));
    expect(viewportFrame.getAttribute('data-viewport')).toBe('mobile');
    expect(viewportFrame.style.width).toBe('390px');

    const iframe = screen.getByTitle('响应式预览');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
  });
});
