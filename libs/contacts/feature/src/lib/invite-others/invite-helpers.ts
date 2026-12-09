import type { HumanSender } from '@chatbot/shared-util-domain';

export type InviteOthersStep =
  | { readonly kind: 'ways' }
  | { readonly kind: 'contacts' }
  | { readonly kind: 'email' }
  | { readonly kind: 'link' };

export function buildDeterministicToken(
  groupId: string | null,
  revision: number
): string {
  const seed = `${groupId ?? 'group'}:${revision}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(36).padStart(7, '0');
  return `inv-${hex}${revision > 0 ? `-${revision}` : ''}`;
}

export function deriveUserFromEmail(email: string): HumanSender {
  const trimmed = email.trim().toLowerCase();
  const [localPart = ''] = trimmed.split('@');
  const displayName =
    localPart
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ') || trimmed;
  const slug = localPart.replace(/[^a-z0-9]/gi, '') || 'guest';

  return {
    kind: 'human',
    id: `human-email-${slug}`,
    name: displayName,
  };
}
