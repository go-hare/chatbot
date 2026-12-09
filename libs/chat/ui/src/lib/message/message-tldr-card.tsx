import { useState } from 'react';
import { MessagePrimitive } from '@assistant-ui/react';
import type { ChatMessage } from '@chatbot/shared-util-domain';
import { cn } from '@chatbot/shared-ui';
import { MarkdownText } from '../markdown-text';
import { ReasoningBlock } from '../reasoning-block';

function BubbleMarkdown() {
  return <MarkdownText />;
}

export function deriveMessageSummary(message: ChatMessage): string {
  const explicit = message.summary?.trim();
  if (explicit) {
    return explicit;
  }
  const plain = message.text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>|]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const candidate = (plain ?? message.text).replace(/\s+/g, ' ').trim();
  if (candidate.length <= 72) {
    return candidate;
  }
  return `${candidate.slice(0, 72)}…`;
}

export interface MessageTldrCardProps {
  readonly message: ChatMessage;
  readonly isRightAligned: boolean;
}

export function MessageTldrCard({
  message,
  isRightAligned,
}: MessageTldrCardProps) {
  const [open, setOpen] = useState(false);
  const summaryText = deriveMessageSummary(message);
  const surfaceClass = isRightAligned ? 'bg-[#fffdf9]' : 'bg-white';

  return (
    <div>
      <p className="text-[15px] leading-[1.45] text-[#141414]">
        <span className="mr-[7px] inline-flex h-5 items-center rounded-[6px] bg-[linear-gradient(120deg,#ffd9c4,#e6dcff,#cfe2ff)] px-[7px] align-[1px] text-[11.5px] font-semibold leading-none text-[#141414]">
          总结
        </span>
        <span>{summaryText}</span>
      </p>

      {open ? (
        <div
          className={cn(
            'mt-2.5 rounded-[11px] border border-[#0000000d] px-3 py-2',
            surfaceClass
          )}
        >
          <MessagePrimitive.Parts
            components={{
              Text: BubbleMarkdown,
              Reasoning: ReasoningBlock,
            }}
          />
          <button
            type="button"
            aria-expanded={true}
            onClick={() => setOpen(false)}
            className="mt-2 inline-flex cursor-pointer items-center gap-1 text-[13.5px] font-semibold text-[#141414] hover:underline"
          >
            收起
          </button>
        </div>
      ) : (
        <div
          onClick={() => setOpen(true)}
          className={cn(
            'mt-2.5 cursor-pointer rounded-[11px] border border-[#0000000d] px-3 py-2',
            surfaceClass
          )}
        >
          <div className="max-h-[62px] overflow-hidden text-[14.5px] text-[#2a2a30] [mask-image:linear-gradient(#0000009e,#0000)]">
            <MessagePrimitive.Parts
              components={{
                Text: BubbleMarkdown,
              }}
            />
          </div>
          <button
            type="button"
            aria-expanded={false}
            onClick={(event) => {
              event.stopPropagation();
              setOpen(true);
            }}
            className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[13.5px] font-semibold text-[#141414] hover:underline"
          >
            展开详情
          </button>
        </div>
      )}
    </div>
  );
}
