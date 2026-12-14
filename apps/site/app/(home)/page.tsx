import Image from 'next/image';
import Link from 'next/link';
import {
  AppWindow,
  ArrowUpRight,
  Bell,
  BookOpen,
  CalendarClock,
  Check,
  CheckCheck,
  Download,
  FileText,
  FolderKanban,
  Globe,
  Kanban,
  Laptop,
  Lock,
  Palette,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  UserCheck,
} from 'lucide-react';
import { ChatbotLogo } from '@/components/chatbot-logo';
import { CopyCommandButton } from '@/components/copy-command-button';
import { FaqAccordion } from '@/components/faq-accordion';
import {
  PlatformAvatarBadge,
  SUPPORTED_PLATFORMS,
  type PlatformKey,
} from '@/components/platform-logos';
import { WorkspaceShowcase } from '@/components/workspace-showcase';
import { appName, macDownloadUrl, webAppBaseUrl, winDownloadUrl } from '@/lib/shared';

interface HeroCharacter {
  readonly name: string;
  readonly src: string;
  readonly offsetClass: string;
}

const HERO_ROLE_CHIPS = [
  '💻 开发者',
  '🧩 产品经理',
  '🏗️ 架构师',
  '🔬 研究者',
  '🎨 前端工程师',
  '🚀 独立开发者',
  '📊 数据分析',
  '⚙️ 运维工程师',
  '📝 技术写作',
  '🛡️ 安全评审',
] as const;

const HERO_CHARACTERS: readonly HeroCharacter[] = [
  { name: 'Claude', src: '/agents/claude.webp', offsetClass: 'md:translate-y-4' },
  { name: 'Codex', src: '/agents/gpt.webp', offsetClass: 'md:translate-y-8' },
  { name: 'Antigravity', src: '/agents/gemini.webp', offsetClass: 'md:translate-y-1' },
  { name: 'DeepSeek', src: '/agents/deepseek.webp', offsetClass: 'md:-translate-y-3' },
  { name: 'Qwen', src: '/agents/qwen.webp', offsetClass: 'md:translate-y-5' },
  { name: 'Kimi', src: '/agents/kimi.webp', offsetClass: 'md:translate-y-0' },
  { name: 'GLM', src: '/agents/glm.webp', offsetClass: 'md:translate-y-6' },
];

interface ScenarioCard {
  readonly id: string;
  readonly role: string;
  readonly groupName: string;
  readonly title: string;
  readonly gradientVar: string;
  readonly platforms: readonly PlatformKey[];
  readonly previewChip: string;
  readonly previewMeta: string;
}

const SCENARIO_CARDS: readonly ScenarioCard[] = [
  {
    id: 'arch-review',
    role: '后端 & 架构师',
    groupName: '架构评审群',
    title: '发代码与规格 PDF，让多个 Agent 先交叉审查一遍',
    gradientVar: 'var(--cb-scenario-1)',
    platforms: ['claude', 'codex', 'deepseek'],
    previewChip: 'gateway-auth-spec.pdf',
    previewMeta: 'PDF.js 14 页 · Diff 对照',
  },
  {
    id: 'frontend-qa',
    role: '前端工程师',
    groupName: '前端走查台',
    title: '右侧原生浏览器一键授权接管，点击定位直接复现',
    gradientVar: 'var(--cb-scenario-2)',
    platforms: ['antigravity', 'claude', 'codex'],
    previewChip: 'staging.app/pricing',
    previewMeta: 'WebContentsView · 授权接管',
  },
  {
    id: 'daily-cron',
    role: '研发团队',
    groupName: '每日巡检群',
    title: '用自然语言通过 MCP 建定时任务，晨会前自动汇总未读',
    gradientVar: 'var(--cb-scenario-3)',
    platforms: ['claude', 'opencode', 'deepseek'],
    previewChip: '09:30 自动巡检',
    previewMeta: '持久化 Cron · 群未读摘要',
  },
  {
    id: 'multi-board',
    role: '技术负责人',
    groupName: '跨空间看板',
    title: '个人空间与团队组织任务统一收口，直连群聊现场',
    gradientVar: 'var(--cb-scenario-4)',
    platforms: ['codex', 'antigravity', 'claude'],
    previewChip: '团队组织 · 研发实验室',
    previewMeta: '自定义列 · 直连群上下文',
  },
];

const FEATURE_POLISH_PILLS = [
  { icon: CheckCheck, label: '真人已读回执 & 1v1 单聊' },
  { icon: UserCheck, label: '跨组织好友审核' },
  { icon: Palette, label: '角色立绘 / 极简图标双风格' },
  { icon: Laptop, label: '柔雾丝光 / 纯白 / 暗黑四套主题' },
  { icon: Bell, label: '原生 macOS 系统通知' },
  { icon: RefreshCw, label: '自托管一键版本更新' },
] as const;

const COMPARISON_ROWS = [
  {
    dimension: '本地仓库、CLI 与工具链',
    legacy: '没接入',
    chatbot: '各自带着本机 CLI',
  },
  {
    dimension: '真人同事与 AI 的上下文',
    legacy: '彻底隔离',
    chatbot: '同群 @提及 & 已读回执',
  },
  {
    dimension: '网页、PDF 与代码对照',
    legacy: '反复切屏',
    chatbot: '右侧原生多标签画布',
  },
  {
    dimension: '讨论沉淀、巡检与交付',
    legacy: '没有闭环',
    chatbot: '知识库 + Cron + 看板',
  },
  {
    dimension: '代码仓库与 API 密钥边界',
    legacy: '云端托管',
    chatbot: '100% 本地回环不离机',
  },
] as const;

