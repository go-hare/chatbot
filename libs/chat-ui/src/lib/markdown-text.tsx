import { useState, type ComponentPropsWithoutRef } from 'react';
import {
  MarkdownTextPrimitive,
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
    <div className="flex items-center justify-between border-b border-[#00000010] bg-black/[0.03] px-3.5 py-1.5 text-[11px] text-[#00000075]">
      <span className="font-mono tracking-tight uppercase">
        {language || 'text'}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[#00000080] transition-colors hover:bg-black/[0.06] hover:text-[#000000db]"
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

export interface MarkdownTextProps {
  readonly inverted?: boolean;
}

export function MarkdownText({ inverted = false }: MarkdownTextProps) {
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
                ? 'border-white/30 text-white/80'
                : 'border-[#00000020] text-[#00000080]',
              className
            )}
          />
        ),
        table: ({ className, ...props }: ComponentPropsWithoutRef<'table'>) => (
          <div className="my-3 overflow-x-auto rounded-xl border border-[#00000012]">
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
              'border-b border-[#00000012] bg-[#f5f5f7] px-3 py-2 font-medium text-[#000000b8]',
              className
            )}
          />
        ),
        td: ({ className, ...props }: ComponentPropsWithoutRef<'td'>) => (
          <td
            {...props}
            className={cn(
              'border-b border-[#0000000c] px-3 py-2 last:border-b-0',
              className
            )}
          />
        ),
        pre: ({ className, ...props }: ComponentPropsWithoutRef<'pre'>) => (
          <pre
            {...props}
            className={cn(
              'my-2.5 overflow-x-auto rounded-2xl border border-[#00000012] bg-[#f5f5f7] p-3.5 font-mono text-[12.5px] leading-relaxed text-[#1d1d1f]',
              className
            )}
          />
        ),
        code: ({ className, ...props }: ComponentPropsWithoutRef<'code'>) => (
          <code
            {...props}
            className={cn(
              'rounded-md px-1.5 py-0.5 font-mono text-[12.5px]',
              inverted
                ? 'bg-white/15 text-white'
                : 'bg-black/[0.05] text-[#1d1d1f]',
              className
            )}
          />
        ),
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
