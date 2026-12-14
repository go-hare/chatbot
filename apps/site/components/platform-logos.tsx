import { useId, type ReactElement } from 'react';

export type PlatformKey =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'opencode'
  | 'deepseek'
  | 'cursor'
  | 'openclaw';

const ANTIGRAVITY_ARCH_PATH =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z';

interface LogoSvgProps {
  readonly className?: string;
}

export function ClaudeLogo({ className }: LogoSvgProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="claude"
      className={className}
    >
      <g transform="translate(4 4)">
        <path
          d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
          fill="#D97757"
          fillRule="nonzero"
        />
      </g>
    </svg>
  );
}

export function CodexLogo({ className }: LogoSvgProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="codex"
      className={className}
    >
      <g transform="translate(4 4)">
        <path
          d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"
          fill="#10a37f"
          fillRule="evenodd"
        />
      </g>
    </svg>
  );
}

export function AntigravityLogo({ className }: LogoSvgProps) {
  const idPrefix = useId().replace(/:/g, '');
  const greenGradId = `${idPrefix}-green`;
  const yellowGradId = `${idPrefix}-yellow`;
  const redGradId = `${idPrefix}-red`;

  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="antigravity"
      className={className}
    >
      <defs>
        <radialGradient
          id={greenGradId}
          cx="2"
          cy="10"
          r="11"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#00B95C" />
          <stop offset="55%" stopColor="#00B95C" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#00B95C" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          id={yellowGradId}
          cx="9.5"
          cy="2"
          r="9.5"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FBBC04" />
          <stop offset="55%" stopColor="#FBBC04" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          id={redGradId}
          cx="18.5"
          cy="5.5"
          r="9.5"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FC413D" />
          <stop offset="55%" stopColor="#FC413D" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#FC413D" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g transform="translate(4 4)">
        <path d={ANTIGRAVITY_ARCH_PATH} fill="#3186FF" />
        <path d={ANTIGRAVITY_ARCH_PATH} fill={`url(#${greenGradId})`} />
        <path d={ANTIGRAVITY_ARCH_PATH} fill={`url(#${yellowGradId})`} />
        <path d={ANTIGRAVITY_ARCH_PATH} fill={`url(#${redGradId})`} />
      </g>
    </svg>
  );
}

export function OpenCodeLogo({ className }: LogoSvgProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="opencode"
      className={className}
    >
      <g transform="translate(4 4)">
        <path d="M16 12H8v6h8v-6z" fill="#a8a6a3" />
        <path
          d="M16 6H8v12h8V6zm4 16H4V2h16v20z"
          fill="#211e1e"
          fillRule="evenodd"
        />
      </g>
    </svg>
  );
}

export function DeepSeekLogo({ className }: LogoSvgProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="deepseek"
      className={className}
    >
      <g transform="translate(4 4)">
        <path
          d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z"
          fill="#4D6BFE"
        />
      </g>
    </svg>
  );
}

export function CursorLogo({ className }: LogoSvgProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="cursor"
      className={className}
    >
      <g transform="translate(4 4)">
        <path
          d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z"
          fill="#26251e"
          fillRule="evenodd"
        />
      </g>
    </svg>
  );
}

export function OpenClawLogo({ className }: LogoSvgProps) {
  const idPrefix = useId().replace(/:/g, '');
  const bodyGradId = `${idPrefix}-body`;
  const leftClawGradId = `${idPrefix}-left`;
  const rightClawGradId = `${idPrefix}-right`;

  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="openclaw"
      className={className}
    >
      <defs>
        <linearGradient
          id={bodyGradId}
          x1="-.659"
          x2="27.023"
          y1=".458"
          y2="22.855"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#FF4D4D" />
          <stop offset="1" stopColor="#991B1B" />
        </linearGradient>
        <linearGradient
          id={leftClawGradId}
          x1="0"
          x2="4.311"
          y1="9.672"
          y2="14.949"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#FF4D4D" />
          <stop offset="1" stopColor="#991B1B" />
        </linearGradient>
        <linearGradient
          id={rightClawGradId}
          x1="19.385"
          x2="24.399"
          y1="9.953"
          y2="14.462"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#FF4D4D" />
          <stop offset="1" stopColor="#991B1B" />
        </linearGradient>
      </defs>
      <g transform="translate(4 4)">
        <path
          d="M12 2.568c-6.33 0-9.495 5.275-9.495 9.495 0 4.22 3.165 8.44 6.33 9.494v2.11h2.11v-2.11s1.055.422 2.11 0v2.11h2.11v-2.11c3.165-1.055 6.33-5.274 6.33-9.494S18.33 2.568 12 2.568z"
          fill={`url(#${bodyGradId})`}
        />
        <path
          d="M3.56 9.953C.396 8.898-.66 11.008.396 13.118c1.055 2.11 3.164 1.055 4.22-1.055.632-1.477 0-2.11-1.056-2.11z"
          fill={`url(#${leftClawGradId})`}
        />
        <path
          d="M20.44 9.953c3.164-1.055 4.22 1.055 3.164 3.165-1.055 2.11-3.164 1.055-4.22-1.055-.632-1.477 0-2.11 1.056-2.11z"
          fill={`url(#${rightClawGradId})`}
        />
        <path
          d="M5.507 1.875c.476-.285 1.036-.233 1.615.037.577.27 1.223.774 1.937 1.488a.316.316 0 01-.447.447c-.693-.693-1.279-1.138-1.757-1.361-.475-.222-.795-.205-1.022-.069a.317.317 0 01-.326-.542zM16.877 1.913c.58-.27 1.14-.323 1.616-.038a.317.317 0 01-.326.542c-.227-.136-.547-.153-1.022.069-.478.223-1.064.668-1.756 1.361a.316.316 0 11-.448-.447c.714-.714 1.36-1.218 1.936-1.487z"
          fill="#FF4D4D"
        />
        <path
          d="M8.835 9.109a1.266 1.266 0 100-2.532 1.266 1.266 0 000 2.532zM15.165 9.109a1.266 1.266 0 100-2.532 1.266 1.266 0 000 2.532z"
          fill="#050810"
        />
        <path
          d="M9.046 8.16a.527.527 0 100-1.056.527.527 0 000 1.055zM15.376 8.16a.527.527 0 100-1.055.527.527 0 000 1.054z"
          fill="#00E5CC"
        />
      </g>
    </svg>
  );
}

