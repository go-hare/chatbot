import {
  Children,
  Fragment,
  createContext,
  isValidElement,
  useContext,
  useEffect,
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
import {
  getDesktopBridge,
  parseLocalFileUrl,
} from '@chatbot/shared-util-desktop';
import type { PreviewItem, Sender } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { Check, Copy, Image as ImageIcon, PanelRightOpen } from 'lucide-react';
import remarkGfm from 'remark-gfm';
import {
  MermaidDiagram,
  buildLocalFilePreviewItem,
  extractLocalFileBasename,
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

const REMARK_PLUGINS = [remarkGfm];
const PRECEDING_NON_MENTION_CHAR_RE = /[\p{L}\p{N}._+\-/\\@]/u;
const FOLLOWING_DOMAIN_CONTINUATION_RE = /^\.[\p{L}\p{N}]/u;

const mentionRegexCache = new WeakMap<MentionDirectory, RegExp>();

function compileMentionRegex(directory: MentionDirectory): RegExp {
  const allTokens = [...directory.agentTokens, ...directory.humanTokens]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  const tokenPattern =
    allTokens.length > 0
      ? `@(?:(?:${allTokens.map(escapeRegex).join('|')})(?![A-Za-z0-9_-])|[\\p{L}\\p{N}_-]+)`
      : '@[\\p{L}\\p{N}_-]+';

  return new RegExp(tokenPattern, 'giu');
}

function getMentionRegex(directory: MentionDirectory): RegExp {
  let cached = mentionRegexCache.get(directory);
  if (!cached) {
    cached = compileMentionRegex(directory);
    mentionRegexCache.set(directory, cached);
  }
  return cached;
}

export function highlightMentionsInString(
  text: string,
  directory: MentionDirectory,
  compiledRegex?: RegExp
): ReactNode {
  if (!text.includes('@')) {
    return text;
  }

  const regex = compiledRegex ?? getMentionRegex(directory);
  regex.lastIndex = 0;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let matchCount = 0;

  for (const match of text.matchAll(regex)) {
    const matched = match[0];
    const start = match.index ?? 0;
    const end = start + matched.length;
    const prevChar = start > 0 ? text[start - 1] : '';
    const afterText = text.slice(end);
    const nextChar = afterText[0] ?? '';

    const invalidBefore =
      prevChar !== '' && PRECEDING_NON_MENTION_CHAR_RE.test(prevChar);
    const invalidAfter =
      nextChar === '/' ||
      nextChar === '\\' ||
      nextChar === '@' ||
      FOLLOWING_DOMAIN_CONTINUATION_RE.test(afterText);

    if (invalidBefore || invalidAfter) {
      continue;
    }

    if (start > lastIndex) {
      nodes.push(
        <Fragment key={`t-${lastIndex}`}>
          {text.slice(lastIndex, start)}
        </Fragment>
      );
    }

    const handle = matched.slice(1).toLowerCase();
    const isHuman = directory.humanTokens.some(
      (token) => handle === token || handle.startsWith(`${token} `)
    );

    nodes.push(
      <span
        key={`m-${start}`}
        className={cn(
          'font-medium',
          isHuman ? 'text-emerald-600' : 'text-sky-600'
        )}
      >
        {matched}
      </span>
    );
    lastIndex = end;
    matchCount += 1;
  }

  if (matchCount === 0) {
    return text;
  }

  if (lastIndex < text.length) {
    nodes.push(
      <Fragment key={`t-${lastIndex}`}>{text.slice(lastIndex)}</Fragment>
    );
  }

  return nodes;
}

function highlightMentionsInChildren(
  children: ReactNode,
  directory: MentionDirectory,
  compiledRegex?: RegExp
): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === 'string') {
      return highlightMentionsInString(child, directory, compiledRegex);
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
    <div className="mt-2.5 flex items-center justify-between rounded-t-xl border border-b-0 border-line bg-surface/45 px-3 py-1.5 text-2xs font-medium text-ink-muted">
      <span className="font-mono tracking-tight uppercase">
        {language || 'text'}
      </span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="在侧边栏预览"
          onClick={handlePreview}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs text-ink-muted transition-colors hover:bg-ink/[0.05] hover:text-ink"
        >
          <PanelRightOpen className="h-3 w-3" />
          <span>预览</span>
        </button>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs text-ink-muted transition-colors hover:bg-ink/[0.05] hover:text-ink"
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
        'rounded-md border border-line-subtle bg-ink/[0.045] px-1.5 py-0.5 font-mono text-ui-sm text-ink',
        className
      )}
    />
  );
}

const SAFE_MARKDOWN_PROTOCOL_RE = /^(https?|ircs?|mailto|xmpp)$/i;

