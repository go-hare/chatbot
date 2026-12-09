import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('cn', () => {
  it('preserves custom @theme font-size tokens alongside semantic text color tokens', () => {
    expect(cn('text-ui-sm text-ink-muted')).toBe('text-ui-sm text-ink-muted');
    expect(cn('text-ui-lg leading-[1.45] text-ink')).toBe(
      'text-ui-lg leading-[1.45] text-ink'
    );
    expect(cn('text-ui text-ink-secondary')).toBe('text-ui text-ink-secondary');
    expect(cn('text-2xs text-ink-subtle')).toBe('text-2xs text-ink-subtle');
  });

  it('deduplicates conflicting custom font-size tokens while keeping color tokens', () => {
    expect(cn('text-ui-sm text-ink-muted text-ui-lg')).toBe(
      'text-ink-muted text-ui-lg'
    );
    expect(cn('text-ink text-ui-xs text-danger')).toBe(
      'text-ui-xs text-danger'
    );
  });

  it('handles custom radius and shadow tokens cleanly', () => {
    expect(cn('rounded-card rounded-tr-[6px]')).toBe(
      'rounded-card rounded-tr-[6px]'
    );
    expect(cn('rounded-modal rounded-card')).toBe('rounded-card');
    expect(cn('shadow-modal shadow-popover')).toBe('shadow-popover');
  });
});
