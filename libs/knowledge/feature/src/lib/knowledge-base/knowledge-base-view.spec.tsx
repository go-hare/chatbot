import { useState } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSender,
  ChatGroup,
  HumanSender,
  KnowledgeFile,
  PreviewItem,
} from '@chatbot/shared-util-domain';
import { KnowledgeBaseView } from './knowledge-base-view';

const SELF_USER: HumanSender = {
  kind: 'human',
  id: 'human-self',
  name: '林深',
  isSelf: true,
};

const AGENT_CLAUDE: AgentSender = {
  kind: 'agent',
  id: 'agent-claude',
  name: 'Claude 架构师',
  platform: 'claude',
  badge: 'Claude',
  wakeState: 'online',
};

const AGENT_CODEX: AgentSender = {
  kind: 'agent',
  id: 'agent-codex',
  name: 'Codex 工程师',
  platform: 'codex',
  badge: 'Codex',
  wakeState: 'online',
};

const SEEDED_ARCH_FILES: readonly KnowledgeFile[] = [
  {
    id: 'kb-arch-1',
    groupId: 'grp-arch',
    name: 'chatbot-tokens-v1.json',
    bytes: 4301,
    mimeType: 'application/json',
    uploadedBy: SELF_USER,
    uploadedAt: '2026-12-09T09:38:00.000Z',
    url: 'data:application/json;charset=utf-8,%7B%22surface%22%3A%22%23f5f5f7%22%2C%22ink%22%3A%22%23000000db%22%7D',
  },
  {
    id: 'kb-arch-2',
    groupId: 'grp-arch',
    name: 'cloudwego-gateway-spec.md',
    bytes: 19046,
    mimeType: 'text/markdown',
    uploadedBy: AGENT_CLAUDE,
    uploadedAt: '2026-12-09T09:15:00.000Z',
    url: 'data:text/markdown;charset=utf-8,%23%20CloudWeGo%20Gateway%20Spec%0A%0AGateway%20routing%20and%20streaming%20protocol.%0A',
  },
  {
    id: 'kb-arch-3',
    groupId: 'grp-arch',
    name: 'multi-agent-protocol-v2.pdf',
    bytes: 1488978,
    mimeType: 'application/pdf',
    uploadedBy: AGENT_CODEX,
    uploadedAt: '2026-12-08T18:20:00.000Z',
    url: 'data:application/pdf;base64,JVBERi0xLjQK',
  },
];

const ARCH_GROUP: ChatGroup = {
  id: 'grp-arch',
  name: '产品设计与架构评审',
  topic: '多 Agent 群聊边界与流式事件协议',
  unreadCount: 0,
  lastSeq: 5,
  readSeq: 5,
  members: [SELF_USER, AGENT_CLAUDE, AGENT_CODEX],
  updatedAt: '2026-12-09T09:45:00.000Z',
};

const EMPTY_GROUP: ChatGroup = {
  id: 'grp-workbench',
  name: 'Claude',
  topic: '1 对 1 协作工作台',
  unreadCount: 0,
  lastSeq: 2,
  readSeq: 2,
  members: [SELF_USER, AGENT_CLAUDE],
  updatedAt: '2026-12-09T09:28:00.000Z',
};

function KnowledgeBaseHarness({
  group,
  initialFiles,
}: {
  readonly group: ChatGroup;
  readonly initialFiles: readonly KnowledgeFile[];
}) {
  const [files, setFiles] = useState<readonly KnowledgeFile[]>(initialFiles);

  const handleUploadFiles = (incoming: FileList | readonly File[]) => {
    const nextEntries: KnowledgeFile[] = Array.from(incoming).map(
      (file, index) => ({
        id: `kb-test-${index}-${file.name}`,
        groupId: group.id,
        name: file.name,
        bytes: file.size,
        mimeType: file.type || 'application/octet-stream',
        uploadedBy: SELF_USER,
        uploadedAt: '2026-12-09T10:00:00.000Z',
      })
    );
    setFiles((prev) => [...nextEntries, ...prev]);
  };

  const handleDeleteFile = (fileId: string) => {
    setFiles((prev) => prev.filter((item) => item.id !== fileId));
  };

  return (
    <KnowledgeBaseView
      group={group}
      files={files}
      onUploadFiles={handleUploadFiles}
      onDeleteFile={handleDeleteFile}
    />
  );
}

