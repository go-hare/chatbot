import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { InviteCodeEntry } from '@/components/invite-code-entry';
import { parseInviteInput } from '@/lib/invite-preview';
import { appName } from '@/lib/shared';

export const dynamic = 'force-dynamic';

interface JoinIndexPageProps {
  readonly searchParams: Promise<{
    readonly code?: string | string[];
    readonly invite?: string | string[];
  }>;
}

function firstParam(value?: string | string[]): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export const metadata: Metadata = {
  title: '加入协作空间',
  description: `输入 ${appName} 组织空间邀请码、群聊邀请码或粘贴分享链接，直达桌面端或网页版工作台。`,
  robots: { index: false, follow: false },
};

export default async function JoinIndexPage({ searchParams }: JoinIndexPageProps) {
  const query = await searchParams;
  const raw = firstParam(query.invite) ?? firstParam(query.code);

  if (raw) {
    const parsed = parseInviteInput(raw);
    if (parsed) {
      const destination =
        parsed.target === 'card'
          ? `/c/${encodeURIComponent(parsed.code)}`
          : `/join/${encodeURIComponent(parsed.code)}`;
      redirect(destination);
    }
  }

  return <InviteCodeEntry />;
}
