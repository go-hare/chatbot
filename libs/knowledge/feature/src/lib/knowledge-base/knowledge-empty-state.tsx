import { cn } from '@chatbot/shared-ui';
import { Upload } from 'lucide-react';

function EmptyKnowledgeIllustration() {
  return (
    <svg
      width="120"
      height="96"
      viewBox="0 0 120 96"
      fill="none"
      aria-hidden="true"
      className="h-[96px] w-[120px] shrink-0 select-none"
    >
      <defs>
        <linearGradient
          id="kb-peach"
          x1="14"
          y1="18"
          x2="58"
          y2="78"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#FFE9DF" />
          <stop offset="1" stopColor="#FFD9C8" />
        </linearGradient>
        <linearGradient
          id="kb-sky"
          x1="62"
          y1="14"
          x2="108"
          y2="78"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#E6F2FF" />
          <stop offset="1" stopColor="#D4E8FF" />
        </linearGradient>
        <linearGradient
          id="kb-lavender"
          x1="34"
          y1="10"
          x2="86"
          y2="84"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#F5EEFF" />
          <stop offset="1" stopColor="#E8DEFF" />
        </linearGradient>
      </defs>

      <ellipse cx="60" cy="84" rx="40" ry="6" fill="#000000" fillOpacity="0.05" />

      <g transform="rotate(-11 36 52)">
        <rect
          x="16"
          y="22"
          width="42"
          height="54"
          rx="10"
          fill="url(#kb-peach)"
          stroke="#FFFFFF"
          strokeWidth="2"
        />
        <rect
          x="24"
          y="34"
          width="22"
          height="4"
          rx="2"
          fill="#E99A7A"
          fillOpacity="0.65"
        />
        <rect
          x="24"
          y="43"
          width="26"
          height="3.5"
          rx="1.75"
          fill="#E99A7A"
          fillOpacity="0.4"
        />
        <rect
          x="24"
          y="51"
          width="18"
          height="3.5"
          rx="1.75"
          fill="#E99A7A"
          fillOpacity="0.4"
        />
      </g>

      <g transform="rotate(10 84 50)">
        <rect
          x="62"
          y="20"
          width="42"
          height="54"
          rx="10"
          fill="url(#kb-sky)"
          stroke="#FFFFFF"
          strokeWidth="2"
        />
        <rect
          x="70"
          y="32"
          width="20"
          height="4"
          rx="2"
          fill="#7AAAE8"
          fillOpacity="0.65"
        />
        <rect
          x="70"
          y="41"
          width="26"
          height="3.5"
          rx="1.75"
          fill="#7AAAE8"
          fillOpacity="0.4"
        />
        <rect
          x="70"
          y="49"
          width="22"
          height="3.5"
          rx="1.75"
          fill="#7AAAE8"
          fillOpacity="0.4"
        />
      </g>

      <g>
        <rect
          x="36"
          y="14"
          width="48"
          height="64"
          rx="12"
          fill="url(#kb-lavender)"
          stroke="#FFFFFF"
          strokeWidth="2.5"
        />
        <rect
          x="45"
          y="25"
          width="18"
          height="14"
          rx="4"
          fill="#FFFFFF"
          fillOpacity="0.88"
        />
        <path
          d="M50 32.5L53 35.5L58.5 29.5"
          stroke="#7C6CF0"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect
          x="45"
          y="46"
          width="30"
          height="4.5"
          rx="2.25"
          fill="#8E7CE8"
          fillOpacity="0.55"
        />
        <rect
          x="45"
          y="55"
          width="24"
          height="3.5"
          rx="1.75"
          fill="#8E7CE8"
          fillOpacity="0.35"
        />
        <rect
          x="45"
          y="63"
          width="16"
          height="3.5"
          rx="1.75"
          fill="#8E7CE8"
          fillOpacity="0.35"
        />
      </g>
    </svg>
  );
}

export interface KnowledgeEmptyStateProps {
  readonly isDragOver: boolean;
  readonly onUploadClick: () => void;
}

export function KnowledgeEmptyState({
  isDragOver,
  onUploadClick,
}: KnowledgeEmptyStateProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-4 py-8">
      <div
        className={cn(
          'kb-empty flex w-full max-w-[420px] flex-col items-center rounded-[24px] border-[1.5px] px-4 py-6 text-center transition-colors',
          isDragOver
            ? 'border-dashed border-[#7c6cf0] bg-[#f6f4ff]'
            : 'border-transparent'
        )}
      >
        <EmptyKnowledgeIllustration />
        <h2 className="kb-empty-t mt-3 text-[20px] font-semibold tracking-[-0.015em] text-[#141414]">
          这里还没有资料
        </h2>
        <p className="kb-empty-p mt-1.5 text-[14.5px] leading-[1.5] text-[#5f5f64]">
          把文档、规范或素材放进群知识库，群里的 Agent 随时都能直接读取参考。
        </p>
        <button
          type="button"
          onClick={onUploadClick}
          className="kb-empty-go mt-[18px] inline-flex h-[42px] cursor-pointer items-center gap-2 rounded-full bg-[#141414] px-5 text-[15px] font-semibold text-white transition-colors hover:bg-[#2a2a2e]"
        >
          <Upload className="h-4 w-4" />
          <span>上传文件</span>
        </button>
      </div>
    </div>
  );
}
