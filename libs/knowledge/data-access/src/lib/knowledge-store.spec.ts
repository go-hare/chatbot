import { afterEach, describe, expect, it } from 'vitest';
import {
  SELF_USER,
  createInitialKnowledgeFilesByGroup,
  domainEventBus,
  resetDomainEventBus,
  type DomainEvent,
} from '@chatbot/shared-data-access-api';
import {
  resetKnowledgeStore,
  useKnowledgeStore,
} from './knowledge-store';

describe('useKnowledgeStore', () => {
  afterEach(() => {
    resetKnowledgeStore();
    resetDomainEventBus();
  });

  it('uploads, replaces same-name files, deletes files, emits system.notice, and cleans up on group.removed', () => {
    const emitted: DomainEvent[] = [];
    domainEventBus.subscribe((event) => emitted.push(event));

    useKnowledgeStore
      .getState()
      .hydrateKnowledge(createInitialKnowledgeFilesByGroup());

    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch']
    ).toHaveLength(3);
    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-workbench']
    ).toEqual([]);

    const newFile = new File(['design notes'], 'design-notes.md', {
      type: 'text/markdown',
    });
    useKnowledgeStore
      .getState()
      .uploadKnowledgeFiles('grp-arch', [newFile], SELF_USER);

    const afterUpload =
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch'] ?? [];
    expect(afterUpload).toHaveLength(4);
    expect(afterUpload[0]?.name).toBe('design-notes.md');
    expect(afterUpload[0]?.uploadedBy.id).toBe('human-self');
    expect(emitted.at(-1)).toEqual({
      type: 'system.notice',
      groupId: 'grp-arch',
      text: '林深 上传了资料 design-notes.md',
      actor: SELF_USER,
    });

    // Multi-file upload emits count-based notice
    const fileB = new File(['b'], 'notes-1.md', { type: 'text/markdown' });
    const fileC = new File(['c'], 'notes-2.md', { type: 'text/markdown' });
    useKnowledgeStore
      .getState()
      .uploadKnowledgeFiles('grp-arch', [fileB, fileC], SELF_USER);
    expect(emitted.at(-1)).toEqual({
      type: 'system.notice',
      groupId: 'grp-arch',
      text: '林深 上传了 2 个资料文件',
      actor: SELF_USER,
    });

    // Same-name upload replaces existing entry instead of duplicating
    const countBeforeReplace =
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch']?.length ??
      0;
    const replacement = new File(['updated tokens'], 'pachat-tokens-v1.json', {
      type: 'application/json',
    });
    useKnowledgeStore
      .getState()
      .uploadKnowledgeFiles('grp-arch', [replacement], SELF_USER);

    const afterReplace =
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch'] ?? [];
    expect(afterReplace).toHaveLength(countBeforeReplace);
    expect(
      afterReplace.find((f) => f.name === 'pachat-tokens-v1.json')?.bytes
    ).toBe(replacement.size);

    // Deleting removes the file cleanly
    useKnowledgeStore
      .getState()
      .deleteKnowledgeFile('grp-arch', afterReplace[0]?.id ?? '');
    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch']
    ).toHaveLength(countBeforeReplace - 1);

    // Reacts to group.removed by pruning group map
    domainEventBus.emit({ type: 'group.removed', groupId: 'grp-arch' });
    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch']
    ).toBeUndefined();
  });
});
