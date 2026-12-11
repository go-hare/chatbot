import { useId, type ReactElement } from 'react';

export type AgentPlatformKey =
  | 'claude'
  | 'cursor'
  | 'openclaw'
  | 'codex'
  | 'antigravity'
  | 'opencode'
  | 'deepseek'
  | 'kimi'
  | 'qwen'
  | 'glm'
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
  ['opencode', 'opencode'],
  ['open_code', 'opencode'],
  ['open-code', 'opencode'],
  ['codex', 'codex'],
  ['openai', 'codex'],
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['google', 'antigravity'],
  ['deepseek', 'deepseek'],
  ['deep_seek', 'deepseek'],
  ['deep-seek', 'deepseek'],
  ['kimi', 'kimi'],
  ['moonshot', 'kimi'],
  ['qwen', 'qwen'],
  ['tongyi', 'qwen'],
  ['chatglm', 'glm'],
  ['glm', 'glm'],
  ['zhipu', 'glm'],
];

const ANTIGRAVITY_ARCH_PATH =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z';

function ClaudeBrandSvg({ className }: { readonly className?: string }) {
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

function CursorBrandSvg({ className }: { readonly className?: string }) {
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

function OpenClawBrandSvg({ className }: { readonly className?: string }) {
  const idPrefix = useId();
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

function CodexBrandSvg({ className }: { readonly className?: string }) {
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

function AntigravityBrandSvg({ className }: { readonly className?: string }) {
  const idPrefix = useId();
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

function OpenCodeBrandSvg({ className }: { readonly className?: string }) {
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

function DeepSeekBrandSvg({ className }: { readonly className?: string }) {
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

function KimiBrandSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="kimi"
      className={className}
    >
      <g transform="translate(4 4)">
        <path
          d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"
          fill="#1783FF"
        />
        <path
          d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"
          fill="#111827"
        />
      </g>
    </svg>
  );
}

function QwenBrandSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="qwen"
      className={className}
    >
      <g transform="translate(4 4)">
        <path
          d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z"
          fill="#082dff"
        />
      </g>
    </svg>
  );
}

function GlmBrandSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-platform="glm"
      className={className}
    >
      <g transform="translate(4 4)">
        <path
          d="M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 0011.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z"
          fill="#3859FF"
          fillRule="nonzero"
        />
      </g>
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
    render: (className) => <ClaudeBrandSvg className={className} />,
  },
  cursor: {
    key: 'cursor',
    label: 'Cursor',
    surfaceClass: 'bg-[#eef0ff] ring-1 ring-[#4338ca]/15',
    render: (className) => <CursorBrandSvg className={className} />,
  },
  openclaw: {
    key: 'openclaw',
    label: 'OpenClaw',
    surfaceClass: 'bg-[#e5f5ff] ring-1 ring-[#0284c7]/15',
    render: (className) => <OpenClawBrandSvg className={className} />,
  },
  codex: {
    key: 'codex',
    label: 'Codex',
    surfaceClass: 'bg-[#e7f7ef] ring-1 ring-[#10a37f]/15',
    render: (className) => <CodexBrandSvg className={className} />,
  },
  antigravity: {
    key: 'antigravity',
    label: 'Antigravity',
    surfaceClass: 'bg-[#edf2ff] ring-1 ring-[#4f46e5]/15',
    render: (className) => <AntigravityBrandSvg className={className} />,
  },
  opencode: {
    key: 'opencode',
    label: 'OpenCode',
    surfaceClass: 'bg-[#f1f1f2] ring-1 ring-[#211e1e]/12',
    render: (className) => <OpenCodeBrandSvg className={className} />,
  },
  deepseek: {
    key: 'deepseek',
    label: 'DeepSeek',
    surfaceClass: 'bg-[#edf2ff] ring-1 ring-[#4d6bfe]/15',
    render: (className) => <DeepSeekBrandSvg className={className} />,
  },
  kimi: {
    key: 'kimi',
    label: 'Kimi',
    surfaceClass: 'bg-[#eef2ff] ring-1 ring-[#3b82f6]/15',
    render: (className) => <KimiBrandSvg className={className} />,
  },
  qwen: {
    key: 'qwen',
    label: 'Qwen',
    surfaceClass: 'bg-[#f2edff] ring-1 ring-[#615ced]/15',
    render: (className) => <QwenBrandSvg className={className} />,
  },
  glm: {
    key: 'glm',
    label: 'GLM',
    surfaceClass: 'bg-[#eef2ff] ring-1 ring-[#3b5bdb]/15',
    render: (className) => <GlmBrandSvg className={className} />,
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
