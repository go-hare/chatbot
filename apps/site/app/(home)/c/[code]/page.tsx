import { cache } from 'react';
import type { Metadata } from 'next';
import { CardLandingCard } from '@/components/card-landing-card';
import {
  classifyCardCode,
  fetchCardPreview,
  normalizeCardCode,
} from '@/lib/invite-preview';
import { appName } from '@/lib/shared';

export const dynamic = 'force-dynamic';

interface CardCodePageProps {
  readonly params: Promise<{ readonly code: string }>;
}

const getCachedCardPreview = cache(fetchCardPreview);

export async function generateMetadata({
  params,
}: CardCodePageProps): Promise<Metadata> {
  const { code: rawCode } = await params;
  const code = normalizeCardCode(rawCode);
  const result = await getCachedCardPreview(code);

  if (result.status === 'ok') {
    const { preview } = result;
    if (!preview.valid) {
      return {
        title: '名片链接已失效',
        description: `该 ${appName} 名片链接无效或已关闭分享。`,
        robots: { index: false, follow: false },
      };
    }

    const kindText = preview.kind === 'agent' ? 'AI Agent 名片' : '好友名片';
    const title = preview.name
      ? `${preview.name} 的 ${kindText}`
      : `${appName} ${kindText}`;
    const description = preview.badge
      ? `${preview.badge} · 在 ${appName} 桌面端或网页版添加名片并开始协作。`
      : `在 ${appName} 桌面端或网页版打开名片 ${preview.cardCode} 并添加好友。`;

    return {
      title,
      description,
      openGraph: {
        title: `${title} | ${appName}`,
        description,
        type: 'website',
      },
      robots: { index: false, follow: false },
    };
  }

  if (result.status === 'not_found') {
    return {
      title: '名片链接无效',
      description: `该 ${appName} 名片链接无效或已关闭分享。`,
      robots: { index: false, follow: false },
    };
  }

  const inferred = classifyCardCode(result.code);
  const title =
    inferred === 'agent'
      ? `${appName} AI Agent 名片`
      : inferred === 'human'
        ? `${appName} 好友名片`
        : `${appName} 名片分享`;
  const description = `名片码 ${result.code}，可在 ${appName} 桌面端或网页版工作台打开。`;

  return {
    title,
    description,
    openGraph: {
      title: `${title} | ${appName}`,
      description,
      type: 'website',
    },
    robots: { index: false, follow: false },
  };
}

export default async function CardCodePage({ params }: CardCodePageProps) {
  const { code: rawCode } = await params;
  const code = normalizeCardCode(rawCode);
  const result = await getCachedCardPreview(code);

  return <CardLandingCard result={result} />;
}
