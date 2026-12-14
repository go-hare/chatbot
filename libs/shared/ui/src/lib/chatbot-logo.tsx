import { useId } from 'react';

export interface ChatbotLogoProps {
  readonly size?: number;
  readonly className?: string;
  readonly title?: string;
}

/**
 * Geometric Chatbot brand mark combining an open-right "C" chat bubble,
 * human (#17614a) & agent (#8b7cf6) collaboration nodes, and AI spark badge.
 */
export function ChatbotLogo({
  size = 48,
  className,
  title = 'chatbot',
}: ChatbotLogoProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `chatbot-logo-bg-${uid}`;
  const violetId = `chatbot-logo-violet-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={title}
      className={className}
    >
      <defs>
        <linearGradient
          id={bgId}
          x1="16"
          y1="10"
          x2="112"
          y2="118"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#232329" />
          <stop offset="100%" stopColor="#141414" />
        </linearGradient>
        <linearGradient
          id={violetId}
          x1="68"
          y1="24"
          x2="106"
          y2="62"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#8b7cf6" />
          <stop offset="100%" stopColor="#5b47c9" />
        </linearGradient>
      </defs>
      <rect x="8" y="8" width="112" height="112" rx="28" fill={`url(#${bgId})`} />
      <rect
        x="8.75"
        y="8.75"
        width="110.5"
        height="110.5"
        rx="27.25"
        stroke="#ffffff"
        strokeOpacity="0.1"
        strokeWidth="1.5"
      />
      <path
        d="M84.5 47.5C79.4 41.7 71.9 38 63.5 38C47.76 38 35 50.536 35 66C35 72.1 36.98 77.75 40.35 82.35L35.4 94.8C34.6 96.8 36.6 98.7 38.55 97.75L50.8 91.75C54.68 93.2 58.99 94 63.5 94C71.9 94 79.4 90.3 84.5 84.5"
        stroke="#ffffff"
        strokeWidth="13"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="60" cy="66" r="7" fill="#17614a" />
      <circle cx="77" cy="66" r="7" fill="#8b7cf6" />
      <circle cx="94" cy="34" r="13" fill="#141414" />
      <circle cx="94" cy="34" r="10.5" fill={`url(#${violetId})`} />
      <path
        d="M94 27.5L95.6 32.4L100.5 34L95.6 35.6L94 40.5L92.4 35.6L87.5 34L92.4 32.4L94 27.5Z"
        fill="#ffffff"
      />
    </svg>
  );
}
