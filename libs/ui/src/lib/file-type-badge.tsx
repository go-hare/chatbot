import { cn } from '@heroui/react';

export interface FileTypeBadgeSpec {
  readonly label: string;
  readonly color: string;
  readonly softClassName: string;
}

interface FileTypeTone {
  readonly color: string;
  readonly softClassName: string;
  readonly label?: string;
}

const PDF_TONE: FileTypeTone = {
  color: '#e5484d',
  softClassName: 'bg-[#ffeef0] text-[#d6336c]',
};

const TEXT_TONE: FileTypeTone = {
  color: '#3b82f6',
  softClassName: 'bg-[#eef0ff] text-[#4c5fd5]',
};

const CODE_TONE: FileTypeTone = {
  color: '#6d5bd0',
  softClassName: 'bg-[#e8f4ff] text-[#0c7cd5]',
};

const SHEET_TONE: FileTypeTone = {
  color: '#16a34a',
  softClassName: 'bg-[#e7f8ef] text-[#0f8a5f]',
};

const ARCHIVE_TONE: FileTypeTone = {
  color: '#d97706',
  softClassName: 'bg-[#fff4e5] text-[#b45309]',
};

const DOC_TONE: FileTypeTone = {
  color: '#2563eb',
  softClassName: 'bg-[#eaf2ff] text-[#2563eb]',
};

const SLIDE_TONE: FileTypeTone = {
  color: '#ea580c',
  softClassName: 'bg-[#fff0e6] text-[#c2410c]',
};

const IMAGE_TONE: FileTypeTone = {
  label: 'IMG',
  color: '#c2257c',
  softClassName: 'bg-[#fcebf5] text-[#c2257c]',
};

const FALLBACK_TONE: FileTypeTone = {
  color: '#6e6e73',
  softClassName: 'bg-[#f1f2f5] text-[#525660]',
};

const FILE_TYPE_REGISTRY: Readonly<Record<string, FileTypeTone>> = {
  PDF: PDF_TONE,
  MD: { ...TEXT_TONE, label: 'MD' },
  MARKDOWN: { ...TEXT_TONE, label: 'MD' },
  TXT: TEXT_TONE,
  JSON: CODE_TONE,
  TS: CODE_TONE,
  TSX: CODE_TONE,
  JS: CODE_TONE,
  GO: CODE_TONE,
  YAML: CODE_TONE,
  YML: CODE_TONE,
  CSV: SHEET_TONE,
  XLS: { ...SHEET_TONE, label: 'XLS' },
  XLSX: { ...SHEET_TONE, label: 'XLS' },
  ZIP: ARCHIVE_TONE,
  TAR: ARCHIVE_TONE,
  GZ: ARCHIVE_TONE,
  DOC: DOC_TONE,
  DOCX: DOC_TONE,
  PPT: SLIDE_TONE,
  PPTX: SLIDE_TONE,
  PNG: IMAGE_TONE,
  JPG: IMAGE_TONE,
  JPEG: IMAGE_TONE,
  WEBP: IMAGE_TONE,
  GIF: IMAGE_TONE,
  SVG: IMAGE_TONE,
};

export function resolveFileTypeBadge(
  filename: string,
  mimeType?: string
): FileTypeBadgeSpec {
  const trimmed = filename.trim();
  const lastDot = trimmed.lastIndexOf('.');
  const rawExt =
    lastDot > 0 && lastDot < trimmed.length - 1
      ? trimmed.slice(lastDot + 1).toUpperCase()
      : '';

  const matched = FILE_TYPE_REGISTRY[rawExt];
  if (matched) {
    return {
      label: matched.label ?? rawExt.slice(0, 4),
      color: matched.color,
      softClassName: matched.softClassName,
    };
  }

  if (mimeType?.startsWith('image/')) {
    return {
      label: 'IMG',
      color: IMAGE_TONE.color,
      softClassName: IMAGE_TONE.softClassName,
    };
  }

  return {
    label: rawExt ? rawExt.slice(0, 4) : 'FILE',
    color: FALLBACK_TONE.color,
    softClassName: FALLBACK_TONE.softClassName,
  };
}

export interface FileTypeBadgeProps {
  readonly filename: string;
  readonly mimeType?: string;
  readonly variant?: 'solid' | 'soft';
  readonly className?: string;
}

export function FileTypeBadge({
  filename,
  mimeType,
  variant = 'solid',
  className,
}: FileTypeBadgeProps) {
  const badge = resolveFileTypeBadge(filename, mimeType);

  if (variant === 'soft') {
    return (
      <span
        data-file-ext-badge={badge.label}
        className={cn(
          'flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] font-mono text-[10px] font-bold tracking-tight uppercase select-none',
          badge.softClassName,
          className
        )}
      >
        {badge.label}
      </span>
    );
  }

  return (
    <span
      data-file-ext-badge={badge.label}
      style={{ backgroundColor: badge.color }}
      className={cn(
        'flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[9px] text-[10px] font-bold tracking-tight text-white uppercase select-none',
        className
      )}
    >
      {badge.label}
    </span>
  );
}
