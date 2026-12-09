import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './app';

describe('App', () => {
  it('boots with seeded multi-agent groups and displays the active thread header', async () => {
    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '产品设计与架构评审' })
      ).toBeInTheDocument();
    });

    expect(screen.getByText('Chatbot')).toBeInTheDocument();
    expect(screen.getByText('成员与 Agent 状态')).toBeInTheDocument();
  });
});
