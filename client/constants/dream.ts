import { Platform, type ViewStyle } from 'react-native';
import dayjs from 'dayjs';

export type InterpreterId = 'freud' | 'zhougong' | 'jung' | 'linxi';
export type DreamMood = 'good' | 'nightmare' | 'neutral';
export type InterpretationMode = 'detailed' | 'concise';

export interface InterpreterMeta {
  id: InterpreterId;
  name: string;
  english_name: string;
  title: string;
  tagline: string;
  description: string;
  style_tags: string[];
  sample_excerpt: string;
  accent_color: string;
  avatar_key: InterpreterId;
  suggested_questions: string[];
}

export const INTERPRETER_IDS: InterpreterId[] = ['freud', 'zhougong', 'jung', 'linxi'];

export const INTERPRETER_AVATARS: Record<InterpreterId, number> = {
  freud: require('@/assets/images/interpreters/freud.jpg'),
  zhougong: require('@/assets/images/interpreters/zhougong.jpg'),
  jung: require('@/assets/images/interpreters/jung.jpg'),
  linxi: require('@/assets/images/interpreters/linxi.jpg'),
};

export const INTERPRETER_ICONS: Record<InterpreterId, 'brain' | 'book-open' | 'compass' | 'feather'> = {
  freud: 'brain',
  zhougong: 'book-open',
  jung: 'compass',
  linxi: 'feather',
};

export const DEFAULT_INTERPRETERS: InterpreterMeta[] = [
  {
    id: 'freud',
    name: '弗洛伊德',
    english_name: 'Sigmund Freud',
    title: '精神分析学派创始人',
    tagline: '梦是通往潜意识的皇家大道',
    description: '以精神分析视角拆解梦境的显性叙事与隐性动机，温和照见被日常压抑的情绪与愿望。',
    style_tags: ['潜意识剖析', '愿望与防御', '意象拆解'],
    sample_excerpt: '「你反复在梦里推不开那扇门，也许并非外界阻拦，而是潜意识在替你暂缓一次尚未准备好的告别。」',
    accent_color: '#A78BFA',
    avatar_key: 'freud',
    suggested_questions: [
      '梦里最让我紧张的细节，在潜意识里可能象征什么？',
      '这和最近让我压抑或回避的事情有关吗？',
      '如果给这个梦续写一个结局，我想看到什么？',
    ],
  },
  {
    id: 'zhougong',
    name: '周公',
    english_name: 'Duke of Zhou',
    title: '传统易学解梦先贤',
    tagline: '梦象生于心念，顺势观照吉凶',
    description: '承袭《周公解梦》与传统易理象数，观照梦中物象之隐喻，赋予温润克制的行事启发。',
    style_tags: ['传统易学', '物象征兆', '顺势启发'],
    sample_excerpt: '「梦行涉水而见灯火，主心中虽有犹疑，前路却已有明引，宜稳步谋定而后动。」',
    accent_color: '#38BDF8',
    avatar_key: 'zhougong',
    suggested_questions: [
      '梦中出现的核心意象在传统解梦中代表何种征兆？',
      '这段梦境对我近期的选择有什么宜忌提醒？',
      '若以阴阳平衡观之，我当下最需调和的是什么？',
    ],
  },
  {
    id: 'jung',
    name: '荣格',
    english_name: 'Carl Jung',
    title: '分析心理学创始人',
    tagline: '直面梦中的阴影，走向完整自我',
    description: '从集体潜意识、原型意象与个体化进程切入，陪伴你与梦中陌生人、阴影和内在智慧对话。',
    style_tags: ['原型意象', '阴影整合', '自我成长'],
    sample_excerpt: '「梦里追逐你的黑影未必是敌人，它更像是你尚未接纳的那份力量，正呼唤你转身看见它。」',
    accent_color: '#F59E0B',
    avatar_key: 'jung',
    suggested_questions: [
      '梦中的关键角色，对应我人格里的哪一种原型？',
      '这个梦在提醒我去接纳自己的哪一面「阴影」？',
      '我可以怎样用积极想象继续与这个意象对话？',
    ],
  },
  {
    id: 'linxi',
    name: '林汐',
    english_name: 'Lin Xi',
    title: '现代睡眠与情绪心理师',
    tagline: '每个梦都是夜晚寄来的情绪手信',
    description: '结合现代睡眠科学与认知情绪视角，轻柔承接你在梦中残留的体感，陪你落地当下与自我关怀。',
    style_tags: ['情绪承接', '睡眠科学', '温和落地'],
    sample_excerpt: '「醒来后胸口还有一点紧绷是正常的——大脑正在帮白天来不及消化的压力找一个安全出口。」',
    accent_color: '#F472B6',
    avatar_key: 'linxi',
    suggested_questions: [
      '醒来后残留的这种情绪，和最近的生活压力有什么联系？',
      '今天我可以做一件什么小事来安抚自己？',
      '为什么我最近总是做节奏紧凑、很累的梦？',
    ],
  },
];

export function isInterpreterId(value: string | null | undefined): value is InterpreterId {
  return value === 'freud' || value === 'zhougong' || value === 'jung' || value === 'linxi';
}

export function getInterpreterMeta(
  id: string | null | undefined,
  interpreters: InterpreterMeta[] = DEFAULT_INTERPRETERS
): InterpreterMeta {
  const found = interpreters.find((item) => item.id === id);
  if (found) return found;
  const fallback = DEFAULT_INTERPRETERS.find((item) => item.id === id);
  return fallback || DEFAULT_INTERPRETERS[0];
}

