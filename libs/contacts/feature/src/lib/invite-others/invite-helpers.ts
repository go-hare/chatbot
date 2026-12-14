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
  const hex = (hash >>> 0).toString(36).toUpperCase().padStart(7, '0');
  return `GRP-${hex}${revision > 0 ? revision : ''}`;
}
