import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  CreateIssueStatusInput,
  IssueStatusCategory,
  IssueStatusEntry,
  IssueStatusIcon,
  UpdateIssueStatusInput,
} from '@chatbot/shared-util-domain';
import { Modal, cn } from '@chatbot/shared-ui';
import { Archive, ChevronDown, RotateCcw, Trash2 } from 'lucide-react';
import { IssueStatusIconBadge } from './status-icon';

const CATEGORY_OPTIONS: readonly {
  readonly value: IssueStatusCategory;
  readonly label: string;
}[] = [
  { value: 'unstarted', label: '未开始' },
  { value: 'started', label: '进行中' },
  { value: 'done', label: '已完成' },
  { value: 'closed', label: '已关闭' },
];

const ICON_OPTIONS: readonly {
  readonly value: IssueStatusIcon;
  readonly label: string;
}[] = [
  { value: 'dotted', label: '虚线圈' },
  { value: 'circle', label: '空心圆' },
  { value: 'half', label: '半圆' },
  { value: 'three_quarters', label: '四分之三' },
  { value: 'check', label: '已完成' },
  { value: 'slash', label: '已阻塞' },
  { value: 'cross', label: '已取消' },
];

const COLOR_SWATCHES = [
  '#8e8e93',
  '#5b47c9',
  '#2f80ed',
  '#17614a',
  '#22a25a',
  '#e2a300',
  '#d97706',
  '#c9372c',
] as const;

export interface StatusEditorModalProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly editingStatus: IssueStatusEntry | null;
  readonly allStatuses: readonly IssueStatusEntry[];
  readonly onCreateStatus: (input: CreateIssueStatusInput) => Promise<void>;
  readonly onUpdateStatus: (
    statusId: string,
    patch: UpdateIssueStatusInput
  ) => Promise<void>;
  readonly onDeleteStatus: (
    statusId: string,
    fallbackStatusKey?: string
  ) => Promise<void>;
}

