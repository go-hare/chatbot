import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AGENT_CLAUDE,
  AGENT_CODEX,
  INITIAL_KNOWLEDGE_FILES_BY_GROUP,
  SELF_USER,
} from '@chatbot/shared-api-client';
import type { ChatGroup, KnowledgeFile } from '@chatbot/shared-domain';
import { KnowledgeBaseView } from './knowledge-base-view';

if (typeof window !== 'undefined' && !window.ResizeObserver) {
  window.ResizeObserver = class ResizeObserverStub {
    observe() {
      /* jsdom stub */
    }
    unobserve() {
      /* jsdom stub */
    }
    disconnect() {
      /* jsdom stub */
    }
  };
}

if (typeof globalThis.CSS === 'undefined') {
  Object.defineProperty(globalThis, 'CSS', {
    value: {
      escape: (value: string) => value.replace(/([^\w-])/g, '\\$1'),
    },
    configurable: true,
  });
}

if (
  typeof Element !== 'undefined' &&
  typeof Element.prototype.getAnimations !== 'function'
) {
  Element.prototype.getAnimations = () => [];
}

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
  });

  it('renders populated file count, usage bar, file rows, supports uploading a file, and removes a row after delete confirmation', async () => {
    const seededFiles = INITIAL_KNOWLEDGE_FILES_BY_GROUP['grp-arch'] ?? [];

    render(
      <KnowledgeBaseHarness group={ARCH_GROUP} initialFiles={seededFiles} />
    );

    expect(screen.getByText('3 个文件')).toBeTruthy();
    expect(screen.getByText('1.44 MB')).toBeTruthy();
    expect(screen.getByText(/\/ 50 MB/)).toBeTruthy();
    expect(
      screen.getByRole('progressbar', { name: '知识库已用空间' })
    ).toBeTruthy();

    expect(screen.getByText('pachat-tokens-v1.json')).toBeTruthy();
    expect(screen.getByText('cloudwego-gateway-spec.md')).toBeTruthy();
    expect(screen.getByText('multi-agent-protocol-v2.pdf')).toBeTruthy();
    expect(screen.getByText('JSON')).toBeTruthy();
    expect(screen.getByText('MD')).toBeTruthy();
    expect(screen.getByText('PDF')).toBeTruthy();

    // Upload a new file via the hidden file input
    const fileInput = screen.getByLabelText('上传知识库文件') as HTMLInputElement;
    const uploadedFile = new File(['hello world'], 'release-checklist.csv', {
      type: 'text/csv',
    });
    fireEvent.change(fileInput, { target: { files: [uploadedFile] } });

    expect(screen.getByText('4 个文件')).toBeTruthy();
    expect(screen.getByText('release-checklist.csv')).toBeTruthy();
    expect(screen.getByText('CSV')).toBeTruthy();

    // Open row dropdown menu -> click 删除 -> confirm in modal -> row removed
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

    // Uploading transitions cleanly from empty state to populated file list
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
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      uploadedBy: SELF_USER,
      uploadedAt: '2026-12-09T09:00:00.000Z',
    };

    const { container } = render(
      <KnowledgeBaseHarness group={ARCH_GROUP} initialFiles={[nearLimitFile]} />
    );

    expect(screen.getAllByText('46 MB')).toHaveLength(2);
    expect(screen.getByText('XLS')).toBeTruthy();
    const usedContainer = container.querySelector('.kb-used');
    expect(usedContainer?.className).toContain('text-[#b26a00]');
    const barFill = container.querySelector('.kb-bar > div');
    expect(barFill?.className).toContain('bg-[#e8890c]');
  });
});
