import { useMemo, useState } from 'react';
import type {
  FileTreeChangeNode,
  MessageContentPart,
} from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  PanelRightOpen,
} from 'lucide-react';

export interface GroupedFileTreeFolder {
  readonly folder: string;
  readonly files: readonly FileTreeChangeNode[];
}

export interface GroupedFileTreeResult {
  readonly folders: readonly GroupedFileTreeFolder[];
  readonly totalFiles: number;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
}

function normalizeFilePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/{2,}/g, '/');
}

function splitDirAndBase(normalizedPath: string): {
  readonly folder: string;
  readonly basename: string;
} {
  const lastSlash = normalizedPath.lastIndexOf('/');
  if (lastSlash === -1) {
    return { folder: '.', basename: normalizedPath };
  }
  return {
    folder: normalizedPath.slice(0, lastSlash) || '.',
    basename: normalizedPath.slice(lastSlash + 1),
  };
}

export function buildGroupedFileTree(
  files: readonly FileTreeChangeNode[]
): GroupedFileTreeResult {
  const folderMap = new Map<string, FileTreeChangeNode[]>();
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const file of files) {
    const normalized = normalizeFilePath(file.path);
    if (!normalized) {
      continue;
    }
    const { folder } = splitDirAndBase(normalized);
    const list = folderMap.get(folder) ?? [];
    list.push({
      ...file,
      path: normalized,
      additions: Math.max(0, file.additions),
      deletions: Math.max(0, file.deletions),
    });
    folderMap.set(folder, list);
    totalAdditions += Math.max(0, file.additions);
    totalDeletions += Math.max(0, file.deletions);
  }

  const sortedFolderNames = Array.from(folderMap.keys()).sort((a, b) => {
    if (a === '.') return -1;
    if (b === '.') return 1;
    return a.localeCompare(b);
  });

  const folders: GroupedFileTreeFolder[] = sortedFolderNames.map((folder) => {
    const entries = folderMap.get(folder) ?? [];
    entries.sort((a, b) => a.path.localeCompare(b.path));
    return { folder, files: entries };
  });

  const totalFiles = folders.reduce((sum, entry) => sum + entry.files.length, 0);

  return {
    folders,
    totalFiles,
    totalAdditions,
    totalDeletions,
  };
}

type ToolFileOperation = 'read' | 'added' | 'modified' | 'deleted' | 'renamed';

const TOOL_OPERATION_TABLE: Readonly<Record<string, ToolFileOperation>> = {
  read: 'read',
  read_file: 'read',
  view_file: 'read',
  get_file: 'read',
  cat: 'read',
  write: 'added',
  write_file: 'added',
  create_file: 'added',
  write_to_file: 'added',
  edit: 'modified',
  edit_file: 'modified',
  multiedit: 'modified',
  multi_edit: 'modified',
  patch: 'modified',
  apply_patch: 'modified',
  str_replace: 'modified',
  replace_file_content: 'modified',
  multi_replace_file_content: 'modified',
  delete: 'deleted',
  delete_file: 'deleted',
  remove_file: 'deleted',
  rm: 'deleted',
  rename: 'renamed',
  rename_file: 'renamed',
  move_file: 'renamed',
  mv: 'renamed',
};

const FILE_PATH_KEYS = [
  'file_path',
  'path',
  'filePath',
  'target_file',
  'TargetFile',
  'filename',
] as const;