export interface PlatformSpec {
  readonly key: PlatformKey;
  readonly label: string;
  readonly shortName: string;
  readonly surfaceClass: string;
  readonly render: (className?: string) => ReactElement;
}

export const PLATFORM_SPECS: Readonly<Record<PlatformKey, PlatformSpec>> = {
  claude: {
    key: 'claude',
    label: 'Claude Code',
    shortName: 'Claude',
    surfaceClass: 'bg-[#fdebe3] ring-1 ring-[#d97757]/20 dark:bg-[#3a241e] dark:ring-[#f09574]/25',
    render: (className) => <ClaudeLogo className={className} />,
  },
  codex: {
    key: 'codex',
    label: 'Codex',
    shortName: 'Codex',
    surfaceClass: 'bg-[#e7f7ef] ring-1 ring-[#10a37f]/20 dark:bg-[#17322a] dark:ring-[#4adeb7]/25',
    render: (className) => <CodexLogo className={className} />,
  },
  antigravity: {
    key: 'antigravity',
    label: 'Antigravity',
    shortName: 'Antigravity',
    surfaceClass: 'bg-[#edf2ff] ring-1 ring-[#4f46e5]/20 dark:bg-[#232642] dark:ring-[#818cf8]/25',
    render: (className) => <AntigravityLogo className={className} />,
  },
  opencode: {
    key: 'opencode',
    label: 'OpenCode',
    shortName: 'OpenCode',
    surfaceClass: 'bg-[#f1f1f2] ring-1 ring-[#211e1e]/15 dark:bg-[#e7e7ec] dark:ring-white/20',
    render: (className) => <OpenCodeLogo className={className} />,
  },
  deepseek: {
    key: 'deepseek',
    label: 'DeepSeek',
    shortName: 'DeepSeek',
    surfaceClass: 'bg-[#edf2ff] ring-1 ring-[#4d6bfe]/20 dark:bg-[#1d2542] dark:ring-[#6b85ff]/25',
    render: (className) => <DeepSeekLogo className={className} />,
  },
  cursor: {
    key: 'cursor',
    label: 'Cursor',
    shortName: 'Cursor',
    surfaceClass: 'bg-[#eef0ff] ring-1 ring-[#4338ca]/15 dark:bg-[#e8eaf7] dark:ring-white/20',
    render: (className) => <CursorLogo className={className} />,
  },
  openclaw: {
    key: 'openclaw',
    label: 'OpenClaw',
    shortName: 'OpenClaw',
    surfaceClass: 'bg-[#e5f5ff] ring-1 ring-[#0284c7]/20 dark:bg-[#1c2b3a] dark:ring-[#38bdf8]/25',
    render: (className) => <OpenClawLogo className={className} />,
  },
};

export const SUPPORTED_PLATFORMS: readonly PlatformSpec[] = [
  PLATFORM_SPECS.claude,
  PLATFORM_SPECS.codex,
  PLATFORM_SPECS.antigravity,
  PLATFORM_SPECS.opencode,
  PLATFORM_SPECS.deepseek,
  PLATFORM_SPECS.cursor,
  PLATFORM_SPECS.openclaw,
];

export function PlatformLogo({
  platform,
  className = 'h-4 w-4',
}: {
  readonly platform: PlatformKey;
  readonly className?: string;
}) {
  return PLATFORM_SPECS[platform].render(className);
}

const BADGE_SIZES = {
  xs: { outer: 'h-5 w-5', icon: 'h-3.5 w-3.5', dot: 'h-1.5 w-1.5 -right-0.5 -bottom-0.5' },
  sm: { outer: 'h-7 w-7', icon: 'h-4 w-4', dot: 'h-2 w-2 right-0 bottom-0' },
  md: { outer: 'h-9 w-9', icon: 'h-5 w-5', dot: 'h-2.5 w-2.5 -right-0.5 -bottom-0.5' },
} as const;

export function PlatformAvatarBadge({
  platform,
  size = 'sm',
  online = false,
  className = '',
}: {
  readonly platform: PlatformKey;
  readonly size?: keyof typeof BADGE_SIZES;
  readonly online?: boolean;
  readonly className?: string;
}) {
  const spec = PLATFORM_SPECS[platform];
  const dim = BADGE_SIZES[size];

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full ${dim.outer} ${spec.surfaceClass} ${className}`}
      title={online ? `${spec.label} · 待命` : spec.label}
    >
      {spec.render(dim.icon)}
      {online && (
        <span
          aria-hidden="true"
          className={`absolute rounded-full bg-[var(--cb-status-online)] ring-2 ring-[var(--cb-surface-window)] ${dim.dot}`}
        />
      )}
    </span>
  );
}
