import { useMemo, useState, type FormEvent } from 'react';
import {
  formatByteSize,
  type ChatGroup,
  type ChatMessage,
  type MessageAttachment,
} from '@chatbot/shared-domain';
import { ScrollArea } from '@chatbot/ui';
import {
  BookOpen,
  FileCode2,
  FileText,
  Pin,
  Plus,
  Sparkles,
} from 'lucide-react';

interface GroupNoteItem {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly author: string;
  readonly updatedAt: string;
}

export interface KnowledgeBaseViewProps {
  readonly group: ChatGroup;
  readonly messages: readonly ChatMessage[];
  readonly onBackToMessages?: () => void;
}

export function KnowledgeBaseView({
  group,
  messages,
  onBackToMessages,
}: KnowledgeBaseViewProps) {
  const [customNotesByGroup, setCustomNotesByGroup] = useState<
    Record<string, readonly GroupNoteItem[]>
  >({});
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);

  const sharedFiles = useMemo(() => {
    const items: Array<{
      readonly attachment: MessageAttachment;
      readonly senderName: string;
      readonly createdAt: string;
    }> = [];
    for (const message of messages) {
      if (message.status === 'recalled') {
        continue;
      }
      for (const attachment of message.attachments) {
        items.push({
          attachment,
          senderName: message.sender.name,
          createdAt: message.createdAt,
        });
      }
    }
    return items;
  }, [messages]);

  const extractedSpecs = useMemo(() => {
    const derived = messages
      .filter(
        (message) =>
          message.status !== 'recalled' &&
          (message.text.includes('```') ||
            message.text.includes('| --- |') ||
            message.text.length > 90)
      )
      .slice(-4)
      .reverse()
      .map((message) => ({
        id: `spec-${message.id}`,
        title: `${message.sender.name} 的结构化结论`,
        content: message.text.replace(/```[\s\S]*?```/g, '[代码片段]').trim(),
        author: message.sender.name,
        updatedAt: message.createdAt,
      }));

    return [...(customNotesByGroup[group.id] ?? []), ...derived];
  }, [customNotesByGroup, group.id, messages]);

  const handleAddNote = (event: FormEvent) => {
    event.preventDefault();
    const title = draftTitle.trim();
    const content = draftContent.trim();
    if (!title || !content) {
      return;
    }
    const nextItem: GroupNoteItem = {
      id: `note-${Date.now()}`,
      title,
      content,
      author: '我',
      updatedAt: new Date().toISOString(),
    };
    setCustomNotesByGroup((prev) => ({
      ...prev,
      [group.id]: [nextItem, ...(prev[group.id] ?? [])],
    }));
    setDraftTitle('');
    setDraftContent('');
    setComposerOpen(false);
  };

  return (
    <ScrollArea className="flex-1 bg-white">
      <div className="mx-auto max-w-[820px] space-y-6 px-6 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-black/[0.07] bg-[#fafafa] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[#141414]">
              <BookOpen className="h-4 w-4 text-[#5b4ce6]" />
              <span>{group.name} · 群知识库</span>
            </div>
            <p className="mt-1 text-[12.5px] text-[#5f5f64]">
              自动沉淀本群共享附件、架构规范与 Agent 协作结论，所有群内 Agent
              发言时可随时检索。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setComposerOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#141414] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#2a2a2e]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>记录笔记</span>
            </button>
            {onBackToMessages ? (
              <button
                type="button"
                onClick={onBackToMessages}
                className="rounded-full bg-[#f3f4f6] px-3 py-1.5 text-[12.5px] font-medium text-[#141414] transition-colors hover:bg-[#e9ebef]"
              >
                返回消息
              </button>
            ) : null}
          </div>
        </div>

        {composerOpen ? (
          <form
            onSubmit={handleAddNote}
            className="space-y-3 rounded-2xl border border-black/[0.1] bg-white p-4 shadow-xs"
          >
            <input
              type="text"
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
              placeholder="知识条目主题，例如：API 鉴权约定"
              className="w-full rounded-xl border border-black/[0.1] bg-[#fafafa] px-3.5 py-2 text-[13.5px] text-[#141414] placeholder:text-[#0000004d] focus:border-[#141414] focus:bg-white focus:outline-none"
            />
            <textarea
              rows={3}
              value={draftContent}
              onChange={(event) => setDraftContent(event.target.value)}
              placeholder="输入要共享给本群成员与 Agent 的规范或背景说明…"
              className="w-full resize-none rounded-xl border border-black/[0.1] bg-[#fafafa] px-3.5 py-2 text-[13.5px] text-[#141414] placeholder:text-[#0000004d] focus:border-[#141414] focus:bg-white focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="rounded-full px-3.5 py-1.5 text-[12.5px] text-[#5f5f64] hover:bg-black/[0.05]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!draftTitle.trim() || !draftContent.trim()}
                className="rounded-full bg-[#141414] px-4 py-1.5 text-[12.5px] font-medium text-white disabled:opacity-40"
              >
                保存到知识库
              </button>
            </div>
          </form>
        ) : null}

        <section className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[#5f5f64]">
            <Pin className="h-3.5 w-3.5" />
            <span>群聊议题与核心上下文</span>
          </div>
          <div className="rounded-2xl border border-black/[0.07] bg-white px-4 py-3.5 text-[13.5px] leading-relaxed text-[#141414]">
            {group.topic || '暂未设置群聊议题。'}
          </div>
        </section>

        <section className="space-y-2.5">
          <div className="flex items-center justify-between text-[12.5px] font-medium text-[#5f5f64]">
            <span>共享文件与附件 ({sharedFiles.length})</span>
          </div>
          {sharedFiles.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-black/[0.1] px-4 py-6 text-center text-[13px] text-[#00000059]">
              在消息中发送文件或设计规范后，会自动归档到这里。
            </div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {sharedFiles.map(({ attachment, senderName }) => (
                <a
                  key={attachment.id}
                  href={attachment.url || '#'}
                  download={attachment.name}
                  className="flex items-center gap-3 rounded-2xl border border-black/[0.07] bg-[#fafafa] px-3.5 py-3 transition-colors hover:border-black/[0.16] hover:bg-[#f5f5f7]"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-[#5b4ce6] shadow-2xs ring-1 ring-black/[0.05]">
                    {attachment.mimeType.includes('json') ? (
                      <FileCode2 className="h-4 w-4" />
                    ) : (
                      <FileText className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium text-[#141414]">
                      {attachment.name}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[#5f5f64]">
                      {senderName} · {formatByteSize(attachment.size)}
                    </div>
                  </div>
                </a>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[#5f5f64]">
            <Sparkles className="h-3.5 w-3.5 text-[#5b4ce6]" />
            <span>已沉淀要点与笔记 ({extractedSpecs.length})</span>
          </div>
          {extractedSpecs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-black/[0.1] px-4 py-6 text-center text-[13px] text-[#00000059]">
              暂无沉淀条目，点击右上角「记录笔记」或让 Agent 总结讨论要点。
            </div>
          ) : (
            <div className="space-y-2.5">
              {extractedSpecs.map((item) => (
                <article
                  key={item.id}
                  className="rounded-2xl border border-black/[0.07] bg-white p-4 transition-colors hover:border-black/[0.14]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[13.5px] font-semibold text-[#141414]">
                      {item.title}
                    </h3>
                    <span className="text-[11.5px] text-[#00000052]">
                      {item.author}
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-3 text-[13px] leading-relaxed whitespace-pre-line text-[#5f5f64]">
                    {item.content}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </ScrollArea>
  );
}
