import type { Sender } from '@chatbot/shared-util-domain';
import { describe, expect, it } from 'vitest';
import {
  buildMentionDirectory,
  getMentionPillClasses,
  tokenizeMentions,
} from './mention-highlight';

const SAMPLE_MEMBERS: readonly Sender[] = [
  {
    kind: 'agent',
    id: 'agent-claude',
    name: 'Claude 架构师',
    platform: 'claude',
    badge: 'Claude',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-antigravity',
    name: 'Antigravity',
    platform: 'antigravity',
    badge: 'Antigravity',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-codex',
    name: 'Codex 工程师',
    platform: 'codex',
    badge: 'Codex',
    wakeState: 'online',
  },
  {
    kind: 'agent',
    id: 'agent-deepseek',
    name: 'DeepSeek 分析师',
    platform: 'deepseek',
    badge: 'DeepSeek',
    wakeState: 'online',
  },
  {
    kind: 'human',
    id: 'user-zhou',
    name: '周云',
    isSelf: false,
  },
];

describe('mention-highlight', () => {
  describe('buildMentionDirectory', () => {
    it('maps multi-word agent names, badges, and platforms to normalized platform keys', () => {
      const directory = buildMentionDirectory(SAMPLE_MEMBERS);

      expect(directory.agentTokens).toContain('claude 架构师');
      expect(directory.agentTokens).toContain('codex 工程师');
      expect(directory.humanTokens).toContain('周云');
      expect(directory.tokenPlatformMap?.get('claude 架构师')).toBe('claude');
      expect(directory.tokenPlatformMap?.get('antigravity')).toBe('antigravity');
      expect(directory.tokenPlatformMap?.get('codex 工程师')).toBe('codex');
      expect(directory.tokenPlatformMap?.get('deepseek 分析师')).toBe(
        'deepseek'
      );
    });

    it('falls back to default directory when members are undefined or empty', () => {
      const fromUndefined = buildMentionDirectory(undefined);
      const fromEmpty = buildMentionDirectory([]);

      expect(fromUndefined.agentTokens).toContain('claude');
      expect(fromUndefined.agentTokens).toContain('antigravity');
      expect(fromUndefined.humanTokens).toContain('周云');
      expect(fromUndefined).toBe(fromEmpty);
    });
  });

  describe('tokenizeMentions', () => {
    const directory = buildMentionDirectory(SAMPLE_MEMBERS);

    it('tokenizes multi-agent and human mentions while preserving exact original text', () => {
      const input =
        '@Claude 架构师 你负责 1+1 @Antigravity 你负责 2+2，同步给 @周云';
      const segments = tokenizeMentions(input, directory);

      expect(segments).toEqual([
        {
          kind: 'mention',
          text: '@Claude 架构师',
          mentionKind: 'agent',
          platform: 'claude',
        },
        { kind: 'text', text: ' 你负责 1+1 ' },
        {
          kind: 'mention',
          text: '@Antigravity',
          mentionKind: 'agent',
          platform: 'antigravity',
        },
        { kind: 'text', text: ' 你负责 2+2，同步给 ' },
        {
          kind: 'mention',
          text: '@周云',
          mentionKind: 'human',
        },
      ]);
      expect(segments.map((segment) => segment.text).join('')).toBe(input);
    });

    it('rejects email addresses and scoped npm packages', () => {
      const input =
        '发给 alice@example.com，不要匹配 @chatbot/chat-ui 或 @scope/pkg。';
      const segments = tokenizeMentions(input, directory);

      expect(segments).toEqual([{ kind: 'text', text: input }]);
    });

    it('preserves typed casing and supports trailing newlines losslessly', () => {
      const input = '@claude 架构师 看看\n@CODEX 工程师 跟进\n';
      const segments = tokenizeMentions(input, directory);

      expect(segments.filter((segment) => segment.kind === 'mention')).toEqual([
        {
          kind: 'mention',
          text: '@claude 架构师',
          mentionKind: 'agent',
          platform: 'claude',
        },
        {
          kind: 'mention',
          text: '@CODEX 工程师',
          mentionKind: 'agent',
          platform: 'codex',
        },
      ]);
      expect(segments.map((segment) => segment.text).join('')).toBe(input);
    });

    it('returns empty array for empty input and plain text segment when no @ is present', () => {
      expect(tokenizeMentions('', directory)).toEqual([]);
      expect(tokenizeMentions('普通文本消息', directory)).toEqual([
        { kind: 'text', text: '普通文本消息' },
      ]);
    });
  });

  describe('getMentionPillClasses', () => {
    const platforms = [
      'claude',
      'antigravity',
      'codex',
      'deepseek',
      'kimi',
      'qwen',
      'grok',
      'doubao',
      'minimax',
    ] as const;

    it('returns distinct platform palettes for agents and green palette for humans', () => {
      const messageClasses = platforms.map((platform) =>
        getMentionPillClasses('agent', platform, 'message')
      );
      expect(new Set(messageClasses).size).toBe(platforms.length);

      const humanMessage = getMentionPillClasses('human', undefined, 'message');
      expect(humanMessage).toContain('bg-status-online-bg');
      expect(humanMessage).toContain('text-brand-human');

      const fallbackMessage = getMentionPillClasses(
        'agent',
        'cursor',
        'message'
      );
      const opencodeMessage = getMentionPillClasses(
        'agent',
        'opencode',
        'message'
      );
      expect(fallbackMessage).toContain('bg-brand-violet-soft');
      expect(fallbackMessage).toBe(opencodeMessage);
    });

    it('never adds layout-shifting classes in composer variant so textarea caret alignment stays exact', () => {
      const composerVariants = [
        getMentionPillClasses('human', undefined, 'composer'),
        getMentionPillClasses('agent', undefined, 'composer'),
        ...platforms.map((platform) =>
          getMentionPillClasses('agent', platform, 'composer')
        ),
      ];

      for (const classes of composerVariants) {
        expect(classes).not.toMatch(/\bpx-/);
        expect(classes).not.toMatch(/\bmx-/);
        expect(classes).not.toMatch(/\bpy-/);
        expect(classes).not.toContain('font-medium');
        expect(classes).not.toContain('inline-flex');
        expect(classes).toContain('shadow-[');
      }
    });
  });
});
