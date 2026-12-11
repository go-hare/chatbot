import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MessageAttachment } from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentCards } from './attachment-cards';
import { FileAttachmentCard } from './file-attachment-card';
import { PreviewProvider } from './preview';

const PDF_ATTACHMENT: MessageAttachment = {
  id: 'att-pdf',
  name: 'protocol-v2.pdf',
  mimeType: 'application/pdf',
  size: 20480,
  url: 'data:application/pdf;base64,JVBERi0xLjQK',
};

const MD_ATTACHMENT: MessageAttachment = {
  id: 'att-md',
  name: 'gateway-spec.md',
  mimeType: 'text/markdown',
  size: 18600,
  url: 'data:text/markdown;charset=utf-8,%23%20Spec',
};

const JSON_ATTACHMENT: MessageAttachment = {
  id: 'att-json',
  name: 'tokens.json',
  mimeType: 'application/json',
  size: 4280,
  url: 'data:application/json;charset=utf-8,%7B%7D',
};

const UNKNOWN_ATTACHMENT: MessageAttachment = {
  id: 'att-bin',
  name: 'archive.custom',
  mimeType: 'application/octet-stream',
  size: 512,
  url: '',
};

const IMG_ONE: MessageAttachment = {
  id: 'att-img-1',
  name: 'mascot-idle.webp',
  mimeType: 'image/webp',
  size: 48200,
  url: '/agents/crosspet/gemini/idle.webp',
};

const IMG_TWO: MessageAttachment = {
  id: 'att-img-2',
  name: 'mascot-avatar.webp',
  mimeType: 'image/webp',
  size: 32400,
  url: '/agents/crosspet/claude/avatar.webp',
};

const IMG_THREE: MessageAttachment = {
  id: 'att-img-3',
  name: 'mascot-codex.webp',
  mimeType: 'image/webp',
  size: 29100,
  url: '/agents/crosspet/gpt/avatar.webp',
};

