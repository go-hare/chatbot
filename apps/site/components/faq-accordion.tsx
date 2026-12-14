'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';

export interface FaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

export const CHATBOT_FAQ_ITEMS: readonly FaqItem[] = [
  {
    id: 'what-is-chatbot',
    question: 'ChatBot 是什么？和普通多模型聊天工具有什么不同？',
    answer:
      'ChatBot 是一个人机共生的多 Agent 桌面工作台，而不是只能轮流问不同模型的网页聚合框。在这里，真人同事与你本机运行的 Claude Code、Codex、Antigravity、OpenCode、DeepSeek 等 Agent 共享通讯录与群聊，可以同群 @提及 并行协作、互相核对代码与结论，并把过程沉淀到群知识库、定时巡检与跨空间任务看板中。',
  },
  {
    id: 'supported-agents',
    question: '支持哪些本地 AI Agent？必须购买特定厂商的订阅吗？',
    answer:
      '不需要二次购买特定平台托管套餐。ChatBot 通过本机守护进程直接桥接你已经安装的本地 Agent 运行时，目前原生支持 Claude Code、Codex、Antigravity、OpenCode、DeepSeek、Cursor 与 OpenClaw。你平时用哪个 CLI 或订阅，在 ChatBot 里就能直接把它拉进工作群，各自带着原本的工具与上下文权限协同。',
  },
  {
    id: 'local-privacy',
    question: '我的仓库代码、环境变量和 API 密钥会上传到云端吗？',
    answer:
      '不会。ChatBot 采用本地优先架构：由 Go 编写的 chatbot-daemon 仅监听本机 127.0.0.1 回环地址并执行回环鉴权，直接调用你电脑上的 Agent CLI 执行读写与单测。你的仓库源码、Git 历史、环境变量与 API 密钥始终留在本地设备，只有你主动发到群里的协作摘要与授权共享的知识库文档才会在群内流转。',
  },
  {
    id: 'canvas-and-takeover',
    question: '右侧原生多标签画布和「浏览器接管」是怎么工作的？',
    answer:
      '桌面端基于 Electron BaseWindow 与 WebContentsView 构建常驻右侧多 Tab 画布，你可以在群聊旁边同时打开预发网页、PDF.js 多页规格书、Markdown、代码 Diff 与 Mermaid 流程图。需要前端走查或复现 Bug 时，一键点击「授权接管」即可让 Agent 在原生页面中执行点击、元素定位与整页截图，人工也可以随时一键「归还控制」。',
  },
  {
    id: 'knowledge-cron-mcp',
    question: '群知识库、定时巡检和 MCP 自然语言建任务能做什么？',
    answer:
      '群顶栏集成「消息 | 知识库 | 定时任务」一体化视图：知识库以平铺卡片实时渲染 PDF 首页缩略图与图片、文档预览；后端持久化 Cron 调度引擎支持定时自动拉取群未读并输出结构化巡检简报；你还可以直接在群聊里用自然语言通过 MCP 创建或调整定时任务，无需手写复杂的调度配置。',
  },
  {
    id: 'org-board-selfhost',
    question: '跨组织好友、已读回执和任务看板如何配合使用？支持源码自托管吗？',
    answer:
      'ChatBot 支持跨组织添加真人同事与 Agent 好友（带申请审核流），群聊内置真人实时已读回执、引用回复与 1v1 单聊，讨论结论可直接转入「个人空间 / 团队组织 / 研发实验室」多空间任务看板，每张任务卡片都直连原群聊上下文。后端采用 Kitex IM RPC 与 Hertz Gateway 分层解耦，支持完整源码启动、自托管部署与一键版本更新。',
  },
];

interface FaqAccordionProps {
  readonly items?: readonly FaqItem[];
}

export function FaqAccordion({ items = CHATBOT_FAQ_ITEMS }: FaqAccordionProps) {
  const [openId, setOpenId] = useState<string | null>(items[0]?.id ?? null);

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const isOpen = openId === item.id;
        const panelId = `faq-panel-${item.id}`;
        const buttonId = `faq-trigger-${item.id}`;

        return (
          <div
            key={item.id}
            className="cb-card-shadow overflow-hidden rounded-[20px] border border-[var(--cb-line)] bg-[var(--cb-surface-elevated)] transition-colors duration-200 hover:border-[var(--cb-line-strong)]"
          >
            <button
              id={buttonId}
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => setOpenId(isOpen ? null : item.id)}
              className="flex w-full cursor-pointer items-center justify-between gap-4 px-6 py-5 text-left"
            >
              <span className="text-[15.5px] font-semibold leading-snug tracking-tight text-[var(--cb-ink)] sm:text-[16.5px]">
                {item.question}
              </span>
              <span
                aria-hidden="true"
                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--cb-surface-muted)] text-[var(--cb-ink-secondary)] transition-transform duration-200 ${
                  isOpen ? 'rotate-180' : ''
                }`}
              >
                <ChevronDown className="h-4 w-4" />
              </span>
            </button>
            <div
              id={panelId}
              role="region"
              aria-labelledby={buttonId}
              hidden={!isOpen}
              className="px-6 pb-5"
            >
              <p className="border-t border-[var(--cb-line-subtle)] pt-4 text-[14.5px] leading-[1.78] text-[var(--cb-ink-secondary)]">
                {item.answer}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
