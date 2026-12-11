import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMenu } from './app-popover';
import { AppTooltip } from './app-tooltip';

function createRect({
  left,
  top,
  width,
  height,
}: {
  left: number;
  top: number;
  width: number;
  height: number;
}): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('AppTooltip', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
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

  it('auto-flips a top-placed tooltip below a trigger near the top viewport edge', () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1024,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 768,
    });

    const triggerRect = createRect({ left: 200, top: 12, width: 32, height: 32 });
    const tooltipRect = createRect({ left: 0, top: 0, width: 72, height: 28 });

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.getAttribute('role') === 'tooltip') {
          return tooltipRect;
        }
        return triggerRect;
      }
    );

    render(
      <AppTooltip label="你的资料" delay={0} placement="top">
        <button type="button">设置</button>
      </AppTooltip>
    );

    fireEvent.focus(screen.getByRole('button', { name: '设置' }));

    const tooltip = screen.getByRole('tooltip');
    const top = Number.parseFloat(tooltip.style.top);
    const left = Number.parseFloat(tooltip.style.left);
    expect(top).toBeGreaterThanOrEqual(44);
    expect(top + tooltipRect.height).toBeLessThanOrEqual(768 - 8);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + tooltipRect.width).toBeLessThanOrEqual(1024 - 8);
  });

  it('clamps horizontally so tooltips near the right viewport edge stay inside the viewport', () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1024,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 768,
    });

    const triggerRect = createRect({ left: 980, top: 200, width: 32, height: 32 });
    const tooltipRect = createRect({ left: 0, top: 0, width: 120, height: 30 });

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.getAttribute('role') === 'tooltip') {
          return tooltipRect;
        }
        return triggerRect;
      }
    );

    render(
      <AppTooltip label="右侧边界提示" delay={0} placement="top">
        <button type="button">右侧按钮</button>
      </AppTooltip>
    );

    fireEvent.focus(screen.getByRole('button', { name: '右侧按钮' }));

    const tooltip = screen.getByRole('tooltip');
    const left = Number.parseFloat(tooltip.style.left);
    const top = Number.parseFloat(tooltip.style.top);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + tooltipRect.width).toBeLessThanOrEqual(1024 - 8);
    expect(top).toBeGreaterThanOrEqual(8);
  });

  it('auto-flips and clamps on the first frame even before tooltip layout dimensions are measured', () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1024,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 768,
    });

    const triggerRect = createRect({ left: 980, top: 12, width: 32, height: 32 });
    const zeroRect = createRect({ left: 0, top: 0, width: 0, height: 0 });

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.getAttribute('role') === 'tooltip') {
          return zeroRect;
        }
        return triggerRect;
      }
    );

    render(
      <AppTooltip label="你的资料" delay={0} placement="top">
        <button type="button">右上角设置</button>
      </AppTooltip>
    );

    fireEvent.focus(screen.getByRole('button', { name: '右上角设置' }));

    const tooltip = screen.getByRole('tooltip');
    const top = Number.parseFloat(tooltip.style.top);
    const left = Number.parseFloat(tooltip.style.left);
    expect(top).toBeGreaterThanOrEqual(44);
    expect(tooltip.style.transform).toBe('translate(-50%, 0)');
    expect(left + 96 / 2).toBeLessThanOrEqual(1024 - 8);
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
