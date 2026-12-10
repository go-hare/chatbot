import {
  Children,
  Fragment,
  createContext,
  isValidElement,
  useContext,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useAuiState } from '@assistant-ui/react';
import {
  MarkdownTextPrimitive,
  useIsMarkdownCodeBlock,
  type CodeHeaderProps,
  type SyntaxHighlighterProps,
} from '@assistant-ui/react-markdown';
import type { PreviewItem, Sender } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { Check, Copy, PanelRightOpen } from 'lucide-react';
import remarkGfm from 'remark-gfm';
import {
  MermaidDiagram,
  useHasPreviewProvider,
  usePreview,
} from './preview';

export interface MentionDirectory {
  readonly agentTokens: readonly string[];
  readonly humanTokens: readonly string[];
}

const DEFAULT_MENTION_DIRECTORY: MentionDirectory = {
  agentTokens: ['claude', 'cursor', 'openclaw', 'antigravity', 'codex'],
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
          isHuman ? 'text-emerald-600' : 'text-sky-600'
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

function hashPreviewKey(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function buildCodePreviewItem(
  language: string | undefined,
  code: string
): PreviewItem {
  const normalized = (language ?? '').trim().toLowerCase();
  const digest = hashPreviewKey(`${normalized}:${code}`);

  if (normalized === 'html' || normalized === 'htm') {
    return {
      kind: 'html',
      id: `html-${digest}`,
      title: 'HTML 预览',
      html: code,
      language: 'html',
    };
  }
  if (normalized === 'svg') {
    return {
      kind: 'html',
      id: `svg-${digest}`,
      title: 'SVG 预览',
      html: code,
      language: 'svg',
    };
  }
  if (normalized === 'mermaid') {
    return {
      kind: 'mermaid',
      id: `mermaid-${digest}`,
      title: 'Mermaid 图表',
      code,
    };
  }
  if (normalized === 'markdown' || normalized === 'md') {
    return {
      kind: 'markdown',
      id: `markdown-${digest}`,
      title: 'Markdown 预览',
      markdown: code,
    };
  }

  const displayLang = normalized || 'text';
  return {
    kind: 'code',
    id: `code-${displayLang}-${digest}`,
    title: `${displayLang.toUpperCase()} 代码`,
    language: displayLang,
    code,
  };
}

function CodeHeader({ language, code }: CodeHeaderProps) {
  const [copied, setCopied] = useState(false);
  const { openPreview } = usePreview();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const handlePreview = () => {
    openPreview(buildCodePreviewItem(language, code));
  };

  return (
    <div className="mt-2.5 flex items-center justify-between rounded-t-xl border border-b-0 border-line bg-surface/85 px-3 py-1.5 text-2xs font-medium text-ink-muted">
      <span className="font-mono tracking-tight uppercase">
        {language || 'text'}
      </span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="在侧边栏预览"
          onClick={handlePreview}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
        >
          <PanelRightOpen className="h-3 w-3" />
          <span>预览</span>
        </button>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs text-ink-muted transition-colors hover:bg-line-subtle hover:text-ink"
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
    </div>
  );
}

function MermaidMarkdownBlock({ code }: SyntaxHighlighterProps) {
  const isStreaming = useAuiState(
    (state) => state.message.status?.type === 'running'
  );
  const { openPreview } = usePreview();

  return (
    <MermaidDiagram
      code={code}
      streaming={isStreaming}
      compact
      onExpand={() => openPreview(buildCodePreviewItem('mermaid', code))}
      className="my-2.5 rounded-xl"
    />
  );
}

function EmptyCodeHeader() {
  return null;
}

const COMPONENTS_BY_LANGUAGE = {
  mermaid: {
    CodeHeader: EmptyCodeHeader,
    SyntaxHighlighter: MermaidMarkdownBlock,
  },
} as const;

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
        'rounded-md border border-line-subtle bg-surface/75 px-1.5 py-0.5 font-mono text-ui-sm text-ink',
        className
      )}
    />
  );
}

function isHttpWebUrl(href: string | undefined): href is string {
  if (!href) {
    return false;
  }
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractNodeText).join('');
  }
  if (isValidElement<{ readonly children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return '';
}

function resolveLinkPreviewTitle(href: string, children: ReactNode): string {
  const label = extractNodeText(children).trim();
  if (label && label !== href) {
    return label;
  }
  try {
    return new URL(href).host || '网页预览';
  } catch {
    return '网页预览';
  }
}

function MarkdownLink({
  className,
  href,
  children,
  onClick,
  ...props
}: ComponentPropsWithoutRef<'a'>) {
  const hasPreviewProvider = useHasPreviewProvider();
  const { openPreview } = usePreview();

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) {
      return;
    }
    if (
      !hasPreviewProvider ||
      !isHttpWebUrl(href) ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    openPreview({
      kind: 'webview',
      id: `web-${hashPreviewKey(href)}`,
      title: resolveLinkPreviewTitle(href, children),
      url: href,
    });
  };

  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={handleClick}
      className={cn(
        'text-sky-600 underline decoration-sky-600/40 underline-offset-2 transition-opacity hover:opacity-75',
        className
      )}
    >
      {children}
    </a>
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
            'my-2 border-l-2 border-line-strong pl-3 text-ui-md text-ink-muted',
            className
          )}
        >
          {highlightMentionsInChildren(children, mentionDirectory)}
        </blockquote>
      ),
      table: ({ className, ...props }: ComponentPropsWithoutRef<'table'>) => (
        <div className="my-2.5 overflow-x-auto rounded-xl border border-line bg-surface/80">
          <table
            {...props}
            className={cn(
              'w-full border-collapse text-left text-ui',
              className
            )}
          />
        </div>
      ),
      th: ({ className, ...props }: ComponentPropsWithoutRef<'th'>) => (
        <th
          {...props}
          className={cn(
            'border-b border-line bg-line-subtle px-3 py-1.5 font-medium text-ink',
            className
          )}
        />
      ),
      td: ({ className, ...props }: ComponentPropsWithoutRef<'td'>) => (
        <td
          {...props}
          className={cn(
            'border-b border-line-subtle px-3 py-1.5 last:border-b-0',
            className
          )}
        />
      ),
      pre: ({ className, ...props }: ComponentPropsWithoutRef<'pre'>) => (
        <pre
          {...props}
          className={cn(
            'mt-0 mb-2.5 overflow-x-auto rounded-b-xl border border-line bg-surface/90 p-3 font-mono text-ui-sm leading-relaxed text-ink',
            className
          )}
        />
      ),
      code: MarkdownCode,
      a: MarkdownLink,
    }),
    [mentionDirectory]
  );

  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      smooth
      className="text-ui-lg leading-[1.45] break-words text-ink"
      components={components}
      componentsByLanguage={COMPONENTS_BY_LANGUAGE}
    />
  );
}