function markdownUrlTransform(value: string): string {
  if (parseLocalFileUrl(value) !== null) {
    return value;
  }
  const colon = value.indexOf(':');
  const questionMark = value.indexOf('?');
  const numberSign = value.indexOf('#');
  const slash = value.indexOf('/');

  if (
    colon === -1 ||
    (slash !== -1 && colon > slash) ||
    (questionMark !== -1 && colon > questionMark) ||
    (numberSign !== -1 && colon > numberSign) ||
    SAFE_MARKDOWN_PROTOCOL_RE.test(value.slice(0, colon))
  ) {
    return value;
  }

  return '';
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
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }

    const localPath = parseLocalFileUrl(href);
    if (localPath !== null) {
      event.preventDefault();
      const label = extractNodeText(children).trim();
      const displayTitle = label && label !== href ? label : undefined;
      openPreview(buildLocalFilePreviewItem(localPath, displayTitle), {
        preview: false,
      });
      return;
    }

    if (!isHttpWebUrl(href)) {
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

type LocalMarkdownImageState =
  | { readonly path: string; readonly status: 'ready'; readonly dataUrl: string }
  | { readonly path: string; readonly status: 'error' };

function MarkdownImage({
  className,
  src,
  alt,
  ...props
}: ComponentPropsWithoutRef<'img'>) {
  const localPath = typeof src === 'string' ? parseLocalFileUrl(src) : null;
  const hasPreviewProvider = useHasPreviewProvider();
  const { openPreview } = usePreview();
  const [loadState, setLoadState] = useState<LocalMarkdownImageState | null>(
    null
  );

  useEffect(() => {
    if (localPath === null) {
      return;
    }

    let cancelled = false;
    const readLocalFile = getDesktopBridge().readLocalFile;
    if (typeof readLocalFile !== 'function') {
      setLoadState({ path: localPath, status: 'error' });
      return;
    }

    void (async () => {
      try {
        const result = await readLocalFile(localPath);
        if (cancelled) {
          return;
        }
        if (result.ok && result.dataUrl) {
          setLoadState({
            path: localPath,
            status: 'ready',
            dataUrl: result.dataUrl,
          });
          return;
        }
        setLoadState({ path: localPath, status: 'error' });
      } catch {
        if (!cancelled) {
          setLoadState({ path: localPath, status: 'error' });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [localPath]);

  if (localPath !== null) {
    const activeState =
      loadState && loadState.path === localPath ? loadState : null;
    const displayName = alt?.trim() || extractLocalFileBasename(localPath);
    const handleOpenLocalFile = () => {
      if (!hasPreviewProvider) {
        return;
      }
      openPreview(
        buildLocalFilePreviewItem(localPath, alt?.trim() || undefined),
        { preview: false }
      );
    };

    if (!activeState) {
      return (
        <span
          data-slot="markdown-local-image-loading"
          role="status"
          aria-label={`正在加载 ${displayName}`}
          className="my-2 inline-flex h-28 w-44 animate-pulse items-center justify-center rounded-xl border border-line bg-ink/[0.04]"
        />
      );
    }

    if (activeState.status === 'ready') {
      return (
        <button
          type="button"
          onClick={handleOpenLocalFile}
          aria-label={`预览图片 ${displayName}`}
          data-slot="markdown-local-image"
          className={cn(
            'my-2 inline-block max-w-full rounded-xl p-0 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-violet',
            hasPreviewProvider ? 'cursor-pointer' : 'cursor-default'
          )}
        >
          <img
            src={activeState.dataUrl}
            alt={alt ?? displayName}
            className={cn(
              'block max-h-80 max-w-full rounded-xl border border-line object-contain transition-opacity hover:opacity-95',
              className
            )}
          />
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={handleOpenLocalFile}
        data-slot="markdown-local-image-fallback"
        className={cn(
          'my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-ink/[0.04] px-2.5 py-1 text-ui-xs font-medium text-ink-secondary transition-colors',
          hasPreviewProvider
            ? 'cursor-pointer hover:bg-ink/[0.07] hover:text-ink'
            : 'cursor-default'
        )}
      >
        <ImageIcon
          className="h-3.5 w-3.5 shrink-0 text-ink-muted"
          aria-hidden="true"
        />
        <span className="truncate">{displayName}</span>
      </button>
    );
  }

  return (
    <img
      {...props}
      src={src}
      alt={alt}
      className={cn(
        'my-2 max-h-80 max-w-full rounded-xl border border-line object-contain',
        className
      )}
    />
  );
}

export function MarkdownText() {
  const mentionDirectory = useContext(MentionDirectoryContext);
  const mentionRegex = useMemo(
    () => getMentionRegex(mentionDirectory),
    [mentionDirectory]
  );

  const components = useMemo(
    () => ({
      CodeHeader,
      p: ({ className, children, ...props }: ComponentPropsWithoutRef<'p'>) => (
        <p {...props} className={cn('mb-2 last:mb-0', className)}>
          {highlightMentionsInChildren(
            children,
            mentionDirectory,
            mentionRegex
          )}
        </p>
      ),
      li: ({
        className,
        children,
        ...props
      }: ComponentPropsWithoutRef<'li'>) => (
        <li {...props} className={className}>
          {highlightMentionsInChildren(
            children,
            mentionDirectory,
            mentionRegex
          )}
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
          {highlightMentionsInChildren(
            children,
            mentionDirectory,
            mentionRegex
          )}
        </blockquote>
      ),
      table: ({ className, ...props }: ComponentPropsWithoutRef<'table'>) => (
        <div className="my-2.5 overflow-x-auto rounded-xl border border-line bg-surface/50">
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
            'mt-0 mb-2.5 overflow-x-auto rounded-b-xl border border-line bg-surface/55 p-3 font-mono text-ui-sm leading-relaxed text-ink',
            className
          )}
        />
      ),
      code: MarkdownCode,
      a: MarkdownLink,
      img: MarkdownImage,
    }),
    [mentionDirectory, mentionRegex]
  );

  return (
    <MarkdownTextPrimitive
      remarkPlugins={REMARK_PLUGINS}
      urlTransform={markdownUrlTransform}
      smooth
      className="text-ui-lg leading-[1.45] break-words text-ink"
      components={components}
      componentsByLanguage={COMPONENTS_BY_LANGUAGE}
    />
  );
}
