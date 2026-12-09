import type { IssueStatusIcon } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';

export interface IssueStatusIconBadgeProps {
  readonly icon: IssueStatusIcon;
  readonly color: string;
  readonly className?: string;
}

export function IssueStatusIconBadge({
  icon,
  color,
  className,
}: IssueStatusIconBadgeProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={cn('h-4 w-4 shrink-0', className)}
    >
      {icon === 'dotted' ? (
        <circle
          cx="8"
          cy="8"
          r="5.5"
          stroke={color}
          strokeWidth="1.6"
          strokeDasharray="2.2 2.2"
        />
      ) : null}

      {icon === 'circle' ? (
        <circle cx="8" cy="8" r="5.5" stroke={color} strokeWidth="1.6" />
      ) : null}

      {icon === 'half' ? (
        <>
          <circle cx="8" cy="8" r="5.5" stroke={color} strokeWidth="1.6" />
          <path d="M8 2.5A5.5 5.5 0 0 1 8 13.5Z" fill={color} />
        </>
      ) : null}

      {icon === 'three_quarters' ? (
        <>
          <circle cx="8" cy="8" r="5.5" stroke={color} strokeWidth="1.6" />
          <path d="M8 2.5A5.5 5.5 0 1 1 2.5 8H8Z" fill={color} />
        </>
      ) : null}

      {icon === 'check' ? (
        <>
          <circle cx="8" cy="8" r="6" fill={color} />
          <path
            d="M5.2 8.2L7.1 10.1L10.9 6.1"
            stroke="white"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : null}

      {icon === 'slash' ? (
        <>
          <circle cx="8" cy="8" r="5.5" stroke={color} strokeWidth="1.6" />
          <path
            d="M4.5 11.5L11.5 4.5"
            stroke={color}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      ) : null}

      {icon === 'cross' ? (
        <>
          <circle cx="8" cy="8" r="5.5" stroke={color} strokeWidth="1.6" />
          <path
            d="M5.6 5.6L10.4 10.4M10.4 5.6L5.6 10.4"
            stroke={color}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      ) : null}
    </svg>
  );
}
