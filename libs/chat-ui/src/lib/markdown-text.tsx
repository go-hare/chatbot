import { useMemo, useState, type ComponentPropsWithoutRef } from 'react';
import {
  MarkdownTextPrimitive,
  useIsMarkdownCodeBlock,
  type CodeHeaderProps,
} from '@assistant-ui/react-markdown';
import { cn } from '@chatbot/ui';
import { Check, Copy } from 'lucide-react';
import remarkGfm from 'remark-gfm';

function CodeHeader({ language, code }: CodeHeaderProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  return (
    <div className="mt-2.5 flex items-center justify-between rounded-t-2xl border border-b-0 border-indigo-200/70 bg-gradient-to-r from-indigo-50/90 via-slate-50/95 to-sky-50/80 px-3.5 py-1.5 text-[11px] font-medium text-indigo-700/80">
      <span className="font-mono tracking-tight uppercase">
        {language || 'text'}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-indigo-700/80 transition-colors hover:bg-indigo-100/70 hover:text-indigo-900"
      >
        {copied ? (
          <>
            <Check className="h-3 w-3 text-emerald-600" />
            <span>已复制</span>
          </>
        ) : (
          <>
            <Copy className="h-3 w-3" />
            <span>复制</span>
          </>
        )}
      </button>
    </div>
  );
}

function createMarkdownCode(inverted: boolean) {
  return function MarkdownCode({
    className,
    ...props
  }: ComponentPropsWithoutRef<'code'>) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    if (isCodeBlock) {
      return (
        <code
          {...props}
          className={cn('bg-transparent p-0 font-mono text-inherit', className)}
        />
      );
    }
    return (
      <code
        {...props}
        className={cn(
          'rounded-md px-1.5 py-0.5 font-mono text-[12.5px]',
          inverted
            ? 'border border-white/15 bg-white/20 text-white'
            : 'bg-indigo-50 text-indigo-700',
          className
        )}
      />
    );
  };
}

export interface MarkdownTextProps {
  readonly inverted?: boolean;
}

export function MarkdownText({ inverted = false }: MarkdownTextProps) {
  const MarkdownCode = useMemo(() => createMarkdownCode(inverted), [inverted]);

  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      smooth
      className={cn(
        'text-[14px] leading-[1.68] break-words',
        inverted ? 'text-white' : 'text-[#000000db]'
      )}
      components={{
        CodeHeader,
        p: ({ className, ...props }: ComponentPropsWithoutRef<'p'>) => (
          <p
            {...props}
            className={cn('mb-2.5 last:mb-0', className)}
          />
        ),
        ul: ({ className, ...props }: ComponentPropsWithoutRef<'ul'>) => (
          <ul
            {...props}
            className={cn('mb-2.5 list-disc space-y-1 pl-5 last:mb-0', className)}
          />
        ),
        ol: ({ className, ...props }: ComponentPropsWithoutRef<'ol'>) => (
          <ol
            {...props}
            className={cn(
              'mb-2.5 list-decimal space-y-1 pl-5 last:mb-0',
              className
            )}
          />
        ),
        blockquote: ({
          className,
          ...props
        }: ComponentPropsWithoutRef<'blockquote'>) => (
          <blockquote
            {...props}
            className={cn(
              'my-2.5 border-l-2 pl-3 text-[13px]',
              inverted
                ? 'border-white/35 text-white/85'
                : 'border-indigo-300 text-slate-600',
              className
            )}
          />
        ),
        table: ({ className, ...props }: ComponentPropsWithoutRef<'table'>) => (
          <div className="my-3 overflow-x-auto rounded-xl border border-indigo-950/[0.08]">
            <table
              {...props}
              className={cn('w-full border-collapse text-left text-[13px]', className)}
            />
          </div>
        ),
        th: ({ className, ...props }: ComponentPropsWithoutRef<'th'>) => (
          <th
            {...props}
            className={cn(
              'border-b border-indigo-950/[0.08] bg-indigo-50/60 px-3 py-2 font-medium text-slate-700',
              className
            )}
          />
        ),
        td: ({ className, ...props }: ComponentPropsWithoutRef<'td'>) => (
          <td
            {...props}
            className={cn(
              'border-b border-indigo-950/[0.06] px-3 py-2 last:border-b-0',
              className
            )}
          />
        ),
        pre: ({ className, ...props }: ComponentPropsWithoutRef<'pre'>) => (
          <pre
            {...props}
            className={cn(
              'mt-0 mb-2.5 overflow-x-auto rounded-b-2xl border border-indigo-200/70 bg-[#f6f8fe] p-3.5 font-mono text-[12.5px] leading-relaxed text-slate-800',
              className
            )}
          />
        ),
        code: MarkdownCode,
        a: ({ className, ...props }: ComponentPropsWithoutRef<'a'>) => (
          <a
            {...props}
            target="_blank"
            rel="noreferrer"
            className={cn(
              'underline decoration-current/40 underline-offset-2 transition-opacity hover:opacity-75',
              className
            )}
          />
        ),
      }}
    />
  );
}
