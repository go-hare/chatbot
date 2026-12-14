import { redirect } from 'next/navigation';
import { normalizeInviteCode, resolveInviteTarget } from '@/lib/invite-preview';

export const dynamic = 'force-dynamic';

interface InviteRedirectPageProps {
  readonly params: Promise<{ readonly code: string }>;
  readonly searchParams: Promise<{
    readonly invite?: string | string[];
    readonly code?: string | string[];
  }>;
}

function firstParam(value?: string | string[]): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function InviteRedirectPage({
  params,
  searchParams,
}: InviteRedirectPageProps) {
  const [{ code: rawCode }, query] = await Promise.all([params, searchParams]);
  const safeRouteCode = normalizeInviteCode(rawCode);
  if (!safeRouteCode) {
    redirect('/join');
  }

  const normalized = resolveInviteTarget(
    safeRouteCode,
    firstParam(query.invite),
    firstParam(query.code),
  );

  if (!normalized) {
    redirect('/join');
  }

  redirect(`/join/${encodeURIComponent(normalized)}`);
}