const PRIVACY_BOUNDARY_ROWS = [
  {
    item: '仓库源码与 Git 历史',
    badge: '仅存本机',
    kind: 'local' as const,
  },
  {
    item: 'API Key 与环境变量',
    badge: '本地钥匙串',
    kind: 'local' as const,
  },
  {
    item: '127.0.0.1 回环鉴权',
    badge: '仅本机访问',
    kind: 'local' as const,
  },
  {
    item: '群聊结论与知识库文档',
    badge: '按群授权共享',
    kind: 'shared' as const,
  },
] as const;

const DAEMON_RUNTIMES: readonly {
  readonly name: string;
  readonly label: string;
  readonly platform: PlatformKey;
}[] = [
  { name: 'claude', label: 'Claude Code', platform: 'claude' },
  { name: 'codex', label: 'Codex', platform: 'codex' },
  { name: 'antigravity', label: 'Antigravity', platform: 'antigravity' },
  { name: 'opencode', label: 'OpenCode', platform: 'opencode' },
];

export default function HomePage() {
  return (
    <main className="flex flex-1 flex-col bg-[var(--cb-surface)] text-[var(--cb-ink)]">
      {/* 1. Hero Stage (Seamless from y = 0) + Real WorkspaceShowcase */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden="true"
          className="cb-hero-aura pointer-events-none absolute inset-x-0 top-0 h-[860px]"
        />

        <div className="relative mx-auto flex max-w-6xl flex-col items-center px-6 pt-28 pb-16 text-center md:pt-36 md:pb-24">
          <h1 className="max-w-4xl text-4xl font-bold tracking-[-0.035em] text-[var(--cb-ink)] sm:text-[58px] sm:leading-[1.12]">
            人类与多 Agent，
            <br />
            聚在同一个工作台
          </h1>

          <div className="mt-6 max-w-[700px] space-y-1.5 text-[15.5px] leading-[1.78] text-[var(--cb-ink-secondary)] sm:text-[17px]">
            <p>
              真人同事与你常用的本地 AI Agent 组成团队：同群协作、互相核对、沉淀知识库。
            </p>
            <p className="font-semibold text-[var(--cb-ink)]">
              <span className="cb-marker-highlight">
                本地优先，代码与 API 密钥永远留在你本机
              </span>
            </p>
          </div>

          {/* Auto-scrolling Role Marquee */}
          <div className="cb-marquee-mask mt-7 w-full max-w-[680px] overflow-hidden py-1.5">
            <div className="cb-marquee-track items-center gap-2.5">
              {HERO_ROLE_CHIPS.map((role) => (
                <span
                  key={role}
                  className="cb-card-shadow inline-flex shrink-0 items-center rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/92 px-3.5 py-1.5 text-[13px] font-medium text-[var(--cb-ink-strong)]"
                >
                  {role}
                </span>
              ))}
              {HERO_ROLE_CHIPS.map((role) => (
                <span
                  key={`dup-${role}`}
                  aria-hidden="true"
                  className="cb-card-shadow inline-flex shrink-0 items-center rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/92 px-3.5 py-1.5 text-[13px] font-medium text-[var(--cb-ink-strong)]"
                >
                  {role}
                </span>
              ))}
            </div>
          </div>

          {/* Chunky Rounded-Full CTA Row */}
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <a
              href={macDownloadUrl}
              download
              className="cb-cta-shadow inline-flex h-[50px] items-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-7 text-[14.5px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
            >
              <Download className="h-4 w-4" />
              <span>下载 macOS 版</span>
            </a>
            <a
              href={winDownloadUrl}
              download
              className="cb-cta-shadow inline-flex h-[50px] items-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-7 text-[14.5px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
            >
              <Download className="h-4 w-4" />
              <span>下载 Windows 版</span>
            </a>
            <a
              href={webAppBaseUrl}
              className="cb-cta-secondary-shadow inline-flex h-[50px] items-center gap-2 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] px-7 text-[14.5px] font-medium text-[var(--cb-ink)] transition hover:bg-[var(--cb-surface-muted)]"
            >
              <Globe className="h-4 w-4 text-[var(--cb-ink-secondary)]" />
              <span>进入 Web 工作台</span>
            </a>
            <Link
              href="/docs/quick-start"
              className="cb-cta-secondary-shadow inline-flex h-[50px] items-center gap-2 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] px-7 text-[14.5px] font-medium text-[var(--cb-ink)] transition hover:bg-[var(--cb-surface-muted)]"
            >
              <BookOpen className="h-4 w-4 text-[var(--cb-ink-secondary)]" />
              <span>阅读快速开始</span>
            </Link>
          </div>

          {/* Staggered Floating Character Showcase Row */}
          <div className="mt-12 w-full max-w-5xl md:mt-16">
            <div className="flex flex-wrap items-end justify-center gap-x-6 gap-y-8 pb-6 md:grid md:grid-cols-7 md:gap-4 md:pb-12">
              {HERO_CHARACTERS.map((char) => (
                <div
                  key={char.name}
                  className={`group flex flex-col items-center transition-transform duration-300 hover:-translate-y-1.5 ${char.offsetClass}`}
                >
                  <div className="relative flex h-24 w-24 items-end justify-center sm:h-28 sm:w-28">
                    <Image
                      src={char.src}
                      alt={`${char.name} Agent 角色立绘`}
                      width={112}
                      height={112}
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <span
                    aria-hidden="true"
                    className="mt-1 h-2.5 w-14 rounded-full bg-[var(--cb-char-shadow)] blur-[5px] transition-transform duration-300 group-hover:scale-90"
                  />
                  <span className="mt-2 text-[12px] font-medium text-[var(--cb-ink-muted)]">
                    {char.name}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Real Retina Desktop Screenshots */}
          <WorkspaceShowcase />
        </div>
      </section>

      {/* 2. Use Scenarios — 4-col Crisp Cards */}
      <section className="cb-section-aura relative py-20 md:py-28">
        <div className="mx-auto max-w-6xl px-6">
          <div className="text-center">
            <span className="inline-flex items-center rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
              使用场景
            </span>
            <h2 className="mt-4 text-3xl font-bold tracking-[-0.03em] text-[var(--cb-ink)] sm:text-[42px] sm:leading-[1.15]">
              大家用 {appName} 做什么
            </h2>
          </div>

          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {SCENARIO_CARDS.map((card) => (
              <div
                key={card.id}
                className="cb-card-shadow flex flex-col overflow-hidden rounded-[24px] border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] transition hover:border-[var(--cb-line-strong)]"
              >
                <div
                  className="relative flex h-[176px] flex-col justify-between overflow-hidden p-3.5"
                  style={{ background: card.gradientVar }}
                >
                  {/* Subtle Crisp UI Preview Silhouette */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/80 px-2.5 py-1 font-mono text-[10.5px] font-medium text-[var(--cb-ink-strong)] backdrop-blur-sm">
                      {card.id === 'arch-review' && (
                        <FileText className="h-3 w-3 text-[var(--cb-brand-claude)]" />
                      )}
                      {card.id === 'frontend-qa' && (
                        <Globe className="h-3 w-3 text-[var(--cb-brand-violet)]" />
                      )}
                      {card.id === 'daily-cron' && (
                        <CalendarClock className="h-3 w-3 text-[var(--cb-brand-human)]" />
                      )}
                      {card.id === 'multi-board' && (
                        <Kanban className="h-3 w-3 text-[var(--cb-brand-codex)]" />
                      )}
                      <span className="truncate">{card.previewChip}</span>
                    </span>
                  </div>

                  <div className="my-auto px-1 text-left">
                    <div className="inline-block rounded-lg bg-[var(--cb-surface-elevated)]/65 px-2.5 py-1 text-[11px] font-medium text-[var(--cb-ink-secondary)] backdrop-blur-xs">
                      {card.previewMeta}
                    </div>
                  </div>

                  {/* Floating Group Avatar Pill Badge */}
                  <div className="cb-inner-card-shadow flex items-center gap-2.5 rounded-[16px] border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/95 px-3 py-2 backdrop-blur-md">
                    <div className="flex shrink-0 -space-x-1.5">
                      {card.platforms.map((platform) => (
                        <PlatformAvatarBadge
                          key={platform}
                          platform={platform}
                          size="xs"
                          className="ring-2 ring-[var(--cb-surface-elevated)]"
                        />
                      ))}
                    </div>
                    <div className="min-w-0 text-left">
                      <div className="truncate text-[12px] font-semibold text-[var(--cb-ink)]">
                        {card.groupName}
                      </div>
                      <div className="flex items-center gap-1 text-[10.5px] text-[var(--cb-ink-muted)]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
                        <span>3 个 Agent 在协作</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-1 flex-col p-5 text-left">
                  <span className="text-[12.5px] font-medium text-[var(--cb-ink-muted)]">
                    {card.role}
                  </span>
                  <h3 className="mt-1.5 text-[16px] font-bold leading-[1.45] tracking-tight text-[var(--cb-ink)]">
                    {card.title}
                  </h3>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 3. How It Works — 3-col Signature Pastel Cards */}
      <section className="py-20 md:py-28">
        <div className="mx-auto max-w-6xl px-6">
          <div className="text-center">
            <span className="inline-flex items-center rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
              怎么用
            </span>
            <h2 className="mt-4 text-3xl font-bold tracking-[-0.03em] text-[var(--cb-ink)] sm:text-[42px] sm:leading-[1.15]">
              三步就能用起来
            </h2>
          </div>

          <div className="mt-12 grid gap-6 lg:grid-cols-3">
            {/* Step 1 — Peach */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-peach)] p-7 text-left">
              <div>
                <span className="cb-card-shadow inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--cb-surface-elevated)] text-[13.5px] font-bold text-[var(--cb-ink)]">
                  1
                </span>
                <h3 className="mt-5 text-[20px] font-bold tracking-tight text-[var(--cb-ink)]">
                  启动守护进程，接入本机 Agent
                </h3>
                <p className="mt-2.5 text-[14px] leading-[1.7] text-[var(--cb-ink-secondary)]">
                  在本机运行 Go chatbot-daemon，经 127.0.0.1 回环鉴权直连已安装的 Agent CLI。
                </p>
              </div>

              <div className="cb-inner-card-shadow mt-7 space-y-3 rounded-[20px] bg-[var(--cb-surface-elevated)] p-4">
                <div className="truncate rounded-full bg-[var(--cb-surface-inverse)] px-3.5 py-2 font-mono text-[11.5px] text-[var(--cb-ink-inverse)]">
                  $ chatbot-daemon --port 7900
                </div>
                <div className="divide-y divide-[var(--cb-line-subtle)]">
                  {(
                    [
                      { key: 'claude', label: 'Claude Code' },
                      { key: 'codex', label: 'Codex' },
                      { key: 'antigravity', label: 'Antigravity' },
                    ] as const
                  ).map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between py-2 first:pt-1 last:pb-0"
                    >
                      <span className="inline-flex items-center gap-2 text-[12.5px] font-medium text-[var(--cb-ink-strong)]">
                        <PlatformAvatarBadge platform={item.key} size="xs" />
                        <span>{item.label}</span>
                      </span>
                      <span className="rounded-full bg-[var(--cb-status-online-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-status-online-ink)]">
                        已连接
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Step 2 — Lavender */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-lavender)] p-7 text-left">
              <div>
                <span className="cb-card-shadow inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--cb-surface-elevated)] text-[13.5px] font-bold text-[var(--cb-ink)]">
                  2
                </span>
                <h3 className="mt-5 text-[20px] font-bold tracking-tight text-[var(--cb-ink)]">
                  建群加好友，分好工
                </h3>
                <p className="mt-2.5 text-[14px] leading-[1.7] text-[var(--cb-ink-secondary)]">
                  拉真人同事与多平台 Agent 进同一个群，支持跨组织好友申请审核与 1v1 单聊。
                </p>
              </div>

              <div className="cb-inner-card-shadow mt-7 space-y-3 rounded-[20px] bg-[var(--cb-surface-elevated)] p-4">
                <div className="flex items-center justify-between border-b border-[var(--cb-line-subtle)] pb-2.5 text-[12px]">
                  <span className="font-semibold text-[var(--cb-ink)]">
                    产品与研发协作群
                  </span>
                  <span className="text-[11px] text-[var(--cb-ink-muted)]">
                    真人 + 3 Agent
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cb-brand-human-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--cb-brand-human)]">
                    <CheckCheck className="h-3 w-3" />
                    <span>苏宁 · 真人已读</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cb-bubble-claude)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--cb-brand-claude)]">
                    <span>@Claude · 审查</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cb-bubble-codex)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--cb-brand-codex)]">
                    <span>@Codex · 单测</span>
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-[12px] bg-[var(--cb-surface-muted)] px-3 py-2 text-[11.5px]">
                  <span className="text-[var(--cb-ink-secondary)]">
                    跨组织好友申请
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--cb-status-online-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--cb-status-online-ink)]">
                    <Check className="h-2.5 w-2.5 stroke-[2.8]" />
                    <span>已通过</span>
                  </span>
                </div>
              </div>
            </div>

            {/* Step 3 — Sky */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-sky)] p-7 text-left">
              <div>
                <span className="cb-card-shadow inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--cb-surface-elevated)] text-[13.5px] font-bold text-[var(--cb-ink)]">
                  3
                </span>
                <h3 className="mt-5 text-[20px] font-bold tracking-tight text-[var(--cb-ink)]">
                  画布对照，看板收口交付
                </h3>
                <p className="mt-2.5 text-[14px] leading-[1.7] text-[var(--cb-ink-secondary)]">
                  右侧原生多标签画布对照网页与 PDF，结论自动沉淀到知识库与多空间任务看板。
                </p>
              </div>

              <div className="cb-inner-card-shadow mt-7 space-y-3 rounded-[20px] bg-[var(--cb-surface-elevated)] p-4">
                <div className="flex items-center justify-between gap-2 rounded-full bg-[var(--cb-surface-muted)] px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <div className="flex -space-x-1.5">
                      <PlatformAvatarBadge
                        platform="claude"
                        size="xs"
                        className="ring-2 ring-[var(--cb-surface-muted)]"
                      />
                      <PlatformAvatarBadge
                        platform="codex"
                        size="xs"
                        className="ring-2 ring-[var(--cb-surface-muted)]"
                      />
                      <PlatformAvatarBadge
                        platform="antigravity"
                        size="xs"
                        className="ring-2 ring-[var(--cb-surface-muted)]"
                      />
                    </div>
                    <span className="text-[12px] font-semibold text-[var(--cb-ink)]">
                      架构评审群
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--cb-status-online-ink)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
                    <span>讨论中</span>
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <span className="rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-2.5 py-1 text-[11px] font-medium text-[var(--cb-ink-strong)]">
                    PDF.js 14 页
                  </span>
                  <span className="rounded-full bg-[var(--cb-brand-violet-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--cb-brand-violet)]">
                    WebView 接管
                  </span>
                  <span className="rounded-full bg-[var(--cb-status-online-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--cb-status-online-ink)]">
                    Cron 巡检已开启
                  </span>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--cb-line-subtle)] pt-2.5 text-[11.5px] text-[var(--cb-ink-muted)]">
                  <span>已同步至「团队组织」看板</span>
                  <span className="font-medium text-[var(--cb-ink)]">3 张卡片</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Core Features (#features) — 3-col Pastel Deep-Dive Cards + 6-Pill Strip */}
      <section id="features" className="scroll-mt-24 py-20 md:py-28">
        <div className="mx-auto max-w-6xl px-6">
          <div className="text-center">
            <span className="inline-flex items-center rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
              核心特性
            </span>
            <h2 className="mt-4 text-3xl font-bold tracking-[-0.03em] text-[var(--cb-ink)] sm:text-[42px] sm:leading-[1.15]">
              告别幻觉、切屏与聊完即散
            </h2>
          </div>

          <div className="mt-12 grid gap-6 lg:grid-cols-3">
            {/* Feature Card 1 — Lavender */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-lavender)] p-7 text-left">
              <p className="text-[15.5px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                <strong className="font-bold text-[var(--cb-ink)]">
                  多 Agent 互相核对，告别单模型盲区。
                </strong>{' '}
                同群 @Claude、@Codex、@DeepSeek 并行审查，子代理委派轨迹与思考过程随时折叠审计。
              </p>

              <div className="cb-inner-card-shadow mt-7 rounded-[20px] bg-[var(--cb-surface-elevated)] p-4">
                <div className="flex items-center gap-2 border-b border-[var(--cb-line-subtle)] pb-3">
                  <div className="flex -space-x-1.5">
                    <PlatformAvatarBadge
                      platform="claude"
                      size="xs"
                      className="ring-2 ring-[var(--cb-surface-elevated)]"
                    />
                    <PlatformAvatarBadge
                      platform="codex"
                      size="xs"
                      className="ring-2 ring-[var(--cb-surface-elevated)]"
                    />
                    <PlatformAvatarBadge
                      platform="deepseek"
                      size="xs"
                      className="ring-2 ring-[var(--cb-surface-elevated)]"
                    />
                  </div>
                  <span className="text-[12px] font-medium text-[var(--cb-ink-muted)]">
                    另一个 Agent 交叉核对中
                  </span>
                </div>
                <div className="divide-y divide-[var(--cb-line-subtle)] text-[13px]">
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="font-medium text-[var(--cb-ink-strong)]">
                      边界单测遗漏
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-status-online-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-status-online-ink)]">
                      Codex 已补齐
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="font-medium text-[var(--cb-ink-strong)]">
                      回环鉴权遗漏
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-bubble-claude)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-brand-claude)]">
                      Claude 已标红
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-3">
                    <span className="font-medium text-[var(--cb-ink-strong)]">
                      子代理委派轨迹
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-status-online-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-status-online-ink)]">
                      3/3 通过
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Feature Card 2 — Peach */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-peach)] p-7 text-left">
              <p className="text-[15.5px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                <strong className="font-bold text-[var(--cb-ink)]">
                  左侧对话，右侧原生多标签画布。
                </strong>{' '}
                基于 Electron BaseWindow + WebContentsView，网页、PDF.js、Markdown、Diff 与 Mermaid 同屏对照。
              </p>

              <div className="cb-inner-card-shadow mt-7 rounded-[20px] bg-[var(--cb-surface-elevated)] p-4">
                <div className="flex items-center gap-2 border-b border-[var(--cb-line-subtle)] pb-3 text-[12px] font-medium text-[var(--cb-ink-muted)]">
                  <AppWindow className="h-3.5 w-3.5 text-[var(--cb-brand-violet)]" />
                  <span>右侧多 Tab 原生画布</span>
                </div>
                <div className="divide-y divide-[var(--cb-line-subtle)] text-[13px]">
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="font-medium text-[var(--cb-ink-strong)]">
                      WebContentsView
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-brand-violet-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-brand-violet)]">
                      授权接管中
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="font-mono text-[12px] font-medium text-[var(--cb-ink-strong)]">
                      gateway-spec.pdf
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-status-muted-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-ink-secondary)]">
                      PDF.js 125%
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-3">
                    <span className="font-mono text-[12px] font-medium text-[var(--cb-ink-strong)]">
                      sync-flow.mmd
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-status-muted-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-ink-secondary)]">
                      Mermaid / Diff
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Feature Card 3 — Sky */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-sky)] p-7 text-left">
              <p className="text-[15.5px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                <strong className="font-bold text-[var(--cb-ink)]">
                  聊完自动沉淀，定时巡检与看板闭环。
                </strong>{' '}
                群顶栏直切知识库与持久化 Cron 定时巡检，结论实时同步到跨空间任务看板。
              </p>

              <div className="cb-inner-card-shadow mt-7 rounded-[20px] bg-[var(--cb-surface-elevated)] p-4">
                <div className="flex items-center gap-2 border-b border-[var(--cb-line-subtle)] pb-3 text-[12px] font-medium text-[var(--cb-ink-muted)]">
                  <FolderKanban className="h-3.5 w-3.5 text-[var(--cb-brand-codex)]" />
                  <span>消息 · 知识库 · 定时任务</span>
                </div>
                <div className="divide-y divide-[var(--cb-line-subtle)] text-[13px]">
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="font-medium text-[var(--cb-ink-strong)]">
                      知识库平铺卡片
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-status-muted-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-ink-secondary)]">
                      PDF 首页缩略图
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="font-medium text-[var(--cb-ink-strong)]">
                      MCP 自然语言建任务
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-status-online-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-status-online-ink)]">
                      09:30 自动巡检
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-3">
                    <span className="font-medium text-[var(--cb-ink-strong)]">
                      跨空间任务看板
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cb-brand-violet-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--cb-brand-violet)]">
                      直连群聊现场
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 6-Capability Desktop Polish Pill Strip */}
          <div className="mt-8 flex flex-wrap items-center justify-center gap-2.5">
            {FEATURE_POLISH_PILLS.map((pill) => {
              const Icon = pill.icon;
              return (
                <span
                  key={pill.label}
                  className="inline-flex items-center gap-2 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] px-4 py-2 text-[13px] font-medium text-[var(--cb-ink-strong)]"
                >
                  <Icon className="h-3.5 w-3.5 text-[var(--cb-ink-muted)]" />
                  <span>{pill.label}</span>
                </span>
              );
            })}
          </div>
        </div>
      </section>

      {/* 5. Why ChatBot — 2-col Paradigm Comparison */}
      <section className="py-20 md:py-28">
        <div className="mx-auto max-w-6xl px-6">
          <div className="text-center">
            <span className="inline-flex items-center rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
              为什么选 {appName}
            </span>
            <h2 className="mt-4 text-3xl font-bold tracking-[-0.03em] text-[var(--cb-ink)] sm:text-[42px] sm:leading-[1.15]">
              你自己的本地 Agent 团队，
              <br />
              不是只会聊天的云端问答框
            </h2>
          </div>

          <div className="mt-12 grid gap-6 lg:grid-cols-2">
            {/* Left — Neutral Pastel */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-neutral)] p-7 text-left sm:p-8">
              <p className="text-[16px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                <strong className="font-bold text-[var(--cb-ink)]">
                  传统单框问答 / 多模型并排。
                </strong>{' '}
                问题各自发一遍，上下文全靠复制粘贴，结论用完即散。
              </p>

              <div className="cb-inner-card-shadow mt-7 rounded-[20px] bg-[var(--cb-surface-elevated)] p-5">
                <div className="border-b border-[var(--cb-line-subtle)] pb-3 text-[13px] font-medium text-[var(--cb-ink-muted)]">
                  多模型并排对比 / 网页问答框
                </div>
                <div className="divide-y divide-[var(--cb-line-subtle)] text-[13.5px]">
                  {COMPARISON_ROWS.map((row) => (
                    <div
                      key={row.dimension}
                      className="flex items-center justify-between gap-3 py-3.5 last:pb-1"
                    >
                      <span className="text-[var(--cb-ink-strong)]">
                        {row.dimension}
                      </span>
                      <span className="shrink-0 rounded-full bg-[var(--cb-status-muted-bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--cb-status-muted-ink)]">
                        {row.legacy}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right — Lavender Pastel */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-lavender)] p-7 text-left sm:p-8">
              <p className="text-[16px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                <strong className="font-bold text-[var(--cb-ink)]">
                  拉进同一个 {appName} 桌面工作台。
                </strong>{' '}
                真人同事与你平时在用的本地 Agent 长期共事，各自带着工具。
              </p>

              <div className="cb-inner-card-shadow mt-7 rounded-[20px] bg-[var(--cb-surface-elevated)] p-5">
                <div className="flex items-center gap-2.5 border-b border-[var(--cb-line-subtle)] pb-3">
                  <div className="flex -space-x-1.5">
                    <PlatformAvatarBadge
                      platform="claude"
                      size="xs"
                      className="ring-2 ring-[var(--cb-surface-elevated)]"
                    />
                    <PlatformAvatarBadge
                      platform="codex"
                      size="xs"
                      className="ring-2 ring-[var(--cb-surface-elevated)]"
                    />
                    <PlatformAvatarBadge
                      platform="antigravity"
                      size="xs"
                      className="ring-2 ring-[var(--cb-surface-elevated)]"
                    />
                  </div>
                  <span className="text-[13.5px] font-semibold text-[var(--cb-ink)]">
                    产品设计与架构评审
                  </span>
                </div>
                <div className="divide-y divide-[var(--cb-line-subtle)] text-[13.5px]">
                  {COMPARISON_ROWS.map((row) => (
                    <div
                      key={row.dimension}
                      className="flex items-center justify-between gap-3 py-3.5 last:pb-1"
                    >
                      <span className="text-[var(--cb-ink-strong)]">
                        {row.dimension}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--cb-status-online-bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--cb-status-online-ink)]">
                        <Check className="h-3 w-3 stroke-[2.8]" />
                        <span>{row.chatbot}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 6. Local Architecture & Privacy (#architecture) — Split Header + Lavender/Peach */}
      <section id="architecture" className="scroll-mt-24 py-20 md:py-28">
        <div className="mx-auto max-w-6xl px-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div>
              <span className="inline-flex items-center rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
                本地架构与隐私
              </span>
              <h2 className="mt-4 text-3xl font-bold tracking-[-0.03em] text-[var(--cb-ink)] sm:text-[42px] sm:leading-[1.15]">
                代码与密钥，只留在你本机
              </h2>
            </div>
            <p className="max-w-md text-[14.5px] leading-[1.72] text-[var(--cb-ink-secondary)] md:text-right">
              由 Go chatbot-daemon 经 127.0.0.1 回环鉴权直连本机 CLI，后端 Kitex IM RPC 与 Hertz Gateway 分层解耦。
            </p>
          </div>

          <div className="mt-10 grid gap-6 lg:grid-cols-2">
            {/* Left — Lavender Privacy Boundaries */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-lavender)] p-7 text-left sm:p-8">
              <p className="text-[16px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                <strong className="font-bold text-[var(--cb-ink)]">
                  只传协作需要的，敏感资产绝不离机。
                </strong>{' '}
                你的仓库代码、环境变量与 API 凭证始终停留在本地回环边界内，由你掌控执行与共享范围。
              </p>

              <div className="cb-inner-card-shadow mt-7 rounded-[20px] bg-[var(--cb-surface-elevated)] p-5">
                <div className="flex items-center gap-2 border-b border-[var(--cb-line-subtle)] pb-3 text-[12.5px] font-medium text-[var(--cb-ink-muted)]">
                  <Lock className="h-3.5 w-3.5 text-[var(--cb-brand-violet)]" />
                  <span>本机回环安全边界 · 127.0.0.1</span>
                </div>
                <div className="divide-y divide-[var(--cb-line-subtle)] text-[13.5px]">
                  {PRIVACY_BOUNDARY_ROWS.map((row) => (
                    <div
                      key={row.item}
                      className="flex items-center justify-between gap-3 py-3.5 last:pb-1"
                    >
                      <span className="font-medium text-[var(--cb-ink-strong)]">
                        {row.item}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-3 py-1 text-[11.5px] font-medium ${
                          row.kind === 'local'
                            ? 'bg-[var(--cb-status-online-bg)] text-[var(--cb-status-online-ink)]'
                            : 'bg-[var(--cb-status-muted-bg)] text-[var(--cb-ink-secondary)]'
                        }`}
                      >
                        {row.badge}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right — Peach Daemon Runtime & Architecture */}
            <div className="flex flex-col justify-between rounded-[28px] bg-[var(--cb-pastel-peach)] p-7 text-left sm:p-8">
              <p className="text-[16px] leading-[1.72] text-[var(--cb-ink-secondary)]">
                <strong className="font-bold text-[var(--cb-ink)]">
                  开箱即连的本地守护进程。
                </strong>{' '}
                单条命令启动 Go chatbot-daemon，原生桥接多个本地 CLI 运行时与解耦后端服务。
              </p>

              <div className="cb-inner-card-shadow mt-7 space-y-4 rounded-[20px] bg-[var(--cb-surface-elevated)] p-5">
                <CopyCommandButton
                  command="chatbot-daemon --port 7900 --loopback-only"
                  label="启动本机守护进程"
                  variant="surface"
                />

                <div className="grid gap-2 sm:grid-cols-2">
                  {DAEMON_RUNTIMES.map((rt) => (
                    <div
                      key={rt.name}
                      className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--cb-line)] bg-[var(--cb-surface-muted)]/75 px-3 py-2"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <PlatformAvatarBadge platform={rt.platform} size="xs" />
                        <span className="truncate font-mono text-[12px] font-medium text-[var(--cb-ink)]">
                          {rt.name}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-[var(--cb-ink-muted)]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
                        <span>:7900</span>
                      </span>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap gap-2 border-t border-[var(--cb-line-subtle)] pt-3">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3 py-1 text-[11.5px] font-medium text-[var(--cb-ink-strong)]">
                    <Server className="h-3 w-3 text-[var(--cb-brand-violet)]" />
                    <span>Kitex IM RPC</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3 py-1 text-[11.5px] font-medium text-[var(--cb-ink-strong)]">
                    <ShieldCheck className="h-3 w-3 text-[var(--cb-brand-human)]" />
                    <span>Hertz Gateway</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-3 py-1 text-[11.5px] font-medium text-[var(--cb-ink-strong)]">
                    <Bell className="h-3 w-3 text-[var(--cb-brand-claude)]" />
                    <span>原生 macOS 通知 &amp; 自托管更新</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 7. Bring Your Existing AI Agents Strip */}
      <section className="py-16 md:py-24">
        <div className="mx-auto max-w-5xl px-6 text-center">
          <h3 className="text-2xl font-bold tracking-[-0.025em] text-[var(--cb-ink)] sm:text-[32px]">
            带上你已经在用的 AI Agent
          </h3>
          <div className="mt-10 flex flex-wrap items-center justify-center gap-x-8 gap-y-6 sm:gap-x-12">
            {SUPPORTED_PLATFORMS.map((platform) => (
              <div
                key={platform.key}
                className="flex flex-col items-center gap-2.5"
              >
                <PlatformAvatarBadge
                  platform={platform.key}
                  size="md"
                  className="h-12 w-12"
                />
                <span className="text-[13px] font-medium text-[var(--cb-ink-secondary)]">
                  {platform.label}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 8. FAQ Accordion (#faq) */}
      <section id="faq" className="scroll-mt-24 py-20 md:py-28">
        <div className="mx-auto max-w-6xl px-6">
          <div className="text-center">
            <span className="inline-flex items-center rounded-full bg-[var(--cb-surface-muted)] px-3.5 py-1 text-[12.5px] font-medium text-[var(--cb-ink-secondary)]">
              常见问题
            </span>
            <h2 className="mt-4 text-3xl font-bold tracking-[-0.03em] text-[var(--cb-ink)] sm:text-[42px] sm:leading-[1.15]">
              关于 {appName} 的问题
            </h2>
          </div>

          <div className="mx-auto mt-10 max-w-3xl">
            <FaqAccordion />
          </div>
        </div>
      </section>

      {/* 9. Closing Download CTA (#download) */}
      <section
        id="download"
        className="cb-closing-aura relative scroll-mt-20 overflow-hidden py-24 md:py-32"
      >
        <div className="relative mx-auto max-w-6xl px-6 text-center">
          <h2 className="text-3xl font-bold tracking-[-0.03em] text-[var(--cb-ink)] sm:text-[44px] sm:leading-[1.15]">
            把真人同事与本地 Agent，
            <br />
            拉进同一个工作台
          </h2>
          <p className="mx-auto mt-4 max-w-xl text-[15.5px] leading-[1.75] text-[var(--cb-ink-secondary)]">
            下载 macOS 或 Windows 原生桌面端，或直接从源码启动 Web 工作台与 Electron 客户端，几分钟内连上你本机已有的 Agent。
          </p>

          <div className="mx-auto mt-12 grid max-w-4xl gap-6 text-left md:grid-cols-2">
            {/* Card 1 — Desktop Client (macOS & Windows) */}
            <div className="cb-card-shadow flex flex-col justify-between rounded-[24px] border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/92 p-7 backdrop-blur-md">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-[14px] bg-[var(--cb-surface-muted)] text-[var(--cb-ink)]">
                    <Laptop className="h-5 w-5" />
                  </span>
                  <span className="rounded-full bg-[var(--cb-status-online-bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--cb-status-online-ink)]">
                    macOS / Windows
                  </span>
                </div>
                <h3 className="mt-5 text-[21px] font-bold tracking-tight text-[var(--cb-ink)]">
                  原生桌面端
                </h3>
                <p className="mt-2 text-[14px] leading-[1.7] text-[var(--cb-ink-secondary)]">
                  提供 macOS (Apple Silicon) 与 Windows (x64) 安装包。基于 Electron BaseWindow + WebContentsView 原生多标签画布，内置本地守护进程、系统通知与自托管一键版本更新。
                </p>
              </div>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <a
                  href={macDownloadUrl}
                  download
                  className="cb-cta-shadow inline-flex items-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
                >
                  <Download className="h-4 w-4" />
                  <span>下载 macOS 版 (Apple Silicon)</span>
                </a>
                <a
                  href={winDownloadUrl}
                  download
                  className="cb-cta-shadow inline-flex items-center gap-2 rounded-full bg-[var(--cb-surface-inverse)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--cb-ink-inverse)] transition hover:bg-[var(--cb-surface-inverse-hover)]"
                >
                  <Download className="h-4 w-4" />
                  <span>下载 Windows 版 (x64)</span>
                </a>
                <Link
                  href="/docs/quick-start"
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-2.5 text-[13.5px] font-medium text-[var(--cb-ink)] transition hover:bg-[var(--cb-surface-hover)]"
                >
                  <span>快速开始</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
                <Link
                  href="/docs/daemon"
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] px-4 py-2.5 text-[13.5px] font-medium text-[var(--cb-ink)] transition hover:bg-[var(--cb-surface-hover)]"
                >
                  <span>配置本地守护进程</span>
                </Link>
              </div>
            </div>

            {/* Card 2 — Source Dev Start (#dev-start) */}
            <div
              id="dev-start"
              className="cb-card-shadow flex scroll-mt-28 flex-col justify-between rounded-[24px] border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/92 p-7 backdrop-blur-md"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-[14px] bg-[var(--cb-surface-muted)] text-[var(--cb-ink)]">
                    <Terminal className="h-5 w-5" />
                  </span>
                  <span className="rounded-full bg-[var(--cb-brand-violet-soft)] px-3 py-1 text-[11.5px] font-medium text-[var(--cb-brand-violet)]">
                    自托管源码启动
                  </span>
                </div>
                <h3 className="mt-5 text-[21px] font-bold tracking-tight text-[var(--cb-ink)]">
                  开发者源码启动
                </h3>
                <div className="mt-4 space-y-2.5">
                  <CopyCommandButton
                    command="pnpm dev"
                    label="启动 Web 工作台"
                    variant="surface"
                  />
                  <CopyCommandButton
                    command="pnpm desktop:dev"
                    label="启动 Electron 桌面端"
                    variant="surface"
                  />
                </div>
              </div>

              <div className="mt-6">
                <Link
                  href="/docs/architecture"
                  className="inline-flex items-center gap-1 text-[13.5px] font-medium text-[var(--cb-brand-violet)] transition hover:opacity-80"
                >
                  <span>查看系统架构与部署说明</span>
                  <ArrowUpRight className="h-4 w-4" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Structured 4-Column Footer */}
      <footer className="border-t border-[var(--cb-line)] bg-[var(--cb-surface)]">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
            {/* Column 1 — Product */}
            <div>
              <Link
                href="/"
                className="inline-flex items-center gap-2.5 text-[15.5px] font-bold tracking-tight text-[var(--cb-ink)]"
              >
                <ChatbotLogo size={24} />
                <span>{appName}</span>
              </Link>
              <p className="mt-3 text-[13px] leading-[1.7] text-[var(--cb-ink-muted)]">
                本地优先的人机共生多 Agent 桌面工作台，让真人同事与你平时在用的 AI Agent 同群共事。
              </p>
              <ul className="mt-4 space-y-2 text-[13px] text-[var(--cb-ink-secondary)]">
                <li>
                  <Link href="/#showcase" className="transition hover:text-[var(--cb-ink)]">
                    实机画面预览
                  </Link>
                </li>
                <li>
                  <Link href="/#features" className="transition hover:text-[var(--cb-ink)]">
                    核心特性
                  </Link>
                </li>
                <li>
                  <Link href="/#download" className="transition hover:text-[var(--cb-ink)]">
                    下载与源码启动
                  </Link>
                </li>
              </ul>
            </div>

            {/* Column 2 — Core Docs */}
            <div>
              <h4 className="text-[13px] font-semibold text-[var(--cb-ink)]">
                核心文档
              </h4>
              <ul className="mt-4 space-y-2.5 text-[13px] text-[var(--cb-ink-secondary)]">
                <li>
                  <Link href="/docs" className="transition hover:text-[var(--cb-ink)]">
                    文档总览
                  </Link>
                </li>
                <li>
                  <Link
                    href="/docs/quick-start"
                    className="transition hover:text-[var(--cb-ink)]"
                  >
                    快速开始
                  </Link>
                </li>
                <li>
                  <Link
                    href="/docs/daemon"
                    className="transition hover:text-[var(--cb-ink)]"
                  >
                    本地守护进程 (Daemon)
                  </Link>
                </li>
                <li>
                  <Link
                    href="/docs/desktop-browser"
                    className="transition hover:text-[var(--cb-ink)]"
                  >
                    原生多标签与浏览器接管
                  </Link>
                </li>
                <li>
                  <Link
                    href="/docs/architecture"
                    className="transition hover:text-[var(--cb-ink)]"
                  >
                    系统架构说明
                  </Link>
                </li>
              </ul>
            </div>

            {/* Column 3 — Architecture & Capabilities */}
            <div>
              <h4 className="text-[13px] font-semibold text-[var(--cb-ink)]">
                架构与能力
              </h4>
              <ul className="mt-4 space-y-2.5 text-[13px] text-[var(--cb-ink-secondary)]">
                <li>Go chatbot-daemon · 127.0.0.1 回环鉴权</li>
                <li>Electron BaseWindow + WebContentsView</li>
                <li>Kitex IM RPC &amp; Hertz Gateway</li>
                <li>PDF.js 知识库 · 持久化 Cron · MCP 建任务</li>
                <li>跨空间任务看板 · 跨组织好友审核</li>
              </ul>
            </div>

            {/* Column 4 — Notes & Attribution */}
            <div>
              <h4 className="text-[13px] font-semibold text-[var(--cb-ink)]">
                说明与致谢
              </h4>
              <p className="mt-4 text-[12.5px] leading-[1.75] text-[var(--cb-ink-muted)]">
                首页展示的角色立绘素材源自{' '}
                <a
                  href="/agents/LICENSE.md"
                  className="underline decoration-[var(--cb-line-strong)] underline-offset-2 transition hover:text-[var(--cb-ink)]"
                >
                  CrossPet 及社区原作者设定
                </a>
                ，遵循 CC BY-NC-SA 4.0 许可协议。
              </p>
              <p className="mt-3 text-[12px] leading-[1.7] text-[var(--cb-ink-subtle)]">
                各 AI 品牌名称与官方图标归其各自商标所有者所有。
              </p>
            </div>
          </div>

          <div className="mt-12 flex flex-col items-center justify-between gap-3 border-t border-[var(--cb-line-subtle)] pt-6 text-[12.5px] text-[var(--cb-ink-subtle)] sm:flex-row">
            <span>© {new Date().getFullYear()} {appName}. Local-first Multi-Agent Workspace.</span>
            <div className="flex items-center gap-5">
              <Link href="/#architecture" className="transition hover:text-[var(--cb-ink)]">
                本地隐私边界
              </Link>
              <Link href="/#faq" className="transition hover:text-[var(--cb-ink)]">
                常见问题
              </Link>
              <Link href="/docs" className="transition hover:text-[var(--cb-ink)]">
                开发文档
              </Link>
            </div>
          </div>
        </div>
      </footer>
    </main>
  );
}
