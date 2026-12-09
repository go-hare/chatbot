import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './app';

describe('App', () => {
  it('boots into the 3-region IM layout, toggles the members drawer on demand, and switches to the knowledge base tab', async () => {
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    // Identity rail & list column are present; right members panel is closed by default
    expect(screen.getByRole('navigation', { name: '身份与 Agent 导航' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '聊天' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '通讯录' })).toBeInTheDocument();
    expect(screen.queryByText('成员与 Agent 状态')).toBeNull();

    // Default CrossPet character avatars appear immediately on load
    const crossPetAvatarSrcs = Array.from(
      document.querySelectorAll('img[data-crosspet-character]')
    ).map((img) => img.getAttribute('src'));
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/claude/avatar.webp');
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/gpt/avatar.webp');
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/deepseek/avatar.webp');
    expect(crossPetAvatarSrcs).toContain('/agents/crosspet/gemini/avatar.webp');

    // Onboarding banner can be dismissed
    expect(screen.getByText('再接入一个 agent')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('关闭引导提示'));
    expect(screen.queryByText('再接入一个 agent')).toBeNull();

    // Clicking "+ 添加成员" opens the on-demand members drawer with CrossPet full-body sprites
    fireEvent.click(screen.getByRole('button', { name: /添加成员/ }));
    expect(screen.getByText('成员与 Agent 状态')).toBeInTheDocument();
    expect(
      document.querySelector('img[data-crosspet-pose="idle"]')
    ).not.toBeNull();

    // Switching to "知识库" renders the group's knowledge base view
    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    expect(screen.getByText(/群知识库/)).toBeInTheDocument();
    expect(screen.getByText('pachat-tokens-v1.json')).toBeInTheDocument();
  });
});
