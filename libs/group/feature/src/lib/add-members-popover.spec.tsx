import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddMembersPopover } from './add-members-popover';

function makeRect(overrides: Partial<DOMRect> = {}): DOMRect {
  return {
    x: 700,
    y: 20,
    width: 112,
    height: 38,
    top: 20,
    right: 812,
    bottom: 58,
    left: 700,
    toJSON: () => ({}),
    ...overrides,
  };
}

describe('AddMembersPopover', () => {
  it('renders nothing when closed', () => {
    render(
      <AddMembersPopover
        isOpen={false}
        anchorRect={makeRect()}
        onClose={vi.fn()}
        onPickOwn={vi.fn()}
        onPickOther={vi.fn()}
      />
    );

    expect(screen.queryByRole('menu', { name: '添加成员' })).toBeNull();
  });

  it('renders anchored below the trigger with both ChatBot menu items and invokes callbacks', () => {
    const onClose = vi.fn();
    const onPickOwn = vi.fn();
    const onPickOther = vi.fn();

    render(
      <AddMembersPopover
        isOpen={true}
        anchorRect={makeRect({ bottom: 58, right: 900 })}
        onClose={onClose}
        onPickOwn={onPickOwn}
        onPickOther={onPickOther}
      />
    );

    const menu = screen.getByRole('menu', { name: '添加成员' });
    expect(menu).toBeTruthy();
    expect(menu.style.top).toBe('66px');

    const ownBtn = screen.getByRole('menuitem', {
      name: '添加我自己的 agent',
    });
    const otherBtn = screen.getByRole('menuitem', {
      name: '添加其他人或他们的 agent',
    });
    expect(ownBtn).toBeTruthy();
    expect(otherBtn).toBeTruthy();

    fireEvent.click(ownBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPickOwn).toHaveBeenCalledTimes(1);

    fireEvent.click(otherBtn);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onPickOther).toHaveBeenCalledTimes(1);
  });

  it('flips above the trigger when remaining viewport height is below 180px', () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 600,
    });

    try {
      render(
        <AddMembersPopover
          isOpen={true}
          anchorRect={makeRect({ top: 500, bottom: 538 })}
          onClose={vi.fn()}
          onPickOwn={vi.fn()}
          onPickOther={vi.fn()}
        />
      );

      const menu = screen.getByRole('menu', { name: '添加成员' });
      expect(menu.style.bottom).toBe('108px');
      expect(menu.style.top).toBe('');
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalHeight,
      });
    }
  });

  it('closes on Escape and outside pointerdown', () => {
    const onClose = vi.fn();

    render(
      <div>
        <button type="button">外部按钮</button>
        <AddMembersPopover
          isOpen={true}
          anchorRect={makeRect()}
          onClose={onClose}
          onPickOwn={vi.fn()}
          onPickOther={vi.fn()}
        />
      </div>
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(screen.getByRole('button', { name: '外部按钮' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