export function StatusEditorModal({
  isOpen,
  onOpenChange,
  editingStatus,
  allStatuses,
  onCreateStatus,
  onUpdateStatus,
  onDeleteStatus,
}: StatusEditorModalProps) {
  const isEditing = editingStatus !== null;
  const fallbackCandidates = useMemo(
    () =>
      allStatuses.filter(
        (st) => !st.archivedAt && st.id !== editingStatus?.id
      ),
    [allStatuses, editingStatus]
  );
  const archivedStatuses = useMemo(
    () =>
      allStatuses
        .filter((st) => Boolean(st.archivedAt))
        .sort((a, b) => a.position - b.position),
    [allStatuses]
  );

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<IssueStatusCategory>('started');
  const [color, setColor] = useState<string>(COLOR_SWATCHES[1]);
  const [icon, setIcon] = useState<IssueStatusIcon>('circle');
  const [fallbackStatusKey, setFallbackStatusKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [restoringStatusId, setRestoringStatusId] = useState<string | null>(
    null
  );
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setSubmitError(null);
    if (editingStatus) {
      setName(editingStatus.name);
      setDescription(editingStatus.description ?? '');
      setCategory(editingStatus.category);
      setColor(editingStatus.color);
      setIcon(editingStatus.icon);
      setFallbackStatusKey(fallbackCandidates[0]?.key ?? '');
    } else {
      setName('');
      setDescription('');
      setCategory('started');
      setColor(COLOR_SWATCHES[1]);
      setIcon('circle');
      setFallbackStatusKey('');
    }
  }, [isOpen, editingStatus, fallbackCandidates]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (editingStatus) {
        await onUpdateStatus(editingStatus.id, {
          name: name.trim(),
          description: description.trim(),
          color,
          icon,
        });
      } else {
        await onCreateStatus({
          name: name.trim(),
          description: description.trim(),
          category,
          color,
          icon,
        });
      }
      onOpenChange(false);
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : editingStatus
            ? '保存状态失败，请稍后重试'
            : '添加状态失败，请稍后重试'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = async () => {
    if (!editingStatus || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onUpdateStatus(editingStatus.id, { archived: true });
      onOpenChange(false);
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : '归档状态失败，请稍后重试'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingStatus || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onDeleteStatus(editingStatus.id, fallbackStatusKey || undefined);
      onOpenChange(false);
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : '删除状态失败，请稍后重试'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestoreArchived = async (statusId: string) => {
    if (submitting || restoringStatusId) {
      return;
    }
    setRestoringStatusId(statusId);
    setSubmitError(null);
    try {
      await onUpdateStatus(statusId, { archived: false });
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : '恢复状态失败，请稍后重试'
      );
    } finally {
      setRestoringStatusId(null);
    }
  };

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      variant="blur"
      className="ui-modal-backdrop transition-opacity duration-200"
    >
      <Modal.Container
        placement="center"
        scroll="inside"
        size="md"
        className="p-4"
      >
        <Modal.Dialog className="ui-modal-dialog relative flex max-h-[min(100%,calc(100dvh-32px))] w-[min(460px,calc(100vw-32px))] max-w-none flex-col overflow-hidden p-0 text-ink">
          <Modal.CloseTrigger
            aria-label="关闭"
            className="ui-modal-close top-4 right-4 z-10"
          />

          <Modal.Body className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain p-0 text-inherit">
            <div className="border-b border-line-subtle bg-surface-tint px-6 pt-6 pb-4">
              <Modal.Heading className="text-[19px] font-bold tracking-[-0.015em] text-ink">
                {isEditing ? '编辑任务状态' : '添加自定义状态'}
              </Modal.Heading>
              <p className="mt-1 text-ui text-ink-secondary">
                {isEditing
                  ? '调整列名称、图标与色标，分类在创建后锁定以保障流转语义'
                  : '自定义工作空间看板列，灵活适配团队研发与评审流程'}
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
              <div className="space-y-1.5">
                <label
                  htmlFor="status-name-input"
                  className="block text-ui font-semibold text-ink"
                >
                  状态名称
                </label>
                <input
                  id="status-name-input"
                  type="text"
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如：待验收、阻塞中"
                  className="ui-input w-full px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="status-description-input"
                  className="block text-ui font-semibold text-ink"
                >
                  状态说明（可选）
                </label>
                <input
                  id="status-description-input"
                  type="text"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="简述进入此阶段的任务标准"
                  className="ui-input w-full px-3.5 py-2 text-ui placeholder:text-ink-subtle"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-ui font-semibold text-ink">
                    状态分类
                  </span>
                  {isEditing ? (
                    <span className="text-2xs text-ink-subtle">
                      编辑时不可更改分类
                    </span>
                  ) : null}
                </div>
                <div
                  role="radiogroup"
                  aria-label="选择状态分类"
                  className="grid grid-cols-4 gap-1.5"
                >
                  {CATEGORY_OPTIONS.map((opt) => {
                    const active = category === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={isEditing}
                        onClick={() => setCategory(opt.value)}
                        className={cn(
                          'rounded-item py-1.5 text-ui-xs font-medium transition-colors',
                          active
                            ? 'bg-surface-inverse text-white'
                            : 'bg-surface-muted text-ink-secondary hover:bg-surface-hover',
                          isEditing && 'cursor-not-allowed opacity-70'
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-ui font-semibold text-ink">色标</div>
                <div className="flex flex-wrap items-center gap-2">
                  {COLOR_SWATCHES.map((swatch) => {
                    const active = color === swatch;
                    return (
                      <button
                        key={swatch}
                        type="button"
                        aria-label={`选择颜色 ${swatch}`}
                        aria-pressed={active}
                        onClick={() => setColor(swatch)}
                        className={cn(
                          'flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-2 transition-transform',
                          active
                            ? 'scale-110 border-line-ink'
                            : 'border-transparent hover:scale-105'
                        )}
                      >
                        <span
                          className="h-5 w-5 rounded-full"
                          style={{ backgroundColor: swatch }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-ui font-semibold text-ink">状态图标</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {ICON_OPTIONS.map((opt) => {
                    const active = icon === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setIcon(opt.value)}
                        className={cn(
                          'flex cursor-pointer items-center gap-1.5 rounded-item border px-2.5 py-1.5 text-ui-xs font-medium transition-colors',
                          active
                            ? 'border-line-ink bg-surface text-ink shadow-card'
                            : 'border-transparent bg-surface-muted text-ink-secondary hover:bg-surface-hover'
                        )}
                      >
                        <IssueStatusIconBadge icon={opt.value} color={color} />
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {isEditing && fallbackCandidates.length > 0 ? (
                <div className="space-y-2.5 rounded-card border border-line bg-surface-tint p-3.5">
                  <div className="text-ui-xs font-semibold text-ink">
                    归档或安全删除此状态
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="fallback-status-select"
                      className="block text-2xs text-ink-muted"
                    >
                      删除时将原有任务迁移至
                    </label>
                    <div className="relative">
                      <select
                        id="fallback-status-select"
                        value={fallbackStatusKey}
                        onChange={(event) =>
                          setFallbackStatusKey(event.target.value)
                        }
                        className="ui-input w-full appearance-none py-1.5 pr-8 pl-3 text-ui-xs"
                      >
                        {fallbackCandidates.map((candidate) => (
                          <option key={candidate.id} value={candidate.key}>
                            {candidate.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleArchive()}
                      className="ui-btn-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-medium"
                    >
                      <Archive className="h-3.5 w-3.5" />
                      <span>归档列</span>
                    </button>
                    {!editingStatus.isSystem ? (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleDelete()}
                        className="ui-btn-danger inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-ui-xs font-medium"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>删除并迁移任务</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {submitError ? (
                <p
                  role="alert"
                  className="rounded-item border border-danger/20 bg-danger-bg px-3 py-2 text-ui-xs font-medium text-danger"
                >
                  {submitError}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="ui-btn-secondary h-10 cursor-pointer rounded-full px-4 text-ui font-medium"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!name.trim() || submitting}
                  className="ui-btn-primary h-10 cursor-pointer rounded-full px-5 text-ui font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting
                    ? '保存中…'
                    : isEditing
                      ? '保存修改'
                      : '添加状态'}
                </button>
              </div>
            </form>

            {archivedStatuses.length > 0 ? (
              <div
                data-testid="archived-statuses-section"
                className="border-t border-line-subtle bg-surface-tint px-6 py-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-ui-xs font-semibold text-ink">
                    已归档列 ({archivedStatuses.length})
                  </h3>
                  <span className="text-2xs text-ink-muted">
                    恢复后将重新显示在任务看板中
                  </span>
                </div>
                <div className="mt-2.5 space-y-2">
                  {archivedStatuses.map((archived) => {
                    const isRestoring = restoringStatusId === archived.id;
                    return (
                      <div
                        key={archived.id}
                        data-testid={`archived-status-row-${archived.key}`}
                        className="flex items-center justify-between gap-2 rounded-item border border-line bg-surface px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <IssueStatusIconBadge
                            icon={archived.icon}
                            color={archived.color}
                          />
                          <span className="truncate text-ui-xs font-medium text-ink">
                            {archived.name}
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-label={`恢复状态 ${archived.name}`}
                          disabled={submitting || restoringStatusId !== null}
                          onClick={() => void handleRestoreArchived(archived.id)}
                          className="ui-btn-secondary inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-2xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          <span>{isRestoring ? '恢复中…' : '恢复'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