export function getInterpreterAvatar(id: string | null | undefined): number {
  if (isInterpreterId(id)) {
    return INTERPRETER_AVATARS[id];
  }
  return INTERPRETER_AVATARS.freud;
}

/**
 * 在亮色解梦师主题色底上使用深色文字/图标（WCAG AA 对比度 7:1 - 10:1）
 */
export function getContrastTextOnAccent(): string {
  return '#0A0D1F';
}

export interface MoodOption {
  value: DreamMood;
  label: string;
  icon: 'moon' | 'ghost' | 'cloud';
  color: string;
  softBg: string;
  borderColor: string;
}

export const MOOD_OPTIONS: MoodOption[] = [
  {
    value: 'good',
    label: '好梦',
    icon: 'moon',
    color: '#C4B5FD',
    softBg: 'rgba(167, 139, 250, 0.16)',
    borderColor: 'rgba(196, 181, 253, 0.45)',
  },
  {
    value: 'nightmare',
    label: '噩梦',
    icon: 'ghost',
    color: '#FCA5A5',
    softBg: 'rgba(248, 113, 113, 0.16)',
    borderColor: 'rgba(252, 165, 165, 0.45)',
  },
  {
    value: 'neutral',
    label: '中性',
    icon: 'cloud',
    color: '#CBD5E1',
    softBg: 'rgba(148, 163, 184, 0.16)',
    borderColor: 'rgba(203, 213, 225, 0.4)',
  },
];

export const MOOD_MAP: Record<DreamMood, MoodOption> = {
  good: MOOD_OPTIONS[0],
  nightmare: MOOD_OPTIONS[1],
  neutral: MOOD_OPTIONS[2],
};

export function normalizeMood(mood: string | null | undefined): DreamMood | null {
  if (!mood) return null;
  if (mood === 'good') return 'good';
  if (mood === 'nightmare' || mood === 'bad') return 'nightmare';
  if (mood === 'neutral') return 'neutral';
  return null;
}

export const PRESET_TAGS = ['灵感来源', '印象深刻', '有待深度解读'];
export const MAX_TAGS = 5;
export const MAX_TAG_LENGTH = 30;
export const MAX_DREAM_CONTENT_LENGTH = 5000;
export const MAX_CHAT_MESSAGE_LENGTH = 1000;

/**
 * 清除文本中的 Markdown 语法标记，返回干净可读的摘要纯文本
 */
export function stripMarkdown(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, ''))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*([-*_]){3,}\s*$/gm, ' ')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export function formatDreamDate(iso: string, nowDate: Date = new Date()): string {
  const d = dayjs(iso);
  if (!d.isValid()) return '';
  const now = dayjs(nowDate);
  if (d.isSame(now, 'day')) {
    return `今天 ${d.format('HH:mm')}`;
  }
  if (d.isSame(now.subtract(1, 'day'), 'day')) {
    return `昨天 ${d.format('HH:mm')}`;
  }
  if (d.year() === now.year()) {
    return d.format('MM月DD日 HH:mm');
  }
  return d.format('YYYY年MM月DD日');
}

export function getDreamTimeGroup(iso: string, nowDate: Date = new Date()): string {
  const d = dayjs(iso);
  if (!d.isValid()) return '更早';
  const now = dayjs(nowDate);
  if (d.isSame(now, 'day')) return '今天';
  if (d.isAfter(now.startOf('day').subtract(7, 'day'))) return '本周';
  return d.format('YYYY年M月');
}

/**
 * 跨平台阴影样式：Web 使用 boxShadow 避免 RNW 弃用警告，Native 使用原生 shadow*
 */
export function createElevationShadow(
  color: string = 'rgba(88, 68, 196, 0.22)',
  offsetY: number = 6,
  radius: number = 18,
  elevation: number = 4
): ViewStyle {
  if (Platform.OS === 'web') {
    return {
      boxShadow: `0px ${offsetY}px ${radius}px ${color}`,
    } as ViewStyle;
  }
  return {
    shadowColor: color,
    shadowOffset: { width: 0, height: offsetY },
    shadowOpacity: 0.35,
    shadowRadius: radius,
    elevation,
  };
}

const TECHNICAL_ERROR_PATTERNS = [
  /DATABASE_URL/i,
  /ECONNREFUSED/i,
  /ENOTFOUND/i,
  /ETIMEDOUT/i,
  /postgres/i,
  /supabase/i,
  /relation\s+"[^"]+"/i,
  /syntax error/i,
  /Failed to fetch/i,
  /NetworkError/i,
  /Network request failed/i,
  /Load failed/i,
  /AbortError/i,
  /Unexpected token/i,
  /JSON Parse error/i,
  /Internal Server Error/i,
  /^HTTP\s+5\d\d$/i,
];

/**
 * 脱敏服务端/网络底层异常，避免向终端用户暴露数据库配置或技术栈错误
 */
export function sanitizeErrorMessage(raw: unknown, fallback: string): string {
  const msg =
    typeof raw === 'string'
      ? raw.trim()
      : raw instanceof Error
        ? raw.message.trim()
        : '';

  if (!msg) return fallback;

  if (/AbortError|timeout|超时/i.test(msg)) {
    return '请求超时，请检查网络后重试';
  }
  if (/Failed to fetch|NetworkError|Network request failed|Load failed/i.test(msg)) {
    return '网络连接异常，请稍后重试';
  }
  for (const pattern of TECHNICAL_ERROR_PATTERNS) {
    if (pattern.test(msg)) {
      return fallback;
    }
  }
  if (msg.length > 120) {
    return fallback;
  }
  return msg;
}
