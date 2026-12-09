import { afterEach, describe, expect, it } from 'vitest';
import {
  SELF_USER,
  domainEventBus,
  resetDomainEventBus,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import { resetSettingsStore, useSettingsStore } from './settings-store';

describe('useSettingsStore', () => {
  afterEach(() => {
    resetSettingsStore();
    resetDomainEventBus();
  });

  it('hydrates settings, merges partial updates, and emits user.updated on profile edit', () => {
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useSettingsStore.getState().hydrateSettings({ currentUser: SELF_USER });
    expect(useSettingsStore.getState().initialized).toBe(true);
    expect(useSettingsStore.getState().currentUser?.name).toBe('林深');

    useSettingsStore.getState().updateSettings({
      expandLongMessages: false,
      density: 'compact',
    });
    expect(useSettingsStore.getState().settings.expandLongMessages).toBe(false);
    expect(useSettingsStore.getState().settings.density).toBe('compact');

    useSettingsStore.getState().updateUserProfile({
      name: '  林深 · 架构  ',
      intro: '  负责多 Agent 架构  ',
      acceptFriendRequests: false,
    });

    const updatedUser = useSettingsStore.getState().currentUser;
    expect(updatedUser?.name).toBe('林深 · 架构');
    expect(updatedUser?.intro).toBe('负责多 Agent 架构');
    expect(updatedUser?.acceptFriendRequests).toBe(false);
    expect(emitted).toEqual([{ type: 'user.updated', user: updatedUser }]);
  });
});