describe('FileAttachmentCard and AttachmentCards', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders ChatBot colored extension badges and triggers file downloads in message mode', () => {
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const { container } = render(
      <div>
        <FileAttachmentCard attachment={PDF_ATTACHMENT} />
        <FileAttachmentCard attachment={MD_ATTACHMENT} />
        <FileAttachmentCard attachment={JSON_ATTACHMENT} />
        <FileAttachmentCard attachment={UNKNOWN_ATTACHMENT} />
      </div>
    );

    const pdfBadge = container.querySelector('[data-file-ext-badge="PDF"]');
    const mdBadge = container.querySelector('[data-file-ext-badge="MD"]');
    const jsonBadge = container.querySelector('[data-file-ext-badge="JSON"]');
    const fallbackBadge = container.querySelector(
      '[data-file-ext-badge="CUST"]'
    );

    expect(pdfBadge?.getAttribute('style')).toContain('rgb(229, 72, 77)');
    expect(mdBadge?.getAttribute('style')).toContain('rgb(59, 130, 246)');
    expect(jsonBadge?.getAttribute('style')).toContain('rgb(109, 91, 208)');
    expect(fallbackBadge?.getAttribute('style')).toContain(
      'rgb(110, 110, 115)'
    );

    expect(screen.getByText('protocol-v2.pdf')).toBeTruthy();
    expect(screen.getByText('20.0 KB')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '下载 protocol-v2.pdf' }));
    expect(clickSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('gateway-spec.md'));
    expect(clickSpy).toHaveBeenCalledTimes(2);

    const disabledBtn = screen.getByRole('button', {
      name: '下载 archive.custom',
    }) as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);
  });

  it('renders message image grids, opens ImageLightbox with zoom and keyboard navigation, and closes on Escape', () => {
    const { container, rerender } = render(
      <AttachmentCards
        variant="message"
        attachments={[IMG_ONE, IMG_TWO, MD_ATTACHMENT]}
      />
    );

    // 2 images use 2-column grid
    expect(container.querySelector('.grid-cols-2')).toBeTruthy();
    expect(screen.getByText('gateway-spec.md')).toBeTruthy();

    // Clicking first image opens ImageLightbox portal in document.body
    fireEvent.click(
      screen.getByRole('button', { name: '预览图片 mascot-idle.webp' })
    );

    const dialog = screen.getByRole('dialog', { name: '图片预览' });
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.textContent).toContain('mascot-idle.webp');
    expect(dialog.textContent).toContain('1 / 2');

    // Toggle zoom between 1 and 1.75
    const previewImg = dialog.querySelector('img') as HTMLImageElement;
    expect(previewImg.style.transform).toBe('scale(1)');

    fireEvent.click(screen.getByRole('button', { name: '放大' }));
    expect(previewImg.style.transform).toBe('scale(1.75)');
    expect(screen.getByRole('button', { name: '还原' })).toBeTruthy();

    // Navigate to next image via button -> resets zoom and advances counter
    fireEvent.click(screen.getByRole('button', { name: '下一张' }));
    expect(dialog.textContent).toContain('mascot-avatar.webp');
    expect(dialog.textContent).toContain('2 / 2');
    expect(previewImg.style.transform).toBe('scale(1)');

    // Navigate back via ArrowLeft key
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(dialog.textContent).toContain('mascot-idle.webp');
    expect(dialog.textContent).toContain('1 / 2');

    // Escape closes the lightbox
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull();

    // 3 images use 3-column grid
    rerender(
      <AttachmentCards
        variant="message"
        attachments={[IMG_ONE, IMG_TWO, IMG_THREE]}
      />
    );
    expect(container.querySelector('.grid-cols-3')).toBeTruthy();
  });

  it('renders composer thumbnails and file cards with preview lightbox and remove actions', () => {
    const onRemove = vi.fn();

    render(
      <AttachmentCards
        variant="composer"
        attachments={[IMG_ONE, PDF_ATTACHMENT]}
        onRemove={onRemove}
      />
    );

    // Clicking composer image thumbnail opens lightbox to inspect before sending
    fireEvent.click(
      screen.getByRole('button', { name: '预览图片 mascot-idle.webp' })
    );
    expect(screen.getByRole('dialog', { name: '图片预览' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }));
    expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull();

    // Removing image thumbnail calls onRemove without re-opening lightbox
    fireEvent.click(
      screen.getByRole('button', { name: '移除附件 mascot-idle.webp' })
    );
    expect(onRemove).toHaveBeenCalledWith('att-img-1');
    expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull();

    // Removing file card calls onRemove
    fireEvent.click(
      screen.getByRole('button', { name: '移除附件 protocol-v2.pdf' })
    );
    expect(onRemove).toHaveBeenCalledWith('att-pdf');
  });

  it('opens FileAttachmentCard and ImageLightbox items in PreviewProvider when mounted inside a preview host', () => {
    const openPreview = vi.fn();
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    render(
      <PreviewProvider activeItem={null} openPreview={openPreview}>
        <AttachmentCards
          variant="message"
          attachments={[IMG_ONE, MD_ATTACHMENT]}
        />
      </PreviewProvider>
    );

    // Clicking the file card body opens preview with kind: 'file' instead of downloading
    fireEvent.click(screen.getByText('gateway-spec.md'));
    expect(openPreview).toHaveBeenCalledWith({
      kind: 'file',
      id: MD_ATTACHMENT.id,
      title: MD_ATTACHMENT.name,
      url: MD_ATTACHMENT.url,
      mimeType: MD_ATTACHMENT.mimeType,
      size: MD_ATTACHMENT.size,
      width: undefined,
      height: undefined,
    });
    expect(clickSpy).not.toHaveBeenCalled();

    // Clicking the dedicated download button still downloads without reopening preview
    fireEvent.click(
      screen.getByRole('button', { name: '下载 gateway-spec.md' })
    );
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(openPreview).toHaveBeenCalledTimes(1);

    // Opening image lightbox and clicking 在侧栏查看 opens preview and closes lightbox
    fireEvent.click(
      screen.getByRole('button', { name: '预览图片 mascot-idle.webp' })
    );
    expect(screen.getByRole('dialog', { name: '图片预览' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '在侧栏查看' }));
    expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull();
    expect(openPreview).toHaveBeenCalledWith({
      kind: 'file',
      id: IMG_ONE.id,
      title: IMG_ONE.name,
      url: IMG_ONE.url,
      mimeType: IMG_ONE.mimeType,
      size: IMG_ONE.size,
      width: undefined,
      height: undefined,
    });
  });
});
