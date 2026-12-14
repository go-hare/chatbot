export interface ChatbotLogoProps {
  size?: number;
  className?: string;
  title?: string;
}

export function ChatbotLogo({
  size = 24,
  className,
  title = 'ChatBot',
}: ChatbotLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={title}
      className={className ? `shrink-0 ${className}` : 'shrink-0'}
    >
      <rect x="8" y="8" width="112" height="112" rx="28" fill="#18181d" />
      <path
        d="M36 8H92C107.464 8 120 20.536 120 36V64H8V36C8 20.536 20.536 8 36 8Z"
        fill="#ffffff"
        fillOpacity="0.045"
      />
      <rect
        x="8.75"
        y="8.75"
        width="110.5"
        height="110.5"
        rx="27.25"
        stroke="#ffffff"
        strokeOpacity="0.14"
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
      <circle cx="94" cy="34" r="13" fill="#18181d" />
      <circle cx="94" cy="34" r="10.5" fill="#7360e8" />
      <path
        d="M94 27.5L95.6 32.4L100.5 34L95.6 35.6L94 40.5L92.4 35.6L87.5 34L92.4 32.4L94 27.5Z"
        fill="#ffffff"
      />
    </svg>
  );
}
