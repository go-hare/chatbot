import {
  Children,
  Fragment,
  createContext,
  useContext,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import {
  MarkdownTextPrimitive,
  useIsMarkdownCodeBlock,
  type CodeHeaderProps,
} from '@assistant-ui/react-markdown';
import type { Sender } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { Check, Copy } from 'lucide-react';
import remarkGfm from 'remark-gfm';

export interface MentionDirectory {
  readonly agentTokens: readonly string[];
  readonly humanTokens: readonly string[];
}

const DEFAULT_MENTION_DIRECTORY: MentionDirectory = {
  agentTokens: ['claude', 'cursor', 'openclaw', 'gemini', 'codex'],
  humanTokens: ['林深', '周云'],
};

const MentionDirectoryContext = createContext<MentionDirectory>(
  DEFAULT_MENTION_DIRECTORY
);

export function buildMentionDirectory(
  members: readonly Sender[]
): MentionDirectory {
  if (members.length === 0) {
    return DEFAULT_MENTION_DIRECTORY;
  }
  const agentSet = new Set<string>(DEFAULT_MENTION_DIRECTORY.agentTokens);
  const humanSet = new Set<string>();

  for (const member of members) {
    const fullName = member.name.trim().toLowerCase();
    const firstWord = fullName.split(/\s+/)[0] ?? '';
    if (member.kind === 'agent') {
      if (fullName) agentSet.add(fullName);
      if (firstWord) agentSet.add(firstWord);
      if (member.badge.trim()) agentSet.add(member.badge.trim().toLowerCase());
    } else {
      if (fullName) humanSet.add(fullName);
      if (firstWord) humanSet.add(firstWord);
    }
  }

  return {
    agentTokens: Array.from(agentSet).sort((a, b) => b.length - a.length),
    humanTokens: Array.from(humanSet).sort((a, b) => b.length - a.length),
  };
}

export function MentionDirectoryProvider({
  members,
  children,
}: {
  readonly members: readonly Sender[];
  readonly children: ReactNode;
}) {
  const directory = useMemo(() => buildMentionDirectory(members), [members]);
  return (
    <MentionDirectoryContext.Provider value={directory}>
      {children}
    </MentionDirectoryContext.Provider>
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightMentionsInString(
  text: string,
  directory: MentionDirectory
): ReactNode {
  if (!text.includes('@')) {
    return text;
  }

  const allTokens = [...directory.agentTokens, ...directory.humanTokens]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  const tokenPattern =
    allTokens.length > 0
      ? `(@(?:${allTokens.map(escapeRegex).join('|')}|[\\p{L}\\p{N}_-]+))`
      : '(@[\\p{L}\\p{N}_-]+)';

  const regex = new RegExp(tokenPattern, 'giu');
  const parts = text.split(regex);
  if (parts.length === 1) {
    return text;
  }

  return parts.map((part, index) => {
    if (!part.startsWith('@') || part.length < 2) {
      return <Fragment key={index}>{part}</Fragment>;
    }
    const handle = part.slice(1).toLowerCase();
    const isHuman = directory.humanTokens.some(
      (token) => handle === token || handle.startsWith(`${token} `)
    );

    return (
      <span
        key={index}
        className={cn(
          'font-medium',
          isHuman ? 'text-[#059669]' : 'text-[#0284c7]'
        )}
      >
        {part}
      </span>
    );
  });
}

function highlightMentionsInChildren(
  children: ReactNode,
  directory: MentionDirectory
): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === 'string') {
      return highlightMentionsInString(child, directory);
    }
    return child;
  });
}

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
    <div className="mt-2.5 flex items-center justify-between rounded-t-xl border border-b-0 border-black/[0.08] bg-white/85 px-3 py-1.5 text-[11px] font-medium text-[#00000080]">
      <span className="font-mono tracking-tight uppercase">
        {language || 'text'}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[#00000075] transition-colors hover:bg-black/[0.05] hover:text-[#141414]"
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

function MarkdownCode({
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
        'rounded-md border border-black/[0.06] bg-white/75 px-1.5 py-0.5 font-mono text-[12.5px] text-[#141414]',
        className
      )}
    />
  );
}

export function MarkdownText() {
  const mentionDirectory = useContext(MentionDirectoryContext);

  const components = useMemo(
    () => ({
      CodeHeader,
      p: ({ className, children, ...props }: ComponentPropsWithoutRef<'p'>) => (
        <p {...props} className={cn('mb-2 last:mb-0', className)}>
          {highlightMentionsInChildren(children, mentionDirectory)}
        </p>
      ),
      li: ({
        className,
        children,
        ...props
      }: ComponentPropsWithoutRef<'li'>) => (
        <li {...props} className={className}>
          {highlightMentionsInChildren(children, mentionDirectory)}
        </li>
      ),
      ul: ({ className, ...props }: ComponentPropsWithoutRef<'ul'>) => (
        <ul
          {...props}
          className={cn('mb-2 list-disc space-y-1 pl-5 last:mb-0', className)}
        />
      ),
      ol: ({ className, ...props }: ComponentPropsWithoutRef<'ol'>) => (
        <ol
          {...props}
          className={cn(
            'mb-2 list-decimal space-y-1 pl-5 last:mb-0',
            className
          )}
        />
      ),
      blockquote: ({
        className,
        children,
        ...props
      }: ComponentPropsWithoutRef<'blockquote'>) => (
        <blockquote
          {...props}
          className={cn(
            'my-2 border-l-2 border-black/20 pl-3 text-[13.5px] text-[#00000080]',
            className
          )}
        >
          {highlightMentionsInChildren(children, mentionDirectory)}
        </blockquote>
      ),
      table: ({ className, ...props }: ComponentPropsWithoutRef<'table'>) => (
        <div className="my-2.5 overflow-x-auto rounded-xl border border-black/[0.08] bg-white/80">
          <table
            {...props}
            className={cn(
              'w-full border-collapse text-left text-[13px]',
              className
            )}
          />
        </div>
      ),
      th: ({ className, ...props }: ComponentPropsWithoutRef<'th'>) => (
        <th
          {...props}
          className={cn(
            'border-b border-black/[0.08] bg-black/[0.03] px-3 py-1.5 font-medium text-[#141414]',
            className
          )}
        />
      ),
      td: ({ className, ...props }: ComponentPropsWithoutRef<'td'>) => (
        <td
          {...props}
          className={cn(
            'border-b border-black/[0.06] px-3 py-1.5 last:border-b-0',
            className
          )}
        />
      ),
      pre: ({ className, ...props }: ComponentPropsWithoutRef<'pre'>) => (
        <pre
          {...props}
          className={cn(
            'mt-0 mb-2.5 overflow-x-auto rounded-b-xl border border-black/[0.08] bg-white/90 p-3 font-mono text-[12.5px] leading-relaxed text-[#141414]',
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
            'text-[#0284c7] underline decoration-[#0284c7]/40 underline-offset-2 transition-opacity hover:opacity-75',
            className
          )}
        />
      ),
    }),
    [mentionDirectory]
  );

  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      smooth
      className="text-[15px] leading-[1.45] break-words text-[#141414]"
      components={components}
    />
  );
}