function resolveToolOperation(toolName: string): ToolFileOperation | null {
  const trimmed = toolName.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }
  const direct = TOOL_OPERATION_TABLE[trimmed];
  if (direct) {
    return direct;
  }
  const suffix = trimmed.split(/[:./]/).pop() ?? '';
  return TOOL_OPERATION_TABLE[suffix] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countNonEmptyLines(text: string): number {
  if (!text) {
    return 0;
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmedTrailing = normalized.endsWith('\n')
    ? normalized.slice(0, -1)
    : normalized;
  return trimmedTrailing.length === 0 ? 0 : trimmedTrailing.split('\n').length;
}

function extractStringField(
  obj: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const candidate = obj[key];
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return undefined;
}

function estimateDiffCounts(args: Record<string, unknown>): {
  readonly additions: number;
  readonly deletions: number;
} {
  let additions = 0;
  let deletions = 0;

  const newText = extractStringField(args, [
    'new_string',
    'new_str',
    'replacement',
    'ReplacementContent',
  ]);
  const oldText = extractStringField(args, [
    'old_string',
    'old_str',
    'target',
    'TargetContent',
  ]);

  if (newText !== undefined || oldText !== undefined) {
    additions += countNonEmptyLines(newText ?? '');
    deletions += countNonEmptyLines(oldText ?? '');
  } else {
    const content = extractStringField(args, [
      'content',
      'CodeContent',
      'text',
    ]);
    if (content !== undefined) {
      additions += countNonEmptyLines(content);
    }
  }

  const edits = args['edits'] ?? args['ReplacementChunks'];
  if (Array.isArray(edits)) {
    for (const editEntry of edits) {
      if (!isRecord(editEntry)) {
        continue;
      }
      const chunkNew = extractStringField(editEntry, [
        'new_string',
        'new_str',
        'newText',
        'ReplacementContent',
      ]);
      const chunkOld = extractStringField(editEntry, [
        'old_string',
        'old_str',
        'oldText',
        'TargetContent',
      ]);
      additions += countNonEmptyLines(chunkNew ?? '');
      deletions += countNonEmptyLines(chunkOld ?? '');
    }
  }

  return { additions, deletions };
}

type FileChangeStatus = NonNullable<FileTreeChangeNode['status']>;

function mergeFileStatus(
  previous: FileChangeStatus,
  op: FileChangeStatus
): FileChangeStatus {
  if (op === 'deleted') {
    return 'deleted';
  }
  if (op === 'renamed') {
    return 'renamed';
  }
  if (op === 'added') {
    return previous === 'modified' ? 'modified' : 'added';
  }
  if (previous === 'added') {
    return 'added';
  }
  return 'modified';
}

export function extractTouchedFilesFromParts(
  parts: readonly MessageContentPart[]
): FileTreeChangeNode[] {
  const byPath = new Map<
    string,
    {
      path: string;
      additions: number;
      deletions: number;
      status: FileChangeStatus;
    }
  >();

  for (const part of parts) {
    if (part.type !== 'tool-call') {
      continue;
    }

    const op = typeof part.toolName === 'string' ? resolveToolOperation(part.toolName) : null;
    if (!op || op === 'read') {
      continue;
    }

    if (typeof part.argsText !== 'string' || !part.argsText.trim()) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(part.argsText);
    } catch {
      continue;
    }

    if (!isRecord(parsed)) {
      continue;
    }

    const rawPath = extractStringField(parsed, FILE_PATH_KEYS);
    if (!rawPath) {
      continue;
    }

    const normalizedPath = normalizeFilePath(rawPath);
    if (!normalizedPath) {
      continue;
    }

    const counts = estimateDiffCounts(parsed);

    const existing = byPath.get(normalizedPath);
    if (existing) {
      existing.additions += counts.additions;
      existing.deletions += counts.deletions;
      existing.status = mergeFileStatus(existing.status, op);
    } else {
      byPath.set(normalizedPath, {
        path: normalizedPath,
        additions: counts.additions,
        deletions: counts.deletions,
        status: op,
      });
    }
  }

  return Array.from(byPath.values()).map((entry) => ({
    path: entry.path,
    additions: entry.additions,
    deletions: entry.deletions,
    status: entry.status,
  }));
}

interface StatusBadgeSpec {
  readonly code: string;
  readonly label: string;
  readonly className: string;
}

const STATUS_BADGES: Readonly<
  Record<NonNullable<FileTreeChangeNode['status']>, StatusBadgeSpec>
> = {
  added: {
    code: 'A',
    label: '新增',
    className: 'bg-status-online-bg text-status-online-ink',
  },
  modified: {
    code: 'M',
    label: '修改',
    className: 'bg-status-warn-bg text-status-warn-ink',
  },
  deleted: {
    code: 'D',
    label: '删除',
    className: 'bg-danger-bg text-danger',
  },
  renamed: {
    code: 'R',
    label: '重命名',
    className: 'bg-brand-violet-soft text-brand-violet',
  },
};

const IMAGE_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'ico',
]);

const DOCUMENT_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  'md',
  'mdx',
  'markdown',
  'txt',
  'pdf',
]);

function renderFileTreeIcon(filePath: string) {
  const { basename } = splitDirAndBase(filePath);
  const lastDot = basename.lastIndexOf('.');
  const ext =
    lastDot > 0 && lastDot < basename.length - 1
      ? basename.slice(lastDot + 1).toLowerCase()
      : '';

  if (IMAGE_FILE_EXTENSIONS.has(ext)) {
    return (
      <ImageIcon
        className="h-3.5 w-3.5 shrink-0 text-ink-subtle"
        aria-hidden="true"
        data-file-icon="image"
      />
    );
  }
  if (DOCUMENT_FILE_EXTENSIONS.has(ext)) {
    return (
      <FileText
        className="h-3.5 w-3.5 shrink-0 text-ink-subtle"
        aria-hidden="true"
        data-file-icon="document"
      />
    );
  }
  return (
    <FileCode2
      className="h-3.5 w-3.5 shrink-0 text-ink-subtle"
      aria-hidden="true"
      data-file-icon="code"
    />
  );
}

export interface FileTreeProps {
  readonly files: readonly FileTreeChangeNode[];
  readonly title?: string;
  readonly summary?: string;
  readonly compact?: boolean;
  readonly onSelectFile?: (file: FileTreeChangeNode) => void;
  readonly onExpand?: () => void;
  readonly className?: string;
}

