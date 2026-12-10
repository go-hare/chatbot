import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  FileTreeChangeNode,
  MessageContentPart,
} from '@chatbot/shared-util-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FileTree,
  buildGroupedFileTree,
  extractTouchedFilesFromParts,
} from './file-tree';

const SAMPLE_FILES: readonly FileTreeChangeNode[] = [
  {
    path: 'libs/chat/ui/src/lib/preview/file-tree.tsx',
    additions: 120,
    deletions: 4,
    status: 'added',
  },
  {
    path: 'libs/chat/ui/src/lib/preview/web-preview.tsx',
    additions: 45,
    deletions: 12,
    status: 'modified',
  },
  {
    path: 'README.md',
    additions: 3,
    deletions: 1,
    status: 'modified',
  },
  {
    path: 'libs/shared/util-domain/src/lib/legacy.ts',
    additions: 0,
    deletions: 28,
    status: 'deleted',
  },
];

describe('FileTree', () => {
  afterEach(() => {
    cleanup();
  });

  it('groups flat paths into sorted folder sections and computes net diff totals', () => {
    const grouped = buildGroupedFileTree(SAMPLE_FILES);

    expect(grouped.totalFiles).toBe(4);
    expect(grouped.totalAdditions).toBe(168);
    expect(grouped.totalDeletions).toBe(45);
    expect(grouped.folders.map((f) => f.folder)).toEqual([
      '.',
      'libs/chat/ui/src/lib/preview',
      'libs/shared/util-domain/src/lib',
    ]);
    expect(grouped.folders[1]?.files.map((f) => f.path)).toEqual([
      'libs/chat/ui/src/lib/preview/file-tree.tsx',
      'libs/chat/ui/src/lib/preview/web-preview.tsx',
    ]);
  });

  it('renders header totals, collapses/expands folders, and notifies file selection', () => {
    const onSelectFile = vi.fn();

    render(
      <FileTree
        files={SAMPLE_FILES}
        summary="已完成预览组件与类型定义"
        onSelectFile={onSelectFile}
      />
    );

    expect(screen.getByText('4 个文件变更')).toBeTruthy();
    expect(screen.getByText('+168')).toBeTruthy();
    expect(screen.getByText('-45')).toBeTruthy();
    expect(screen.getByText('已完成预览组件与类型定义')).toBeTruthy();
    expect(screen.getByText('file-tree.tsx')).toBeTruthy();

    const previewFolderButton = screen.getByRole('button', {
      name: /libs\/chat\/ui\/src\/lib\/preview/,
    });
    expect(previewFolderButton.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(previewFolderButton);
    expect(previewFolderButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('file-tree.tsx')).toBeNull();

    fireEvent.click(previewFolderButton);
    expect(previewFolderButton.getAttribute('aria-expanded')).toBe('true');
    const fileRow = screen.getByRole('button', { name: /file-tree\.tsx/ });
    fireEvent.click(fileRow);

    expect(onSelectFile).toHaveBeenCalledWith(SAMPLE_FILES[0]);
  });

  it('returns an empty list when parts only contain read-only file tool calls', () => {
    const parts: readonly MessageContentPart[] = [
      {
        type: 'tool-call',
        toolCallId: 'tc-read-1',
        toolName: 'Read',
        argsText: JSON.stringify({ file_path: 'src/app.tsx' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-read-2',
        toolName: 'read_file',
        argsText: JSON.stringify({ path: 'README.md' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-read-3',
        toolName: 'view_file',
        argsText: JSON.stringify({ filePath: 'package.json' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-read-4',
        toolName: 'get_file',
        argsText: JSON.stringify({ target_file: 'tsconfig.json' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-read-5',
        toolName: 'cat',
        argsText: JSON.stringify({ filename: 'notes.md' }),
      },
      {
        type: 'text',
        text: '已阅读完毕',
      },
    ];

    expect(extractTouchedFilesFromParts(parts)).toEqual([]);
  });

  it('extracts unique touched files and line counts from Read + Edit, Write, and Delete tool calls while excluding read-only files', () => {
    const parts: readonly MessageContentPart[] = [
      {
        type: 'tool-call',
        toolCallId: 'tc-0',
        toolName: 'read_file',
        argsText: JSON.stringify({ file_path: 'src/read-only.ts' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-1',
        toolName: 'Read',
        argsText: JSON.stringify({ file_path: './src/app.tsx' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-2',
        toolName: 'Edit',
        argsText: JSON.stringify({
          file_path: 'src/app.tsx',
          old_string: 'const a = 1;\nconst b = 2;',
          new_string: 'const a = 1;\nconst b = 2;\nconst c = 3;',
        }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-3',
        toolName: 'Write',
        argsText: JSON.stringify({
          path: 'src/new-helper.ts',
          content: 'export const x = 1;\nexport const y = 2;\n',
        }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-4',
        toolName: 'delete_file',
        argsText: JSON.stringify({ target_file: 'src/obsolete.ts' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-5',
        toolName: 'web_search',
        argsText: JSON.stringify({ query: 'ignored' }),
      },
      {
        type: 'tool-call',
        toolCallId: 'tc-6',
        toolName: 'Edit',
        argsText: '{invalid json',
      },
      {
        type: 'text',
        text: 'done',
      },
    ];

    const extracted = extractTouchedFilesFromParts(parts);

    expect(extracted).toEqual([
      {
        path: 'src/app.tsx',
        additions: 3,
        deletions: 2,
        status: 'modified',
      },
      {
        path: 'src/new-helper.ts',
        additions: 2,
        deletions: 0,
        status: 'added',
      },
      {
        path: 'src/obsolete.ts',
        additions: 0,
        deletions: 0,
        status: 'deleted',
      },
    ]);
  });

  it('renders extension-aware icons for image, document, and code files and invokes onSelectFile for svg files', () => {
    const onSelectFile = vi.fn();
    const files: readonly FileTreeChangeNode[] = [
      {
        path: '/Users/demo/assets/kitten.svg',
        additions: 24,
        deletions: 0,
        status: 'added',
      },
      {
        path: '/Users/demo/assets/kitten.png',
        additions: 1,
        deletions: 0,
        status: 'added',
      },
      {
        path: '/Users/demo/docs/guide.md',
        additions: 12,
        deletions: 2,
        status: 'modified',
      },
      {
        path: '/Users/demo/src/app.ts',
        additions: 5,
        deletions: 1,
        status: 'modified',
      },
    ];

    render(<FileTree files={files} onSelectFile={onSelectFile} />);

    const svgRow = screen.getByRole('button', { name: /kitten\.svg/ });
    const pngRow = screen.getByRole('button', { name: /kitten\.png/ });
    const mdRow = screen.getByRole('button', { name: /guide\.md/ });
    const tsRow = screen.getByRole('button', { name: /app\.ts/ });

    expect(svgRow.querySelector('[data-file-icon="image"]')).toBeTruthy();
    expect(pngRow.querySelector('[data-file-icon="image"]')).toBeTruthy();
    expect(mdRow.querySelector('[data-file-icon="document"]')).toBeTruthy();
    expect(tsRow.querySelector('[data-file-icon="code"]')).toBeTruthy();

    fireEvent.click(svgRow);
    expect(onSelectFile).toHaveBeenCalledWith(files[0]);
  });
});
