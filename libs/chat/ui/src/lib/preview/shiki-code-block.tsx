import { useEffect, useRef, useState } from 'react';
import { cn } from '@chatbot/shared-ui';
import { Check, Copy } from 'lucide-react';
import type { BundledLanguage, HighlighterGeneric, ThemedToken } from 'shiki';

const SHIKI_THEME = 'github-light' as const;

type WebBundledLanguage =
  | 'typescript'
  | 'tsx'
  | 'javascript'
  | 'jsx'
  | 'python'
  | 'json'
  | 'yaml'
  | 'bash'
  | 'shell'
  | 'sql'
  | 'css'
  | 'html'
  | 'markdown'
  | 'java'
  | 'c'
  | 'cpp'
  | 'xml'
  | 'csv';

type ExtraBundledLanguage = 'go' | 'diff' | 'rust';

type SupportedShikiLanguage = WebBundledLanguage | ExtraBundledLanguage;

const LANGUAGE_ALIASES: Readonly<Record<string, SupportedShikiLanguage>> = {
  typescript: 'typescript',
  ts: 'typescript',
  cts: 'typescript',
  mts: 'typescript',
  tsx: 'tsx',
  javascript: 'javascript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  go: 'go',
  golang: 'go',
  python: 'python',
  py: 'python',
  json: 'json',
  jsonc: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  bash: 'bash',
  sh: 'bash',
  zsh: 'bash',
  shell: 'shell',
  shellscript: 'shell',
  sql: 'sql',
  css: 'css',
  html: 'html',
  htm: 'html',
  markdown: 'markdown',
  md: 'markdown',
  diff: 'diff',
  patch: 'diff',
  rust: 'rust',
  rs: 'rust',
  java: 'java',
  c: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  xml: 'xml',
  svg: 'xml',
  csv: 'csv',
};

const EXTRA_LANGUAGES: ReadonlySet<ExtraBundledLanguage> = new Set([
  'go',
  'diff',
  'rust',
]);

export function normalizeCodeLanguage(
  language?: string
): SupportedShikiLanguage | null {
  if (!language) {
    return null;
  }
  const normalized = language.trim().toLowerCase();
  return LANGUAGE_ALIASES[normalized] ?? null;
}

type CachedHighlighter = HighlighterGeneric<BundledLanguage, typeof SHIKI_THEME>;

let cachedHighlighterPromise: Promise<CachedHighlighter> | null = null;
const loadedLanguagePromises = new Map<string, Promise<void>>();

async function getShikiHighlighter(): Promise<CachedHighlighter> {
  if (!cachedHighlighterPromise) {
    cachedHighlighterPromise = import('shiki/bundle/web').then(
      async ({ createHighlighter }) =>
        (await createHighlighter({
          themes: [SHIKI_THEME],
          langs: [],
        })) as unknown as CachedHighlighter
    );
  }
  return cachedHighlighterPromise;
}

async function ensureLanguageLoaded(
  highlighter: CachedHighlighter,
  language: SupportedShikiLanguage
): Promise<void> {
  if (highlighter.getLoadedLanguages().includes(language)) {
    return;
  }

  const existing = loadedLanguagePromises.get(language);
  if (existing) {
    await existing;
    return;
  }

  const loadPromise = (async () => {
    if (EXTRA_LANGUAGES.has(language as ExtraBundledLanguage)) {
      const { bundledLanguages } = await import('shiki/langs');
      const loader = bundledLanguages[language];
      if (loader) {
        await highlighter.loadLanguage(loader);
      }
      return;
    }
    await highlighter.loadLanguage(language);
  })();

  loadedLanguagePromises.set(language, loadPromise);
  try {
    await loadPromise;
  } catch (error) {
    loadedLanguagePromises.delete(language);
    throw error;
  }
}

interface HighlightResult {
  readonly key: string;
  readonly lines: readonly (readonly ThemedToken[])[];
}

export interface ShikiCodeBlockProps {
  readonly code: string;
  readonly language?: string;
  readonly title?: string;
  readonly streaming?: boolean;
  readonly showHeader?: boolean;
  readonly maxHeightClass?: string;
  readonly className?: string;
}

export function ShikiCodeBlock({
  code,
  language,
  title,
  streaming = false,
  showHeader = true,
  maxHeightClass,
  className,
}: ShikiCodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [highlight, setHighlight] = useState<HighlightResult | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const resolvedLanguage = normalizeCodeLanguage(language);
  const displayLanguage = (language?.trim() || 'text').toLowerCase();
  const requestKey = `${resolvedLanguage ?? 'plain'}:${code}`;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (streaming || !resolvedLanguage || !code) {
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const highlighter = await getShikiHighlighter();
        if (cancelled) {
          return;
        }
        await ensureLanguageLoaded(highlighter, resolvedLanguage);
        if (cancelled) {
          return;
        }
        const tokenized = highlighter.codeToTokens(code, {
          lang: resolvedLanguage,
          theme: SHIKI_THEME,
        });
        if (!cancelled) {
          setHighlight({
            key: requestKey,
            lines: tokenized.tokens,
          });
        }
      } catch {
        // Fallback cleanly to plain monospace code block when shiki is unavailable.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, requestKey, resolvedLanguage, streaming]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard unavailable in restricted contexts.
    }
  };

  const activeLines =
    !streaming && highlight?.key === requestKey ? highlight.lines : null;

  return (
    <div
      data-slot="shiki-code-block"
      data-language={displayLanguage}
      className={cn(
        'flex flex-col overflow-hidden rounded-item border border-line bg-surface',
        className
      )}
    >
      {showHeader ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-surface-muted/80 px-3 py-1.5 text-2xs font-medium text-ink-muted">
          <div className="flex min-w-0 items-center gap-2">
            {title ? (
              <span className="truncate text-ink-strong">{title}</span>
            ) : null}
            <span className="shrink-0 font-mono tracking-tight uppercase text-ink-muted">
              {displayLanguage}
            </span>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-status-online" />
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
      ) : null}

      <pre
        className={cn(
          'm-0 overflow-auto bg-surface p-3.5 font-mono text-ui-sm leading-relaxed text-ink',
          maxHeightClass
        )}
      >
        <code className="block min-w-max font-mono">
          {activeLines
            ? activeLines.map((line, lineIndex) => (
                <span key={lineIndex} className="block">
                  {line.length === 0
                    ? '\n'
                    : line.map((token, tokenIndex) => (
                        <span
                          key={tokenIndex}
                          style={{
                            color: token.color,
                            fontStyle:
                              token.fontStyle && (token.fontStyle & 1) !== 0
                                ? 'italic'
                                : undefined,
                            fontWeight:
                              token.fontStyle && (token.fontStyle & 2) !== 0
                                ? 600
                                : undefined,
                            textDecoration:
                              token.fontStyle && (token.fontStyle & 4) !== 0
                                ? 'underline'
                                : undefined,
                          }}
                        >
                          {token.content}
                        </span>
                      ))}
                </span>
              ))
            : code}
        </code>
      </pre>
    </div>
  );
}
