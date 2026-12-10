import {
  MessagePrimitive,
  type ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { MarkdownText } from '../markdown-text';
import { ReasoningBlock } from '../reasoning-block';
import { ToolCallCard } from '../tool-call-card';
import { OptionListCard, isOptionListToolName } from './option-list-card';
import { ProcessGroup } from './process-group';
import {
  SubagentCard,
  SubagentParallelGroup,
  isSubagentToolName,
} from './subagent-card';

export const MESSAGE_PARTS_GROUP_BY: MessagePrimitive.GroupedParts.Props<
  'group-process' | 'group-subagent'
>['groupBy'] = (part) => {
  if (part.type === 'reasoning') {
    return ['group-process'];
  }
  if (part.type === 'tool-call') {
    if (isOptionListToolName(part.toolName)) {
      return null;
    }
    return isSubagentToolName(part.toolName)
      ? ['group-subagent']
      : ['group-process'];
  }
  return null;
};

function BubbleMarkdown() {
  return <MarkdownText />;
}

export function MessageGroupedParts() {
  return (
    <MessagePrimitive.GroupedParts
      groupBy={MESSAGE_PARTS_GROUP_BY}
      indicator="never"
    >
      {({ part, children }) => {
        switch (part.type) {
          case 'group-process':
            if (part.indices.length <= 1) {
              return <>{children}</>;
            }
            return (
              <ProcessGroup
                part={
                  part as MessagePrimitive.GroupedParts.GroupPart<'group-process'>
                }
              >
                {children}
              </ProcessGroup>
            );
          case 'group-subagent':
            if (part.indices.length <= 1) {
              return <>{children}</>;
            }
            return (
              <SubagentParallelGroup
                part={
                  part as MessagePrimitive.GroupedParts.GroupPart<'group-subagent'>
                }
              >
                {children}
              </SubagentParallelGroup>
            );
          case 'text':
            return <BubbleMarkdown />;
          case 'reasoning':
            return <ReasoningBlock {...part} />;
          case 'tool-call': {
            const toolProps = part as ToolCallMessagePartProps<
              Record<string, unknown>,
              unknown
            >;
            if (isOptionListToolName(toolProps.toolName)) {
              return <OptionListCard {...toolProps} />;
            }
            return isSubagentToolName(toolProps.toolName) ? (
              <SubagentCard {...toolProps} />
            ) : (
              <ToolCallCard {...toolProps} />
            );
          }
          default:
            return null;
        }
      }}
    </MessagePrimitive.GroupedParts>
  );
}
