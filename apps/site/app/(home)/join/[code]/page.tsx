import { cache } from 'react';
import type { Metadata } from 'next';
import { InviteLandingCard } from '@/components/invite-landing-card';
import {
  classifyInviteCode,
  fetchInvitePreview,
  resolveInviteTarget,
} from '@/lib/invite-preview';
import { appName } from '@/lib/shared';

export const dynamic = 'force-dynamic';

interface JoinCodePageProps {
  readonly params: Promise<{ readonly code: string }>;
  readonly searchParams: Promise<{
    readonly invite?: string | string[];
    readonly code?: string | string[];
  }>;
}

const getCachedInvitePreview = cache(fetchInvitePreview);

function firstParam(value?: string | string[]): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function resolveEffectiveCode(props: JoinCodePageProps): Promise<string> {
  const [{ code: routeCode }, query] = await Promise.all([
    props.params,
    props.searchParams,
  ]);
  return resolveInviteTarget(
    routeCode,
    firstParam(query.invite),
    firstParam(query.code),
  );
}

export async function generateMetadata(props: JoinCodePageProps): Promise<Metadata> {
  const effectiveCode = await resolveEffectiveCode(props);
  const result = await getCachedInvitePreview(effectiveCode);

  if (result.status === 'ok') {
    const { preview } = result;
    if (!preview.valid || preview.expired) {
      return {
        title: '邀请链接已失效',
        description: `该 ${appName} 邀请链接无效、已重置或已过期。`,
        robots: { index: false, follow: false },
      };
    }

    const kindText = preview.kind === 'workspace' ? '组织空间' : '群聊';
    const title = preview.name
      ? `受邀加入「${preview.name}」`
      : `受邀加入 ${appName} ${kindText}`;
    const description =
      preview.description ??
      `打开 ${appName} 桌面端或网页版，接受${kindText}邀请并开始多 Agent 协作。`;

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
      title: '邀请链接无效',
      description: `该 ${appName} 邀请链接无效、已重置或已过期。`,
      robots: { index: false, follow: false },
    };
  }

  const inferred = classifyInviteCode(result.code);
  const title =
    inferred === 'workspace'
      ? `加入 ${appName} 组织空间`
      : inferred === 'group'
        ? `加入 ${appName} 群聊`
        : `接受 ${appName} 协作邀请`;
  const description = `邀请码 ${result.code}，可在 ${appName} 桌面端或网页版工作台打开。`;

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

export default async function JoinCodePage(props: JoinCodePageProps) {
  const effectiveCode = await resolveEffectiveCode(props);
  const result = await getCachedInvitePreview(effectiveCode);

  return <InviteLandingCard result={result} />;
}
