import { useId, type ReactElement } from 'react';

export type AgentPlatformKey =
  | 'claude'
  | 'cursor'
  | 'openclaw'
  | 'codex'
  | 'antigravity'
  | 'default';

export interface AgentPlatformIconSpec {
  readonly key: AgentPlatformKey;
  readonly label: string;
  readonly surfaceClass: string;
  readonly render: (className?: string) => ReactElement;
}

const PLATFORM_ALIASES: readonly (readonly [string, AgentPlatformKey])[] = [
  ['claude_code', 'claude'],
  ['claude-code', 'claude'],
  ['claude', 'claude'],
  ['anthropic', 'claude'],
  ['cursor', 'cursor'],
  ['openclaw', 'openclaw'],
  ['open_claw', 'openclaw'],
  ['open-claw', 'openclaw'],
  ['codex', 'codex'],
  ['openai', 'codex'],
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['google', 'antigravity'],
];

function ClaudeMascotSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="claude"
      shapeRendering="crispEdges"
      className={className}
    >
      <rect x="4" y="12" width="3" height="4" fill="#d97757" />
      <rect x="25" y="12" width="3" height="4" fill="#d97757" />
      <rect x="7" y="9" width="18" height="10" fill="#d97757" />
      <rect x="11" y="11" width="2" height="3" fill="#231b18" />
      <rect x="19" y="11" width="2" height="3" fill="#231b18" />
      <rect x="8" y="19" width="2" height="4" fill="#c86444" />
      <rect x="12" y="19" width="2" height="4" fill="#c86444" />
      <rect x="18" y="19" width="2" height="4" fill="#c86444" />
      <rect x="22" y="19" width="2" height="4" fill="#c86444" />
    </svg>
  );
}

function CursorCubeSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="cursor"
      className={className}
    >
      <path d="M16 5 L25.5 10.5 L6.5 10.5 Z" fill="#c7d2fe" />
      <path d="M6.5 10.5 L25.5 10.5 L16 16 Z" fill="#818cf8" />
      <path d="M6.5 10.5 L16 16 L16 27 L6.5 21.5 Z" fill="#4338ca" />
      <path d="M16 16 L25.5 10.5 L16 27 Z" fill="#312e81" />
      <path d="M25.5 10.5 L25.5 21.5 L16 27 Z" fill="#1e1b4b" />
    </svg>
  );
}

function OpenClawMascotSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="openclaw"
      className={className}
    >
      <path
        d="M10.5 14 L7.5 11.2"
        stroke="#0284c7"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M21.5 14 L24.5 11.2"
        stroke="#0284c7"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M4.5 9.6 C4.5 6.8 7.3 5.4 9.8 6.8 L8 8.9 L10.2 9.6 C9.1 11.9 4.5 12.1 4.5 9.6 Z"
        fill="#38bdf8"
      />
      <path
        d="M27.5 9.6 C27.5 6.8 24.7 5.4 22.2 6.8 L24 8.9 L21.8 9.6 C22.9 11.9 27.5 12.1 27.5 9.6 Z"
        fill="#38bdf8"
      />
      <rect x="9.5" y="21" width="2" height="3.5" rx="1" fill="#0284c7" />
      <rect x="13" y="21.4" width="2" height="3.5" rx="1" fill="#0284c7" />
      <rect x="17" y="21.4" width="2" height="3.5" rx="1" fill="#0284c7" />
      <rect x="20.5" y="21" width="2" height="3.5" rx="1" fill="#0284c7" />
      <rect x="8" y="12" width="16" height="10" rx="5" fill="#0284c7" />
      <rect x="11" y="17.2" width="10" height="3.2" rx="1.6" fill="#38bdf8" />
      <circle cx="13" cy="15.3" r="1.45" fill="#0c2340" />
      <circle cx="19" cy="15.3" r="1.45" fill="#0c2340" />
    </svg>
  );
}

const CODEX_PETAL_ANGLES = [0, 60, 120, 180, 240, 300] as const;

function CodexBlossomSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="codex"
      className={className}
    >
      <g
        stroke="#10a37f"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {CODEX_PETAL_ANGLES.map((angle) => (
          <path
            key={angle}
            d="M16 12.2 L16 7.5 C16 5.6 18.2 4.6 19.8 5.6 L23 7.5 C24.6 8.5 24.6 10.8 23 11.8 L19.3 14"
            transform={`rotate(${angle} 16 16)`}
          />
        ))}
      </g>
      <polygon
        points="16,12.5 19,14.25 19,17.75 16,19.5 13,17.75 13,14.25"
        stroke="#0f5132"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function AntigravitySparkleSvg({ className }: { readonly className?: string }) {
  const gradientId = useId();
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="antigravity"
      className={className}
    >
      <defs>
        <linearGradient
          id={gradientId}
          x1="4"
          y1="4"
          x2="28"
          y2="28"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#2563eb" />
          <stop offset="52%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#a855f7" />
        </linearGradient>
      </defs>
      <path
        d="M16 4 C16.8 11.4 20.6 15.2 28 16 C20.6 16.8 16.8 20.6 16 28 C15.2 20.6 11.4 16.8 4 16 C11.4 15.2 15.2 11.4 16 4 Z"
        fill={`url(#${gradientId})`}
      />
      <path
        d="M16 10 C16.4 13.6 18.4 15.6 22 16 C18.4 16.4 16.4 18.4 16 22 C15.6 18.4 13.6 16.4 10 16 C13.6 15.6 15.6 13.6 16 10 Z"
        fill="#ffffff"
        fillOpacity="0.28"
      />
    </svg>
  );
}

function DefaultSparkleSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="default"
      className={className}
    >
      <path
        d="M15 6.5 C15.7 12.1 18.4 14.8 24 15.5 C18.4 16.2 15.7 18.9 15 24.5 C14.3 18.9 11.6 16.2 6 15.5 C11.6 14.8 14.3 12.1 15 6.5 Z"
        fill="#7c3aed"
      />
      <path
        d="M23.5 6 C23.8 8.1 24.9 9.2 27 9.5 C24.9 9.8 23.8 10.9 23.5 13 C23.2 10.9 22.1 9.8 20 9.5 C22.1 9.2 23.2 8.1 23.5 6 Z"
        fill="#a78bfa"
      />
      <circle cx="22.5" cy="22.5" r="1.8" fill="#a78bfa" />
    </svg>
  );
}

export const PLATFORM_ICON_REGISTRY: Readonly<
  Record<AgentPlatformKey, AgentPlatformIconSpec>
> = {
  claude: {
    key: 'claude',
    label: 'Claude',
    surfaceClass: 'bg-[#fdebe3] ring-1 ring-[#d97757]/15',
    render: (className) => <ClaudeMascotSvg className={className} />,
  },
  cursor: {
    key: 'cursor',
    label: 'Cursor',
    surfaceClass: 'bg-[#eef0ff] ring-1 ring-[#4338ca]/15',
    render: (className) => <CursorCubeSvg className={className} />,
  },
  openclaw: {
    key: 'openclaw',
    label: 'OpenClaw',
    surfaceClass: 'bg-[#e5f5ff] ring-1 ring-[#0284c7]/15',
    render: (className) => <OpenClawMascotSvg className={className} />,
  },
  codex: {
    key: 'codex',
    label: 'Codex',
    surfaceClass: 'bg-[#e7f7ef] ring-1 ring-[#10a37f]/15',
    render: (className) => <CodexBlossomSvg className={className} />,
  },
  antigravity: {
    key: 'antigravity',
    label: 'Antigravity',
    surfaceClass: 'bg-[#edf2ff] ring-1 ring-[#4f46e5]/15',
    render: (className) => <AntigravitySparkleSvg className={className} />,
  },
  default: {
    key: 'default',
    label: 'AI Agent',
    surfaceClass: 'bg-[#f3effd] ring-1 ring-[#7c3aed]/15',
    render: (className) => <DefaultSparkleSvg className={className} />,
  },
};

export function resolveAgentPlatformKey(
  platform?: string,
  ...fallbacks: readonly (string | undefined)[]
): AgentPlatformKey {
  const candidates = [platform, ...fallbacks]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  for (const candidate of candidates) {
    for (const [alias, key] of PLATFORM_ALIASES) {
      if (candidate === alias) {
        return key;
      }
    }
    for (const [alias, key] of PLATFORM_ALIASES) {
      if (candidate.includes(alias)) {
        return key;
      }
    }
  }

  return 'default';
}

export function pickAgentAvatarSurface(
  platform?: string,
  ...fallbacks: readonly (string | undefined)[]
): string {
  const key = resolveAgentPlatformKey(platform, ...fallbacks);
  return PLATFORM_ICON_REGISTRY[key].surfaceClass;
}

export interface AgentPlatformIconProps {
  readonly platform?: string;
  readonly className?: string;
}

export function AgentPlatformIcon({
  platform,
  className,
}: AgentPlatformIconProps) {
  const key = resolveAgentPlatformKey(platform);
  return PLATFORM_ICON_REGISTRY[key].render(className);
}
