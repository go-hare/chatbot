import type { Sender } from '@chatbot/shared-util-domain';
import { describe, expect, it } from 'vitest';
import {
  buildMentionDirectory,
  extractComposerMentionChips,
  getMentionPillClasses,
  removeMentionFromText,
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

    it('returns borderless background-free colored text classes for message mentions', () => {
      const messageClasses = platforms.map((platform) =>
        getMentionPillClasses('agent', platform, 'message')
      );
      expect(new Set(messageClasses).size).toBe(platforms.length);

      for (const [index, classes] of messageClasses.entries()) {
        const platform = platforms[index];
        expect(classes).toBe(
          `font-medium text-[var(--ui-mention-${platform}-ink)]`
        );
        expect(classes).not.toMatch(/\bbg-/);
        expect(classes).not.toMatch(/\bring-/);
        expect(classes).not.toMatch(/\brounded-/);
        expect(classes).not.toMatch(/\bpx-/);
        expect(classes).not.toContain('inline-flex');
      }

      const humanMessage = getMentionPillClasses('human', undefined, 'message');
      expect(humanMessage).toBe('font-medium text-brand-human');
      expect(humanMessage).not.toMatch(/\bbg-/);
      expect(humanMessage).not.toMatch(/\bring-/);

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
      expect(fallbackMessage).toBe('font-medium text-brand-violet');
      expect(fallbackMessage).not.toMatch(/\bbg-/);
      expect(fallbackMessage).not.toMatch(/\bring-/);
      expect(fallbackMessage).toBe(opencodeMessage);
    });

    it('never adds layout-shifting or double-ring shadow classes in composer variant', () => {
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
        expect(classes).not.toMatch(/\bshadow-/);
      }
    });

    it('returns distinct bordered pill chip classes for each platform and for humans', () => {
      const chipClasses = platforms.map((platform) =>
        getMentionPillClasses('agent', platform, 'chip')
      );
      expect(new Set(chipClasses).size).toBe(platforms.length);

      for (const classes of [
        getMentionPillClasses('human', undefined, 'chip'),
        getMentionPillClasses('agent', undefined, 'chip'),
        ...chipClasses,
      ]) {
        expect(classes).toContain('rounded-full');
        expect(classes).toContain('border');
        expect(classes).toContain('inline-flex');
      }
    });
  });

  describe('extractComposerMentionChips', () => {
    const directory = buildMentionDirectory(SAMPLE_MEMBERS);

    it('resolves group members by name, badge, platform, or first word and deduplicates by member id', () => {
      const input =
        '@Claude 架构师 先看，@Claude 补充，同步给 @周云，最后请 @deepseek 分析';
      const segments = tokenizeMentions(input, directory);
      const chips = extractComposerMentionChips(segments, SAMPLE_MEMBERS);

      expect(chips).toEqual([
        {
          key: 'agent-claude',
          label: 'Claude 架构师',
          rawText: '@Claude 架构师',
          mentionKind: 'agent',
          platform: 'claude',
          sender: SAMPLE_MEMBERS[0],
        },
        {
          key: 'user-zhou',
          label: '周云',
          rawText: '@周云',
          mentionKind: 'human',
          sender: SAMPLE_MEMBERS[4],
        },
        {
          key: 'agent-deepseek',
          label: 'DeepSeek 分析师',
          rawText: '@deepseek',
          mentionKind: 'agent',
          platform: 'deepseek',
          sender: SAMPLE_MEMBERS[3],
        },
      ]);
    });

    it('falls back to handle-based chips when a mention does not match a group member', () => {
      const segments = tokenizeMentions('@UnknownBot 看看 @unknownbot', directory);
      const chips = extractComposerMentionChips(segments, SAMPLE_MEMBERS);

      expect(chips).toEqual([
        {
          key: 'unknownbot',
          label: 'UnknownBot',
          rawText: '@UnknownBot',
          mentionKind: 'agent',
        },
      ]);
    });
  });

  describe('removeMentionFromText', () => {
    const directory = buildMentionDirectory(SAMPLE_MEMBERS);

    it('removes a leading mention and cleans up leading whitespace', () => {
      const input = '@Claude 架构师 你负责 1+1 @Antigravity 你负责 2+2';
      expect(
        removeMentionFromText(input, directory, 'agent-claude', SAMPLE_MEMBERS)
      ).toBe('你负责 1+1 @Antigravity 你负责 2+2');
    });

    it('removes a middle mention and collapses a single following space to avoid double spaces', () => {
      const input = '@Claude 架构师 你负责 1+1 @Antigravity 你负责 2+2';
      expect(
        removeMentionFromText(
          input,
          directory,
          'agent-antigravity',
          SAMPLE_MEMBERS
        )
      ).toBe('@Claude 架构师 你负责 1+1 你负责 2+2');
    });

    it('removes repeated alias mentions for the same member and trims dangling space at the end', () => {
      expect(
        removeMentionFromText(
          '@Claude 架构师 你好 @Claude 请看',
          directory,
          'agent-claude',
          SAMPLE_MEMBERS
        )
      ).toBe('你好 请看');

      expect(
        removeMentionFromText(
          '同步给 @周云',
          directory,
          'user-zhou',
          SAMPLE_MEMBERS
        )
      ).toBe('同步给');

      expect(
        removeMentionFromText(
          '@Antigravity ',
          directory,
          'agent-antigravity',
          SAMPLE_MEMBERS
        )
      ).toBe('');
    });

    it('returns the original text unchanged when the target key is absent', () => {
      const input = '请 @Antigravity 跟进';
      expect(
        removeMentionFromText(input, directory, 'agent-claude', SAMPLE_MEMBERS)
      ).toBe(input);
    });
  });
});
