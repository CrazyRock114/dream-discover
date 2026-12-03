import {
  formatDreamDate,
  formatDuration,
  getDreamTimeGroup,
  normalizeMood,
  sanitizeErrorMessage,
  stripMarkdown,
} from '@/constants/dream';
import { parseInlineTokens, parseMarkdownBlocks } from '@/components/MarkdownRenderer';
import { inferAudioMeta } from '@/utils';

describe('stripMarkdown', () => {
  it('彻底清洗标题、加粗、斜体、列表、引用、链接与多余换行', () => {
    const raw = `
### 一、核心意象

**飞翔** 与 *坠落* 并存，参考 [潜意识线索](https://example.com)

> 梦是潜意识的来信

- 第一点：\`情绪释放\`
1. 第二点：自我整合
---
`;
    const cleaned = stripMarkdown(raw);
    expect(cleaned).not.toContain('###');
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('`');
    expect(cleaned).not.toContain('https://example.com');
    expect(cleaned).toContain('一、核心意象');
    expect(cleaned).toContain('飞翔 与 坠落 并存');
    expect(cleaned).toContain('梦是潜意识的来信');
    expect(cleaned).toContain('第一点：情绪释放');
  });
});

describe('MarkdownRenderer parsers', () => {
  it('正确解析标题、列表、引用、分割线与段落', () => {
    const blocks = parseMarkdownBlocks(
      '### 梦象总览\n\n> 心念所至\n\n- 飞翔\n1. 落地\n---\n普通正文'
    );
    expect(blocks).toEqual([
      { type: 'heading', level: 3, content: '梦象总览' },
      { type: 'quote', content: '心念所至' },
      { type: 'bullet', content: '飞翔' },
      { type: 'ordered', index: '1', content: '落地' },
      { type: 'hr' },
      { type: 'paragraph', content: '普通正文' },
    ]);
  });

  it('正确拆分行内加粗、斜体与代码标记', () => {
    const tokens = parseInlineTokens('包含 **加粗**、*斜体* 和 `关键意象` 文本');
    expect(tokens).toEqual([
      { type: 'text', text: '包含 ' },
      { type: 'bold', text: '加粗' },
      { type: 'text', text: '、' },
      { type: 'italic', text: '斜体' },
      { type: 'text', text: ' 和 ' },
      { type: 'code', text: '关键意象' },
      { type: 'text', text: ' 文本' },
    ]);
  });
});

describe('sanitizeErrorMessage', () => {
  it('屏蔽 DATABASE_URL 与数据库/网络底层异常，不泄露给终端用户', () => {
    expect(sanitizeErrorMessage('DATABASE_URL is not set', '保存失败')).toBe('保存失败');
    expect(
      sanitizeErrorMessage('relation "dreamdis_dreams" does not exist', '加载失败')
    ).toBe('加载失败');
    expect(sanitizeErrorMessage('Failed to fetch', '加载失败')).toBe('网络连接异常，请稍后重试');
    expect(sanitizeErrorMessage('AbortError', '加载失败')).toBe('请求超时，请检查网络后重试');
    expect(sanitizeErrorMessage('验证码错误，剩余 3 次机会', '验证失败')).toBe(
      '验证码错误，剩余 3 次机会'
    );
  });
});

describe('mood / date / audio helpers', () => {
  it('兼容旧版 bad 情绪值并规范化为 nightmare', () => {
    expect(normalizeMood('bad')).toBe('nightmare');
    expect(normalizeMood('nightmare')).toBe('nightmare');
    expect(normalizeMood('good')).toBe('good');
    expect(normalizeMood('neutral')).toBe('neutral');
    expect(normalizeMood('unknown')).toBeNull();
  });

  it('格式化时长与按今天/本周/月份分组', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(65)).toBe('01:05');

    const now = new Date('2026-05-15T10:00:00.000Z');
    expect(getDreamTimeGroup('2026-05-15T08:00:00.000Z', now)).toBe('今天');
    expect(getDreamTimeGroup('2026-05-12T08:00:00.000Z', now)).toBe('本周');
    expect(getDreamTimeGroup('2026-03-02T08:00:00.000Z', now)).toBe('2026年3月');
    expect(formatDreamDate('2025-01-05T08:00:00.000Z', now)).toBe('2025年01月05日');
  });

  it('根据 Web Blob MIME 动态推断匹配的文件扩展名', () => {
    expect(inferAudioMeta('audio/webm;codecs=opus', 'blob-uuid')).toEqual({
      mimeType: 'audio/webm',
      fileName: 'recording.webm',
    });
    expect(inferAudioMeta('audio/mp4', 'blob-uuid')).toEqual({
      mimeType: 'audio/mp4',
      fileName: 'recording.m4a',
    });
  });
});
