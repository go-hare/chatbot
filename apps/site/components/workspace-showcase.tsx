'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { Maximize2, X } from 'lucide-react';
import { ChatbotLogo } from '@/components/chatbot-logo';

type SceneId = 'chat' | 'knowledge' | 'board';

interface ShowcaseScene {
  readonly id: SceneId;
  readonly label: string;
  readonly windowTitle: string;
  readonly caption: string;
  readonly badge: string;
  readonly lightSrc: string;
  readonly darkSrc: string;
  readonly alt: string;
}

const SHOWCASE_SCENES: readonly [ShowcaseScene, ...ShowcaseScene[]] = [
  {
    id: 'chat',
    label: '多 Agent 群聊协作',
    windowTitle: 'ChatBot — 产品设计与架构评审',
    caption:
      '同群 @Claude、@Codex、@Antigravity 协同讨论，支持思考过程折叠、代码预览与已读回执',
    badge: '实机画面 · 角色立绘 / 极简图标可切换',
    lightSrc: '/showcase/chat-light.png',
    darkSrc: '/showcase/chat-dark.png',
    alt: 'ChatBot 桌面端实机画面：多 Agent 群聊协作视图，展示身份侧边栏、对话列表、代码块预览与复制、引用回复、可折叠思考过程、@提及与已读回执',
  },
  {
    id: 'knowledge',
    label: '知识库平铺与 PDF 预览',
    windowTitle: 'ChatBot — 知识库与多 Tab 画布',
    caption:
      '群文件平铺卡片自动渲染 PDF 首页缩略图，点开即可在右侧多标签页画布原位阅读与缩放',
    badge: '实机画面 · 右侧多 Tab 预览',
    lightSrc: '/showcase/knowledge-light.png',
    darkSrc: '/showcase/knowledge-dark.png',
    alt: 'ChatBot 桌面端实机画面：三栏知识库视图，展示极简品牌图标侧边栏、自动渲染 PDF 首页缩略图与图片的平铺卡片，以及右侧多标签页 PDF 原位阅读画布',
  },
  {
    id: 'board',
    label: '多空间任务看板',
    windowTitle: 'ChatBot — 跨工作空间任务看板',
    caption:
      '统一管理个人空间与团队组织任务列，每张卡片直连对应群聊上下文与负责 Agent',
    badge: '实机画面 · 多组织工作空间',
    lightSrc: '/showcase/board-light.png',
    darkSrc: '/showcase/board-dark.png',
    alt: 'ChatBot 桌面端实机画面：多空间任务看板视图，展示个人空间与团队组织切换、自定义状态列，以及关联群聊上下文与负责 Agent 的任务卡片',
  },
];

