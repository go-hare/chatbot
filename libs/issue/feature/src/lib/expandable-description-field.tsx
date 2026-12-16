import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Modal } from '@chatbot/shared-ui';
import { Maximize2, Minimize2 } from 'lucide-react';

export interface ExpandableDescriptionFieldProps {
  readonly id: string;
  readonly label?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly disabled?: boolean;
}

export function ExpandableDescriptionField({
  id,
  label = '任务描述（可选）',
  value,
  onChange,
  placeholder,
  disabled = false,
}: ExpandableDescriptionFieldProps) {
  const [expanded, setExpanded] = useState(false);
  const expandedTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const lineCount = value.length === 0 ? 0 : value.split(/\r?\n/).length;

  useEffect(() => {
    if (!expanded) {
      return;
    }
    const textarea = expandedTextareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.focus();
    const end = textarea.value.length;
    textarea.setSelectionRange(end, end);
  }, [expanded]);

  const handleExpandedKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (
      event.key === 'Escape' ||
      ((event.metaKey || event.ctrlKey) && event.key === 'Enter')
    ) {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-ui font-semibold text-ink">
          {label}
        </label>
        <button
          type="button"
          aria-label="放大编辑任务描述"
          disabled={disabled}
          onClick={() => setExpanded(true)}
          className="ui-btn-secondary inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-chip px-2 text-2xs font-medium text-ink disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Maximize2 className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>放大编辑</span>
        </button>
      </div>

      <textarea
        id={id}
        rows={3}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="ui-input min-h-[76px] max-h-[260px] w-full resize-y px-3.5 py-2.5 text-ui-base placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60"
      />

      <Modal.Backdrop
        isOpen={expanded}
        onOpenChange={setExpanded}
        variant="blur"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setExpanded(false);
          }
        }}
        className="fixed inset-0 z-[120] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      >
        <Modal.Container
          placement="center"
          scroll="inside"
          size="lg"
          className="h-full p-0 sm:p-0"
        >
          <Modal.Dialog
            aria-label="放大编辑任务描述"
            className="flex h-[min(78dvh,720px)] w-[min(860px,calc(100vw-32px))] max-w-none flex-col overflow-hidden rounded-panel border border-line bg-surface p-0 text-ink shadow-modal"
          >
            <div
              onKeyDown={handleExpandedKeyDown}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line-subtle bg-surface-tint px-6 py-4">
                <div className="flex items-baseline gap-2.5">
                  <Modal.Heading className="text-ui-base font-semibold text-ink">
                    任务描述
                  </Modal.Heading>
                  <span className="text-ui-xs text-ink-muted">
                    {value.length} 字 · {lineCount} 行
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="ui-btn-secondary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-chip px-2.5 text-ui-xs font-medium text-ink"
                >
                  <Minimize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>收起</span>
                </button>
              </div>

              <textarea
                ref={expandedTextareaRef}
                aria-label="任务描述"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                placeholder={placeholder}
                disabled={disabled}
                className="flex-1 w-full resize-none border-0 bg-transparent px-6 py-4 text-ui-base leading-relaxed text-ink outline-none placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60"
              />

              <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line-subtle bg-surface-tint px-6 py-3.5">
                <span className="text-ui-xs text-ink-muted">
                  Esc 或 ⌘/Ctrl + Enter 收起
                </span>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="ui-btn-primary h-9 cursor-pointer rounded-full px-5 text-ui font-semibold"
                >
                  完成
                </button>
              </div>
            </div>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </div>
  );
}
