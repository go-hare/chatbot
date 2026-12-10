import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu } from './app-popover';
import { AppTooltip } from './app-tooltip';

describe('AppTooltip', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('wraps child buttons in a plain span without nested role="button" or extra tabIndex and renders a portal tooltip with data-native-overlay', () => {
    vi.useFakeTimers();
    const { container } = render(
      <AppTooltip label="添加附件" delay={100} placement="bottom">
        <button type="button">触发按钮</button>
      </AppTooltip>
    );

    const button = screen.getByRole('button', { name: '触发按钮' });
    const wrapper = button.parentElement as HTMLElement;
    expect(wrapper.tagName).toBe('SPAN');
    expect(wrapper.getAttribute('role')).toBeNull();
    expect(wrapper.getAttribute('tabindex')).toBeNull();
    expect(container.querySelectorAll('[role="button"]')).toHaveLength(0);

    fireEvent.mouseEnter(wrapper);
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(100);
    });

    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toBe('添加附件');
    expect(tooltip.getAttribute('data-native-overlay')).toBe('true');
    expect(tooltip.parentElement).toBe(document.body);

    fireEvent.mouseLeave(wrapper);
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.focus(button);
    expect(screen.getByRole('tooltip').textContent).toBe('添加附件');
    fireEvent.blur(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('ContextMenu', () => {
  afterEach(() => {
    cleanup();
  });

  it('prevents Escape from propagating to outer window listeners when closing', () => {
    const outerEscapeSpy = vi.fn();
    const onClose = vi.fn();
    const handleOuterEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        outerEscapeSpy();
      }
    };

    window.addEventListener('keydown', handleOuterEscape);
    try {
      render(
        <ContextMenu
          open={true}
          x={100}
          y={100}
          items={[
            {
              id: 'close',
              label: '关闭标签',
              onSelect: vi.fn(),
            },
          ]}
          onClose={onClose}
        />
      );

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(outerEscapeSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', handleOuterEscape);
    }
  });
});