export function WorkspaceShowcase() {
  const [activeScene, setActiveScene] = useState<SceneId>('chat');
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const currentScene =
    SHOWCASE_SCENES.find((scene) => scene.id === activeScene) ??
    SHOWCASE_SCENES[0];

  useEffect(() => {
    if (!lightboxOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLightboxOpen(false);
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [lightboxOpen]);

  return (
    <div
      id="showcase"
      className="mx-auto mt-14 w-full max-w-[1120px] scroll-mt-24"
    >
      <div className="mb-5 flex flex-col items-center justify-between gap-3 md:flex-row">
        <div
          role="tablist"
          aria-label="桌面工作台实机场景"
          className="inline-flex flex-wrap justify-center rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] p-1"
        >
          {SHOWCASE_SCENES.map((scene) => {
            const active = scene.id === activeScene;
            return (
              <button
                key={scene.id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="showcase-panel"
                onClick={() => setActiveScene(scene.id)}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-[13px] font-medium transition ${
                  active
                    ? 'bg-[var(--cb-surface-elevated)] text-[var(--cb-ink)] shadow-[0_1px_4px_rgba(0,0,0,0.08)]'
                    : 'text-[var(--cb-ink-muted)] hover:text-[var(--cb-ink)]'
                }`}
              >
                {scene.label}
              </button>
            );
          })}
        </div>
        <p className="text-[13px] text-[var(--cb-ink-muted)] md:truncate">
          {currentScene.caption}
        </p>
      </div>

      <div
        id="showcase-panel"
        role="tabpanel"
        aria-label={currentScene.label}
        className="cb-modal-shadow overflow-hidden rounded-[24px] border border-[var(--cb-line-strong)] bg-[var(--cb-surface-window)] text-left transition-colors duration-200"
      >
        <div className="cb-chrome-gradient flex min-h-11 items-center justify-between gap-2 border-b border-[var(--cb-line)] px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full bg-[#ff5f57] ring-1 ring-black/10"
            />
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full bg-[#febc2e] ring-1 ring-black/10"
            />
            <span
              aria-hidden="true"
              className="h-3 w-3 shrink-0 rounded-full bg-[#28c840] ring-1 ring-black/10"
            />
            <span className="ml-2 inline-flex min-w-0 items-center gap-1.5 text-[12.5px] font-semibold tracking-tight text-[var(--cb-ink-strong)]">
              <ChatbotLogo size={16} className="shrink-0" />
              <span className="truncate">{currentScene.windowTitle}</span>
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/85 px-3 py-1 text-[11px] text-[var(--cb-ink-secondary)] md:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--cb-status-online)]" />
              <span>{currentScene.badge}</span>
            </span>

            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)]/85 px-2.5 py-1 text-[11px] font-medium text-[var(--cb-ink-secondary)] transition hover:border-[var(--cb-line-strong)] hover:bg-[var(--cb-surface-hover)] hover:text-[var(--cb-ink)]"
            >
              <Maximize2 className="h-3 w-3" />
              <span>放大查看</span>
            </button>
          </div>
        </div>

        <div className="relative aspect-[2760/1616] w-full overflow-hidden bg-[var(--cb-surface-window)]">
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            aria-label={`放大查看：${currentScene.label}`}
            className="group relative block h-full w-full cursor-zoom-in text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--cb-brand-violet)]"
          >
            <Image
              key={`${currentScene.id}-light`}
              src={currentScene.lightSrc}
              alt={currentScene.alt}
              width={2760}
              height={1616}
              sizes="(max-width: 1120px) 100vw, 1120px"
              quality={92}
              loading="eager"
              className="block h-full w-full object-cover dark:hidden"
            />
            <Image
              key={`${currentScene.id}-dark`}
              src={currentScene.darkSrc}
              alt={currentScene.alt}
              width={2760}
              height={1616}
              sizes="(max-width: 1120px) 100vw, 1120px"
              quality={92}
              loading="eager"
              className="hidden h-full w-full object-cover dark:block"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-4 bottom-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--cb-line-strong)] bg-[var(--cb-surface-elevated)]/92 px-3 py-1.5 text-[11.5px] font-medium text-[var(--cb-ink)] opacity-0 shadow-[0_6px_20px_rgba(0,0,0,0.16)] backdrop-blur-md transition duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
            >
              <Maximize2 className="h-3.5 w-3.5 text-[var(--cb-ink-secondary)]" />
              <span>点击查看大图</span>
            </span>
          </button>
        </div>
      </div>

      {lightboxOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={currentScene.windowTitle}
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/75 p-4 backdrop-blur-sm sm:p-6"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="flex w-full max-w-[min(1440px,calc(80vh*2760/1616))] flex-col gap-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--cb-line-strong)] bg-[var(--cb-surface-elevated)]/95 px-3 py-2 backdrop-blur-md">
              <div
                role="tablist"
                aria-label="大图切换实机场景"
                className="inline-flex flex-wrap items-center gap-1 rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] p-1"
              >
                {SHOWCASE_SCENES.map((scene) => {
                  const active = scene.id === activeScene;
                  return (
                    <button
                      key={scene.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveScene(scene.id)}
                      className={`cursor-pointer rounded-full px-3.5 py-1 text-[12.5px] font-medium transition ${
                        active
                          ? 'bg-[var(--cb-surface-elevated)] text-[var(--cb-ink)] shadow-[0_1px_4px_rgba(0,0,0,0.08)]'
                          : 'text-[var(--cb-ink-muted)] hover:text-[var(--cb-ink)]'
                      }`}
                    >
                      {scene.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <span className="hidden text-[12px] text-[var(--cb-ink-muted)] lg:inline">
                  {currentScene.windowTitle}
                </span>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="关闭大图预览"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--cb-line)] bg-[var(--cb-surface-muted)] text-[var(--cb-ink-secondary)] transition hover:border-[var(--cb-line-strong)] hover:bg-[var(--cb-surface-hover)] hover:text-[var(--cb-ink)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="cb-modal-shadow relative aspect-[2760/1616] w-full overflow-hidden rounded-[20px] border border-[var(--cb-line-strong)] bg-[var(--cb-surface-window)]">
              <Image
                key={`lightbox-${currentScene.id}-light`}
                src={currentScene.lightSrc}
                alt={currentScene.alt}
                width={2760}
                height={1616}
                sizes="100vw"
                quality={92}
                loading="eager"
                className="block h-full w-full object-cover dark:hidden"
              />
              <Image
                key={`lightbox-${currentScene.id}-dark`}
                src={currentScene.darkSrc}
                alt={currentScene.alt}
                width={2760}
                height={1616}
                sizes="100vw"
                quality={92}
                loading="eager"
                className="hidden h-full w-full object-cover dark:block"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
