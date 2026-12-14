import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { ChatbotLogo } from '@/components/chatbot-logo';
import { appName, githubRepoUrl } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    githubUrl: githubRepoUrl,
    nav: {
      title: (
        <span className="inline-flex items-center gap-2 font-semibold tracking-tight text-fd-foreground">
          <ChatbotLogo size={24} />
          <span>{appName}</span>
        </span>
      ),
    },
    links: [
      {
        text: '首页',
        url: '/',
      },
      {
        text: '聊天',
        url: '/#showcase',
      },
      {
        text: '核心特性',
        url: '/#features',
      },
      {
        text: '本地架构',
        url: '/#architecture',
      },
      {
        text: '下载',
        url: '/#download',
      },
      {
        text: '文档',
        url: '/docs',
        active: 'nested-url',
      },
    ],
  };
}
