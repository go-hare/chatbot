import { Fragment, useMemo, type ReactNode } from 'react';
import { cn } from '@chatbot/shared-ui';
import { MermaidDiagram } from './mermaid-diagram';
import { ShikiCodeBlock } from './shiki-code-block';

type MarkdownBlock =
  | { readonly type: 'heading'; readonly level: number; readonly text: string }
  | { readonly type: 'code'; readonly language: string; readonly code: string }
  | { readonly type: 'blockquote'; readonly lines: readonly string[] }
  | {
      readonly type: 'list';
      readonly ordered: boolean;
      readonly items: readonly {
        readonly text: string;
        readonly checked?: boolean;
      }[];
    }
  | {
      readonly type: 'table';
      readonly headers: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly type: 'hr' }
  | { readonly type: 'paragraph'; readonly text: string };

function isSafeLinkHref(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('#')
  );
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) {
    return false;
  }
  const cells = splitTableRow(trimmed);
  return (
    cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
  );
}

export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^(`{3,}|~{3,})\s*([^\s]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1] ?? '```';
      const fenceChar = fenceMarker[0] ?? '`';
      const language = (fenceMatch[2] ?? '').trim().toLowerCase();
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const current = lines[index] ?? '';
        if (current.trim().startsWith(fenceChar.repeat(3))) {
          index += 1;
          break;
        }
        codeLines.push(current);
        index += 1;
      }
      blocks.push({
        type: 'code',
        language,
        code: codeLines.join('\n'),
      });
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? '#';
      const headingText = headingMatch[2] ?? '';
      blocks.push({
        type: 'heading',
        level: hashes.length,
        text: headingText.trim(),
      });
      index += 1;
      continue;
    }

    // GFM Table
    if (
      trimmed.includes('|') &&
      index + 1 < lines.length &&
      isTableSeparator(lines[index + 1] ?? '')
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length) {
        const rowLine = lines[index] ?? '';
        if (!rowLine.trim() || !rowLine.includes('|')) {
          break;
        }
        rows.push(splitTableRow(rowLine));
        index += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const current = (lines[index] ?? '').trim();
        if (!current.startsWith('>')) {
          break;
        }
        quoteLines.push(current.replace(/^>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered or ordered list
    const unorderedMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
    const orderedMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (unorderedMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch);
      const items: { readonly text: string; readonly checked?: boolean }[] = [];
      while (index < lines.length) {
        const current = (lines[index] ?? '').trim();
        const match = ordered
          ? /^\d+\.\s+(.*)$/.exec(current)
          : /^[-*+]\s+(.*)$/.exec(current);
        if (!match) {
          break;
        }
        const rawItem = match[1] ?? '';
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(rawItem);
        if (!ordered && taskMatch) {
          const mark = taskMatch[1] ?? '';
          items.push({
            checked: mark.toLowerCase() === 'x',
            text: taskMatch[2] ?? '',
          });
        } else {
          items.push({ text: rawItem });
        }
        index += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph
    const paragraphLines: string[] = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] ?? '';
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        /^(`{3,}|~{3,})/.test(nextTrimmed) ||
        /^#{1,6}\s+/.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        /^[-*+]\s+/.test(nextTrimmed) ||
        /^\d+\.\s+/.test(nextTrimmed) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed)
      ) {
        break;
      }
      paragraphLines.push(next);
      index += 1;
    }
    blocks.push({
      type: 'paragraph',
      text: paragraphLines.join('\n'),
    });
  }

  return blocks;
}

const INLINE_PATTERN =
  /(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*]+\*)/g;

function renderInlineMarkdown(text: string): ReactNode {
  const parts = text.split(INLINE_PATTERN);
  return parts.map((segment, index) => {
    if (!segment) {
      return null;
    }

    if (segment.startsWith('`') && segment.endsWith('`') && segment.length > 2) {
      return (
        <code
          key={index}
          className="rounded-md border border-line-subtle bg-surface-muted px-1.5 py-0.5 font-mono text-ui-xs text-ink"
        >
          {segment.slice(1, -1)}
        </code>
      );
    }

    const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(segment);
    if (linkMatch) {
      const label = linkMatch[1] ?? '';
      const href = linkMatch[2] ?? '';
      if (isSafeLinkHref(href)) {
        return (
          <a
            key={index}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className="text-brand-violet underline decoration-brand-violet/40 underline-offset-2 transition-opacity hover:opacity-75"
          >
            {label}
          </a>
        );
      }
      return <Fragment key={index}>{label}</Fragment>;
    }

    if (
      (segment.startsWith('**') && segment.endsWith('**')) ||
      (segment.startsWith('__') && segment.endsWith('__'))
    ) {
      return (
        <strong key={index} className="font-semibold text-ink">
          {segment.slice(2, -2)}
        </strong>
      );
    }

    if (segment.startsWith('~~') && segment.endsWith('~~')) {
      return (
        <del key={index} className="text-ink-muted line-through">
          {segment.slice(2, -2)}
        </del>
      );
    }

    if (segment.startsWith('*') && segment.endsWith('*') && segment.length > 2) {
      return (
        <em key={index} className="italic">
          {segment.slice(1, -1)}
        </em>
      );
    }

    return <Fragment key={index}>{segment}</Fragment>;
  });
}

export interface StandaloneMarkdownProps {
  readonly content: string;
  readonly className?: string;
}

export function StandaloneMarkdown({
  content,
  className,
}: StandaloneMarkdownProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  return (
    <div
      data-slot="standalone-markdown"
      className={cn(
        'space-y-3 text-ui-base leading-relaxed break-words text-ink',
        className
      )}
    >
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'heading': {
            const headingClasses: Readonly<Record<number, string>> = {
              1: 'border-b border-line-subtle pb-1.5 text-lg font-semibold text-ink',
              2: 'text-base font-semibold text-ink',
              3: 'text-ui-lg font-semibold text-ink',
              4: 'text-ui-base font-semibold text-ink-strong',
              5: 'text-ui-md font-semibold text-ink-secondary',
              6: 'text-ui-sm font-semibold text-ink-muted',
            };
            const Tag = `h${Math.min(6, Math.max(1, block.level))}` as
              | 'h1'
              | 'h2'
              | 'h3'
              | 'h4'
              | 'h5'
              | 'h6';
            return (
              <Tag
                key={index}
                className={headingClasses[block.level] ?? headingClasses[3]}
              >
                {renderInlineMarkdown(block.text)}
              </Tag>
            );
          }

          case 'code': {
            if (block.language === 'mermaid') {
              return <MermaidDiagram key={index} code={block.code} />;
            }
            return (
              <ShikiCodeBlock
                key={index}
                code={block.code}
                language={block.language || 'text'}
              />
            );
          }

          case 'blockquote':
            return (
              <blockquote
                key={index}
                className="border-l-2 border-line-strong bg-surface-tint/60 py-1 pr-3 pl-3 text-ui-md text-ink-secondary"
              >
                {block.lines.map((quoteLine, qIndex) => (
                  <p key={qIndex} className="mb-1 last:mb-0">
                    {renderInlineMarkdown(quoteLine)}
                  </p>
                ))}
              </blockquote>
            );

          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag
                key={index}
                className={cn(
                  'space-y-1 pl-5',
                  block.ordered ? 'list-decimal' : 'list-disc'
                )}
              >
                {block.items.map((item, iIndex) => (
                  <li key={iIndex} className="text-ink">
                    {item.checked !== undefined ? (
                      <span className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={item.checked}
                          readOnly
                          aria-label={item.text}
                          className="h-3.5 w-3.5 accent-brand-violet"
                        />
                        <span>{renderInlineMarkdown(item.text)}</span>
                      </span>
                    ) : (
                      renderInlineMarkdown(item.text)
                    )}
                  </li>
                ))}
              </ListTag>
            );
          }

          case 'table':
            return (
              <div
                key={index}
                className="overflow-x-auto rounded-item border border-line bg-surface"
              >
                <table className="w-full border-collapse text-left text-ui-sm">
                  <thead>
                    <tr className="border-b border-line bg-surface-muted/80">
                      {block.headers.map((header, hIndex) => (
                        <th
                          key={hIndex}
                          className="px-3 py-2 font-medium text-ink"
                        >
                          {renderInlineMarkdown(header)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIndex) => (
                      <tr
                        key={rIndex}
                        className="border-b border-line-subtle last:border-b-0"
                      >
                        {row.map((cell, cIndex) => (
                          <td key={cIndex} className="px-3 py-2 text-ink">
                            {renderInlineMarkdown(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'hr':
            return <hr key={index} className="border-line" />;

          case 'paragraph':
            return (
              <p key={index} className="whitespace-pre-wrap text-ink">
                {renderInlineMarkdown(block.text)}
              </p>
            );

          default:
            return null;
        }
      })}
    </div>
  );
}