export function FileTree({
  files,
  title = '文件变更',
  summary,
  compact = false,
  onSelectFile,
  onExpand,
  className,
}: FileTreeProps) {
  const [collapsedFolders, setCollapsedFolders] = useState<
    Readonly<Record<string, boolean>>
  >({});

  const grouped = useMemo(() => buildGroupedFileTree(files), [files]);

  const toggleFolder = (folder: string) => {
    setCollapsedFolders((prev) => ({
      ...prev,
      [folder]: !prev[folder],
    }));
  };

  return (
    <div
      data-slot="file-tree"
      className={cn(
        'flex flex-col overflow-hidden rounded-item border border-line bg-surface/50',
        className
      )}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-ink/[0.03] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-ui-xs font-semibold text-ink">
            {title}
          </span>
          <span
            data-slot="file-tree-count"
            className="shrink-0 rounded-full bg-ink/[0.05] px-2 py-0.5 text-2xs font-medium text-ink-secondary tabular-nums"
          >
            {grouped.totalFiles} 个文件变更
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2 text-2xs font-mono tabular-nums">
          {grouped.totalAdditions > 0 ? (
            <span
              data-slot="file-tree-additions"
              className="font-medium text-status-online-ink"
            >
              +{grouped.totalAdditions}
            </span>
          ) : null}
          {grouped.totalDeletions > 0 ? (
            <span
              data-slot="file-tree-deletions"
              className="font-medium text-danger"
            >
              -{grouped.totalDeletions}
            </span>
          ) : null}
          {compact && onExpand ? (
            <button
              type="button"
              onClick={onExpand}
              className="ml-1 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-line bg-surface/65 px-2 font-sans text-2xs font-medium text-ink transition-colors hover:bg-surface"
            >
              <PanelRightOpen className="h-3 w-3" />
              <span>侧栏展开</span>
            </button>
          ) : null}
        </div>
      </div>

      {summary ? (
        <div className="border-b border-line-subtle bg-ink/[0.02] px-3 py-2 text-ui-xs text-ink-secondary">
          {summary}
        </div>
      ) : null}

      {grouped.folders.length === 0 ? (
        <div className="px-3 py-5 text-center text-ui-xs text-ink-subtle">
          暂无文件变更记录
        </div>
      ) : (
        <div
          className={cn(
            'divide-y divide-line-subtle overflow-auto',
            compact && 'max-h-64'
          )}
        >
          {grouped.folders.map((section) => {
            const isCollapsed = Boolean(collapsedFolders[section.folder]);
            const folderLabel =
              section.folder === '.' ? '根目录' : section.folder;

            return (
              <div key={section.folder} data-slot="file-tree-folder">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleFolder(section.folder)}
                  className="flex w-full cursor-pointer items-center gap-1.5 bg-ink/[0.025] px-3 py-1.5 text-left text-2xs font-medium text-ink-secondary transition-colors hover:bg-ink/[0.05]"
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-subtle" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-subtle" />
                  )}
                  {isCollapsed ? (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                  ) : (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                  )}
                  <span className="truncate font-mono">{folderLabel}</span>
                  <span className="ml-auto shrink-0 font-mono text-2xs text-ink-subtle tabular-nums">
                    {section.files.length}
                  </span>
                </button>

                {!isCollapsed ? (
                  <ul className="m-0 list-none divide-y divide-line-subtle/60 p-0">
                    {section.files.map((file) => {
                      const { basename } = splitDirAndBase(file.path);
                      const badge = file.status
                        ? STATUS_BADGES[file.status]
                        : null;

                      return (
                        <li key={file.path}>
                          <button
                            type="button"
                            onClick={() => onSelectFile?.(file)}
                            className={cn(
                              'flex w-full items-center gap-2 py-1.5 pr-3 pl-7 text-left text-ui-xs text-ink transition-colors',
                              onSelectFile
                                ? 'cursor-pointer hover:bg-ink/[0.04]'
                                : 'cursor-default'
                            )}
                          >
                            {renderFileTreeIcon(file.path)}
                            <span
                              title={file.path}
                              className="min-w-0 flex-1 truncate font-mono text-ink"
                            >
                              {basename}
                            </span>

                            <span className="flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums">
                              {file.additions > 0 ? (
                                <span className="text-status-online-ink">
                                  +{file.additions}
                                </span>
                              ) : null}
                              {file.deletions > 0 ? (
                                <span className="text-danger">
                                  -{file.deletions}
                                </span>
                              ) : null}
                            </span>

                            {badge ? (
                              <span
                                title={badge.label}
                                aria-label={badge.label}
                                className={cn(
                                  'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono text-2xs font-semibold',
                                  badge.className
                                )}
                              >
                                {badge.code}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
