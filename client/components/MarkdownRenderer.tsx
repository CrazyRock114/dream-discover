import React, { useMemo } from 'react';
import { View, Text } from 'react-native';

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string };

export type MarkdownBlock =
  | { type: 'heading'; level: number; content: string }
  | { type: 'paragraph'; content: string }
  | { type: 'bullet'; content: string }
  | { type: 'ordered'; index: string; content: string }
  | { type: 'quote'; content: string }
  | { type: 'hr' };

/**
 * 解析单行行内 Markdown：**加粗**、*斜体*、`代码`
 */
export function parseInlineTokens(input: string): InlineToken[] {
  if (!input) return [];
  const tokens: InlineToken[] = [];
  const pattern = /\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\n]+\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: input.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if ((raw.startsWith('**') && raw.endsWith('**')) || (raw.startsWith('__') && raw.endsWith('__'))) {
      tokens.push({ type: 'bold', text: raw.slice(2, -2) });
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      tokens.push({ type: 'italic', text: raw.slice(1, -1) });
    } else {
      tokens.push({ type: 'text', text: raw });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: 'text', text: input.slice(lastIndex) });
  }

  return tokens;
}

/**
 * 将 Markdown 文本拆分为结构化块，适配流式渐进文本且零外部依赖
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  if (!markdown) return [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const text = paragraphLines.join('\n').trim();
    if (text) {
      blocks.push({ type: 'paragraph', content: text });
    }
    paragraphLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushParagraph();
      blocks.push({ type: 'hr' });
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})[ \t]+(\S.*)$/);
    if (headingMatch) {
      flushParagraph();
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        content: headingMatch[2].trim(),
      });
      continue;
    }

    const quoteMatch = trimmed.match(/^>[ \t]?(.*)$/);
    if (quoteMatch) {
      flushParagraph();
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === 'quote') {
        prev.content = `${prev.content}\n${quoteMatch[1]}`;
      } else {
        blocks.push({ type: 'quote', content: quoteMatch[1] });
      }
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*+•][ \t]+(\S.*)$/);
    if (bulletMatch) {
      flushParagraph();
      blocks.push({ type: 'bullet', content: bulletMatch[1] });
      continue;
    }

    const orderedMatch = trimmed.match(/^(\d+)[.、][ \t]+(\S.*)$/);
    if (orderedMatch) {
      flushParagraph();
      blocks.push({
        type: 'ordered',
        index: orderedMatch[1],
        content: orderedMatch[2],
      });
      continue;
    }

    paragraphLines.push(trimmed);
  }

  flushParagraph();
  return blocks;
}

interface MarkdownRendererProps {
  content: string;
  accentColor?: string;
  textColor?: string;
}

function InlineText({
  text,
  accentColor,
  textColor,
  fontSize = 14,
  lineHeight = 23,
  fontWeight,
}: {
  text: string;
  accentColor: string;
  textColor: string;
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: '400' | '500' | '600' | '700';
}) {
  const tokens = useMemo(() => parseInlineTokens(text), [text]);

  return (
    <Text
      selectable
      style={{
        color: textColor,
        fontSize,
        lineHeight,
        fontWeight,
        flexShrink: 1,
      }}
    >
      {tokens.map((tok, idx) => {
        if (tok.type === 'bold') {
          return (
            <Text key={idx} style={{ fontWeight: '700', color: '#FFFFFF' }}>
              {tok.text}
            </Text>
          );
        }
        if (tok.type === 'italic') {
          return (
            <Text key={idx} style={{ fontStyle: 'italic', color: accentColor }}>
              {tok.text}
            </Text>
          );
        }
        if (tok.type === 'code') {
          return (
            <Text
              key={idx}
              style={{
                backgroundColor: 'rgba(167, 139, 250, 0.16)',
                color: accentColor,
                fontSize: fontSize - 1,
              }}
            >
              {` ${tok.text} `}
            </Text>
          );
        }
        return <React.Fragment key={idx}>{tok.text}</React.Fragment>;
      })}
    </Text>
  );
}

/**
 * 轻量高性能跨端 Markdown 渲染组件（适配解梦对话流式输出与静态阅读）
 */
export function MarkdownRenderer({
  content,
  accentColor = '#C4B5FD',
  textColor = '#ECEAF6',
}: MarkdownRendererProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <View style={{ gap: 8 }}>
      {blocks.map((block, index) => {
        if (block.type === 'hr') {
          return (
            <View
              key={`hr-${index}`}
              style={{
                height: 1,
                backgroundColor: 'rgba(196, 181, 253, 0.16)',
                marginVertical: 4,
              }}
            />
          );
        }

        if (block.type === 'heading') {
          const size = block.level <= 2 ? 16 : 15;
          return (
            <View
              key={`h-${index}`}
              style={{
                marginTop: index === 0 ? 0 : 6,
                paddingBottom: 2,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <View
                style={{
                  width: 3,
                  height: size,
                  borderRadius: 2,
                  backgroundColor: accentColor,
                }}
              />
              <InlineText
                text={block.content}
                accentColor={accentColor}
                textColor="#FFFFFF"
                fontSize={size}
                lineHeight={22}
                fontWeight="700"
              />
            </View>
          );
        }

        if (block.type === 'quote') {
          return (
            <View
              key={`q-${index}`}
              style={{
                borderLeftWidth: 3,
                borderLeftColor: accentColor,
                backgroundColor: 'rgba(167, 139, 250, 0.08)',
                borderTopRightRadius: 10,
                borderBottomRightRadius: 10,
                paddingVertical: 8,
                paddingHorizontal: 12,
                marginVertical: 2,
              }}
            >
              <InlineText
                text={block.content}
                accentColor={accentColor}
                textColor="#DDD8F5"
                fontSize={13.5}
                lineHeight={21}
              />
            </View>
          );
        }

        if (block.type === 'bullet') {
          return (
            <View
              key={`b-${index}`}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 8,
                paddingLeft: 4,
              }}
            >
              <View
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: accentColor,
                  marginTop: 9,
                  flexShrink: 0,
                }}
              />
              <View style={{ flex: 1 }}>
                <InlineText
                  text={block.content}
                  accentColor={accentColor}
                  textColor={textColor}
                />
              </View>
            </View>
          );
        }

        if (block.type === 'ordered') {
          return (
            <View
              key={`o-${index}`}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 8,
                paddingLeft: 2,
              }}
            >
              <Text
                style={{
                  color: accentColor,
                  fontSize: 13,
                  fontWeight: '700',
                  lineHeight: 23,
                  minWidth: 18,
                }}
              >
                {`${block.index}.`}
              </Text>
              <View style={{ flex: 1 }}>
                <InlineText
                  text={block.content}
                  accentColor={accentColor}
                  textColor={textColor}
                />
              </View>
            </View>
          );
        }

        return (
          <View key={`p-${index}`}>
            <InlineText
              text={block.content}
              accentColor={accentColor}
              textColor={textColor}
            />
          </View>
        );
      })}
    </View>
  );
}