describe('KnowledgeBaseView', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem('chatbot:knowledge-layout');
  });

  it('renders populated file count, usage bar, file rows, supports uploading a file, and removes a row after delete confirmation', async () => {
    render(
      <KnowledgeBaseHarness group={ARCH_GROUP} initialFiles={SEEDED_ARCH_FILES} />
    );

    expect(screen.getByText('3 个文件')).toBeTruthy();
    expect(screen.getByText('1.44 MB')).toBeTruthy();
    expect(screen.getByText(/\/ 50 MB/)).toBeTruthy();
    expect(
      screen.getByRole('progressbar', { name: '知识库已用空间' })
    ).toBeTruthy();

    expect(screen.getByText('chatbot-tokens-v1.json')).toBeTruthy();
    expect(screen.getByText('cloudwego-gateway-spec.md')).toBeTruthy();
    expect(screen.getByText('multi-agent-protocol-v2.pdf')).toBeTruthy();
    expect(screen.getByText('JSON')).toBeTruthy();
    expect(screen.getByText('MD')).toBeTruthy();
    expect(screen.getByText('PDF')).toBeTruthy();

    const fileInput = screen.getByLabelText('上传知识库文件') as HTMLInputElement;
    const uploadedFile = new File(['hello world'], 'release-checklist.csv', {
      type: 'text/csv',
    });
    fireEvent.change(fileInput, { target: { files: [uploadedFile] } });

    expect(screen.getByText('4 个文件')).toBeTruthy();
    expect(screen.getByText('release-checklist.csv')).toBeTruthy();
    expect(screen.getByText('CSV')).toBeTruthy();

    const moreButton = screen.getByRole('button', {
      name: '更多操作 release-checklist.csv',
    });
    fireEvent.click(moreButton);

    const deleteMenuItem = await screen.findByText('删除');
    fireEvent.click(deleteMenuItem);

    const confirmHeading = await screen.findByRole('heading', {
      name: '删除文件',
    });
    expect(confirmHeading).toBeTruthy();
    expect(screen.getByText(/确定删除「/)).toBeTruthy();

    const confirmDeleteButton = screen.getByRole('button', { name: '删除' });
    fireEvent.click(confirmDeleteButton);

    await waitFor(() => {
      expect(screen.queryByText('release-checklist.csv')).toBeNull();
    });
    expect(screen.getByText('3 个文件')).toBeTruthy();
  });

  it('renders the empty state with copy and upload CTA when a group has no files', () => {
    render(<KnowledgeBaseHarness group={EMPTY_GROUP} initialFiles={[]} />);

    expect(
      screen.getByRole('heading', { name: '这里还没有资料' })
    ).toBeTruthy();
    expect(
      screen.getByText(
        '把文档、规范或素材放进群知识库，群里的 Agent 随时都能直接读取参考。'
      )
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: '上传文件' })).toBeTruthy();

    const fileInput = screen.getByLabelText('上传知识库文件') as HTMLInputElement;
    const firstFile = new File(['# Notes'], 'architecture-notes.md', {
      type: 'text/markdown',
    });
    fireEvent.change(fileInput, { target: { files: [firstFile] } });

    expect(screen.queryByText('这里还没有资料')).toBeNull();
    expect(screen.getByText('1 个文件')).toBeTruthy();
    expect(screen.getByText('architecture-notes.md')).toBeTruthy();
  });

  it('highlights the quota bar in amber when usage reaches 90% or above', () => {
    const nearLimitFile: KnowledgeFile = {
      id: 'kb-large-1',
      groupId: ARCH_GROUP.id,
      name: 'dataset-archive.xlsx',
      bytes: 46 * 1024 * 1024,
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      uploadedBy: SELF_USER,
      uploadedAt: '2026-12-09T09:00:00.000Z',
    };

    const { container } = render(
      <KnowledgeBaseHarness group={ARCH_GROUP} initialFiles={[nearLimitFile]} />
    );

    expect(screen.getAllByText('46 MB')).toHaveLength(2);
    expect(screen.getByText('XLS')).toBeTruthy();
    const usedContainer = container.querySelector('.kb-used');
    expect(usedContainer?.className).toContain('text-status-warn-ink');
    const barFill = container.querySelector('.kb-bar > div');
    expect(barFill?.className).toContain('bg-status-warn');
  });

  it('invokes onPreviewFile with a file PreviewItem when clicking a file row or its preview button', () => {
    const onPreviewFile = vi.fn<(item: PreviewItem) => void>();

    render(
      <KnowledgeBaseView
        group={ARCH_GROUP}
        files={SEEDED_ARCH_FILES}
        onPreviewFile={onPreviewFile}
      />
    );

    fireEvent.click(screen.getByText('cloudwego-gateway-spec.md'));
    expect(onPreviewFile).toHaveBeenCalledWith({
      kind: 'file',
      id: 'kb-arch-2',
      title: 'cloudwego-gateway-spec.md',
      url: SEEDED_ARCH_FILES[1]?.url,
      mimeType: 'text/markdown',
      size: 19046,
    });

    fireEvent.click(
      screen.getByRole('button', { name: '预览 chatbot-tokens-v1.json' })
    );
    expect(onPreviewFile).toHaveBeenCalledWith({
      kind: 'file',
      id: 'kb-arch-1',
      title: 'chatbot-tokens-v1.json',
      url: SEEDED_ARCH_FILES[0]?.url,
      mimeType: 'application/json',
      size: 4301,
    });
  });

  it('pins KnowledgeHeader above a scrollable body, handles delete failures, and clears uploadNotice on group switch', async () => {
    const onDeleteFile = vi
      .fn<(fileId: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('删除资料失败：网络中断'));

    const { container, rerender } = render(
      <KnowledgeBaseView
        group={ARCH_GROUP}
        files={SEEDED_ARCH_FILES}
        onDeleteFile={onDeleteFile}
      />
    );

    const root = container.querySelector(`[data-kb-group="${ARCH_GROUP.id}"]`);
    expect(root).toHaveClass('h-full', 'overflow-hidden');
    expect(root?.querySelector('.kb-head')?.parentElement).toHaveClass('flex-none');
    expect(root?.querySelector('.min-h-0.flex-1.overflow-y-auto')).not.toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '更多操作 chatbot-tokens-v1.json' })
    );
    fireEvent.click(await screen.findByText('删除'));
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('删除资料失败：网络中断');
    });

    // Switching group clears stale uploadNotice
    rerender(
      <KnowledgeBaseView
        group={EMPTY_GROUP}
        files={[]}
        onDeleteFile={onDeleteFile}
      />
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('defaults to tiled grid view, renders image thumbnails with fallback and FileTypeBadge for non-images', () => {
    const imageFile: KnowledgeFile = {
      id: 'kb-arch-img',
      groupId: ARCH_GROUP.id,
      name: 'architecture-diagram.png',
      bytes: 128000,
      mimeType: 'image/png',
      uploadedBy: SELF_USER,
      uploadedAt: '2026-12-09T09:40:00.000Z',
      url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    };

    const { container } = render(
      <KnowledgeBaseView
        group={ARCH_GROUP}
        files={[imageFile, ...SEEDED_ARCH_FILES]}
      />
    );

    expect(container.querySelector('[data-kb-layout="grid"]')).not.toBeNull();
    expect(container.querySelector('[data-kb-layout="list"]')).toBeNull();
    expect(container.querySelectorAll('[data-kb-card]')).toHaveLength(4);

    const gridButton = screen.getByRole('button', { name: '平铺视图' });
    const listButton = screen.getByRole('button', { name: '列表视图' });
    expect(gridButton).toHaveAttribute('aria-pressed', 'true');
    expect(listButton).toHaveAttribute('aria-pressed', 'false');

    const img = screen.getByRole('img', { name: 'architecture-diagram.png' });
    expect(img).toHaveAttribute('src', imageFile.url);
    expect(screen.getByText('JSON')).toBeTruthy();
    expect(screen.getByText('MD')).toBeTruthy();
    expect(screen.getByText('PDF')).toBeTruthy();

    fireEvent.error(img);
    expect(
      screen.queryByRole('img', { name: 'architecture-diagram.png' })
    ).toBeNull();
    expect(screen.getByText('IMG')).toBeTruthy();
  });

  it('switches between list and grid views and persists the selection in localStorage', () => {
    const { container, unmount } = render(
      <KnowledgeBaseView group={ARCH_GROUP} files={SEEDED_ARCH_FILES} />
    );

    const gridButton = screen.getByRole('button', { name: '平铺视图' });
    const listButton = screen.getByRole('button', { name: '列表视图' });

    fireEvent.click(listButton);
    expect(container.querySelector('[data-kb-layout="list"]')).not.toBeNull();
    expect(container.querySelector('[data-kb-layout="grid"]')).toBeNull();
    expect(listButton).toHaveAttribute('aria-pressed', 'true');
    expect(gridButton).toHaveAttribute('aria-pressed', 'false');
    expect(window.localStorage.getItem('chatbot:knowledge-layout')).toBe('list');

    unmount();

    const remounted = render(
      <KnowledgeBaseView group={ARCH_GROUP} files={SEEDED_ARCH_FILES} />
    );
    expect(
      remounted.container.querySelector('[data-kb-layout="list"]')
    ).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '平铺视图' }));
    expect(
      remounted.container.querySelector('[data-kb-layout="grid"]')
    ).not.toBeNull();
    expect(
      remounted.container.querySelector('[data-kb-layout="list"]')
    ).toBeNull();
    expect(window.localStorage.getItem('chatbot:knowledge-layout')).toBe('grid');
  });

  it('disables download button with clear title and avoids fake Blob downloads when file.url is missing', () => {
    const noUrlFile: KnowledgeFile = {
      id: 'kb-no-url',
      groupId: ARCH_GROUP.id,
      name: 'pending-sync.pdf',
      bytes: 1024,
      mimeType: 'application/pdf',
      uploadedBy: SELF_USER,
      uploadedAt: '2026-12-09T09:40:00.000Z',
    };
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL');

    try {
      render(<KnowledgeBaseView group={ARCH_GROUP} files={[noUrlFile]} />);

      // Grid card download button is disabled
      const gridDownloadBtn = screen.getByRole('button', {
        name: '下载 pending-sync.pdf',
      }) as HTMLButtonElement;
      expect(gridDownloadBtn.disabled).toBe(true);
      expect(gridDownloadBtn).toHaveAttribute('aria-disabled', 'true');
      expect(gridDownloadBtn).toHaveAttribute('title', '文件暂无可下载地址');

      fireEvent.click(gridDownloadBtn);
      expect(createObjectUrlSpy).not.toHaveBeenCalled();

      // Switch to list view and verify row download button is also disabled
      fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
      const rowDownloadBtn = screen.getByRole('button', {
        name: '下载 pending-sync.pdf',
      }) as HTMLButtonElement;
      expect(rowDownloadBtn.disabled).toBe(true);
      expect(rowDownloadBtn).toHaveAttribute('aria-disabled', 'true');
      expect(rowDownloadBtn).toHaveAttribute('title', '文件暂无可下载地址');

      fireEvent.click(rowDownloadBtn);
      expect(createObjectUrlSpy).not.toHaveBeenCalled();
    } finally {
      createObjectUrlSpy.mockRestore();
    }
  });
});
