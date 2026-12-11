import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HttpChatTransport,
  MockChatTransport,
  SELF_USER,
  createInitialKnowledgeFilesByGroup,
  domainEventBus,
  resetDomainEventBus,
  setChatTransport,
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
    setChatTransport(new MockChatTransport());
  });

  it('uploads via transport.uploadFile + addKnowledgeFile, replaces same-name files, deletes files, emits system.notice, and cleans up on group.removed', async () => {
    const transport = new MockChatTransport();
    setChatTransport(transport);
    const uploadSpy = vi.spyOn(transport, 'uploadFile');
    const addSpy = vi.spyOn(transport, 'addKnowledgeFile');
    const deleteSpy = vi.spyOn(transport, 'deleteKnowledgeFile');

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
    uploadSpy.mockResolvedValueOnce({
      id: 'upl-kb-1',
      name: 'design-notes.md',
      mimeType: 'text/markdown',
      size: newFile.size,
      url: '/api/v1/uploads/upl-kb-1/design-notes.md',
    });

    await useKnowledgeStore
      .getState()
      .uploadKnowledgeFiles('grp-arch', [newFile], SELF_USER);

    expect(uploadSpy).toHaveBeenCalledWith(newFile);
    expect(addSpy).toHaveBeenCalledWith('grp-arch', {
      name: 'design-notes.md',
      bytes: newFile.size,
      mimeType: 'text/markdown',
      url: '/api/v1/uploads/upl-kb-1/design-notes.md',
    });

    const afterUpload =
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch'] ?? [];
    expect(afterUpload).toHaveLength(4);
    expect(afterUpload[0]?.name).toBe('design-notes.md');
    expect(afterUpload[0]?.url).toBe('/api/v1/uploads/upl-kb-1/design-notes.md');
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
    await useKnowledgeStore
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
    const replacement = new File(['updated tokens'], 'chatbot-tokens-v1.json', {
      type: 'application/json',
    });
    await useKnowledgeStore
      .getState()
      .uploadKnowledgeFiles('grp-arch', [replacement], SELF_USER);

    const afterReplace =
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch'] ?? [];
    expect(afterReplace).toHaveLength(countBeforeReplace);
    expect(
      afterReplace.find((f) => f.name === 'chatbot-tokens-v1.json')?.bytes
    ).toBe(replacement.size);

    // Deleting calls transport and removes the file cleanly
    const targetId = afterReplace[0]?.id ?? '';
    await useKnowledgeStore
      .getState()
      .deleteKnowledgeFile('grp-arch', targetId);
    expect(deleteSpy).toHaveBeenCalledWith('grp-arch', targetId);
    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch']
    ).toHaveLength(countBeforeReplace - 1);

    // Reacts to group.removed by pruning group map
    domainEventBus.emit({ type: 'group.removed', groupId: 'grp-arch' });
    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch']
    ).toBeUndefined();
  });

  it('surfaces upload errors cleanly in HTTP mode instead of storing fake local URLs', async () => {
    const httpTransport = new HttpChatTransport({
      baseUrl: 'http://127.0.0.1:7900',
      fetchImpl: vi.fn<typeof fetch>(async () =>
        new Response(
          JSON.stringify({ code: 413, msg: '文件体积超出服务端限制' }),
          {
            status: 413,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      ),
    });
    setChatTransport(httpTransport);
    useKnowledgeStore.getState().hydrateKnowledge({ 'grp-arch': [] });

    const file = new File(['oversized'], 'big.pdf', {
      type: 'application/pdf',
    });
    await useKnowledgeStore
      .getState()
      .uploadKnowledgeFiles('grp-arch', [file], SELF_USER);

    expect(
      useKnowledgeStore.getState().knowledgeFilesByGroup['grp-arch']
    ).toEqual([]);
    expect(useKnowledgeStore.getState().uploadErrorByGroup['grp-arch']).toContain(
      '文件体积超出服务端限制'
    );
  });
});
