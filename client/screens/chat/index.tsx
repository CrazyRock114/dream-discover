import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  FlatList,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  ScrollView,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
  type TextInputKeyPressEventData,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { Screen } from '@/components/Screen';
import { PageContainer } from '@/components/PageContainer';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { DreamShareModal } from '@/components/DreamShareModal';
import { ThinkingDots, VoiceWaveBars } from '@/components/MotionEffects';
import { useToast } from '@/components/Toast';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import { useVoiceInput } from '@/hooks/useVoiceInput';
import { refreshDeviceCredentials } from '@/hooks/useDeviceId';
import {
  BASE_URL,
  fetchDream,
  fetchInterpreters,
  fetchMessages,
  getCachedInterpreters,
  getHeaders,
  notifySessionExpired,
  type Dream,
} from '@/utils/api';
import { connectSSE, parseSSEEvent, type SSEHttpError } from '@/utils/sse';
import { invalidateDreamsCache } from '@/utils/storage';
import { copyOrShareText } from '@/utils/clipboard';
import {
  MAX_CHAT_MESSAGE_LENGTH,
  MOOD_MAP,
  formatDreamDate,
  formatDuration,
  getInterpreterAvatar,
  getInterpreterMeta,
  isInterpreterId,
  sanitizeErrorMessage,
  type InterpretationMode,
  type InterpreterId,
  type InterpreterMeta,
} from '@/constants/dream';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  stopped?: boolean;
  error?: string;
  retryAction?: {
    kind: 'interpret' | 'chat';
    prompt?: string;
  };
}

export default function ChatScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();

  const params = useSafeSearchParams<{ dreamId?: number; interpreter?: string }>();
  const dreamId = typeof params.dreamId === 'number' && params.dreamId > 0 ? params.dreamId : null;
  const initialInterpreter: InterpreterId = isInterpreterId(params.interpreter)
    ? params.interpreter
    : 'freud';

  const [interpreters, setInterpreters] = useState<InterpreterMeta[]>(getCachedInterpreters);
  const [activeInterpreter, setActiveInterpreter] = useState<InterpreterId>(initialInterpreter);
  const [dream, setDream] = useState<Dream | null>(null);
  const [dreamCardExpanded, setDreamCardExpanded] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[]>([]);
  const [inputText, setInputText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [initialLoading, setInitialLoading] = useState(Boolean(dreamId));
  const [switchingInterpreter, setSwitchingInterpreter] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<InterpretationMode>('detailed');
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [shareVisible, setShareVisible] = useState(false);

  const flatListRef = useRef<FlatList<ChatMessage>>(null);
  const sseCloseRef = useRef<(() => void) | null>(null);
  const activeStreamMsgIdRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);
  const isNearBottomRef = useRef(true);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLoadSeqRef = useRef(0);
  const prevParamInterpreterRef = useRef<string | undefined>(params.interpreter);
  const modeRef = useRef<InterpretationMode>(mode);
  modeRef.current = mode;

  const config = useMemo(
    () => getInterpreterMeta(activeInterpreter, interpreters),
    [activeInterpreter, interpreters]
  );

  const {
    isRecording: isVoiceRecording,
    isProcessing: isVoiceProcessing,
    recordingDuration,
    startRecording: startVoiceRecording,
    stopRecording: stopVoiceRecording,
    cancelRecording: cancelVoiceRecording,
  } = useVoiceInput();

  useEffect(() => {
    fetchInterpreters().then(setInterpreters).catch(() => undefined);
  }, []);

  // 仅当外部路由参数 params.interpreter 实际变化时同步解梦师，避免异步 setParams 期间发生回弹竞态
  useEffect(() => {
    if (params.interpreter === prevParamInterpreterRef.current) return;
    prevParamInterpreterRef.current = params.interpreter;
    if (isInterpreterId(params.interpreter)) {
      setActiveInterpreter(params.interpreter);
    }
  }, [params.interpreter]);

  const closeActiveSSE = useCallback(() => {
    if (sseCloseRef.current) {
      sseCloseRef.current();
      sseCloseRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      closeActiveSSE();
      if (scrollTimerRef.current) {
        clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
    };
  }, [closeActiveSSE]);

  const scrollToBottom = useCallback((animated = true) => {
    if (scrollTimerRef.current) {
      clearTimeout(scrollTimerRef.current);
    }
    scrollTimerRef.current = setTimeout(() => {
      flatListRef.current?.scrollToEnd({ animated });
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
    }, 60);
  }, []);

  // 仅当用户在底部附近时平滑跟随流式输出，用户向上阅读时绝不劫持滚动条
  useEffect(() => {
    if (messages.length > 0 && isNearBottomRef.current) {
      scrollToBottom(false);
    }
  }, [messages, scrollToBottom]);

  const handleListScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    const nearBottom = distanceFromBottom < 80;
    isNearBottomRef.current = nearBottom;
    setShowScrollBottom(!nearBottom && contentSize.height > layoutMeasurement.height + 120);
  }, []);

  const handleStopGeneration = useCallback(() => {
    closeActiveSSE();
    setIsStreaming(false);
    const targetId = activeStreamMsgIdRef.current;
    activeStreamMsgIdRef.current = null;
    if (targetId) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === targetId
            ? {
                ...m,
                streaming: false,
                stopped: true,
              }
            : m
        )
      );
    }
  }, [closeActiveSSE]);

  const runSSEStream = useCallback(
    async (options: {
      url: string;
      body: Record<string, unknown>;
      assistantMsgId: string;
      interpreterId: InterpreterId;
      retryAction: { kind: 'interpret' | 'chat'; prompt?: string };
      allowDeviceRetry?: boolean;
    }) => {
      const { url, body, assistantMsgId, interpreterId, retryAction, allowDeviceRetry = true } =
        options;

      closeActiveSSE();
      activeStreamMsgIdRef.current = assistantMsgId;
      setIsStreaming(true);

      let headers: Record<string, string>;
      try {
        headers = await getHeaders();
      } catch (err) {
        if (!isMountedRef.current) return;
        const msg = sanitizeErrorMessage(err, '连接解梦师失败，请重试');
        setIsStreaming(false);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, streaming: false, error: msg, retryAction } : m
          )
        );
        showToast(msg, 'error');
        return;
      }

      if (!isMountedRef.current) return;

      let receivedDone = false;
      let receivedError = false;

      const conn = connectSSE(
        url,
        body,
        headers,
        (rawData) => {
          if (!isMountedRef.current) return;
          const evt = parseSSEEvent(rawData);
          if (!evt) return;

          if (evt.type === 'chunk') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, content: m.content + evt.content } : m
              )
            );
          } else if (evt.type === 'done') {
            receivedDone = true;
            if (evt.suggested_questions && evt.suggested_questions.length > 0) {
              setSuggestedQuestions(evt.suggested_questions);
            }
          } else if (evt.type === 'error') {
            receivedError = true;
            const safeMsg = sanitizeErrorMessage(evt.error, '解梦生成中断，请点击重试');
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? { ...m, streaming: false, error: safeMsg, retryAction }
                  : m
              )
            );
            showToast(safeMsg, 'error');
          }
        },
        () => {
          if (!isMountedRef.current) return;
          setIsStreaming(false);
          activeStreamMsgIdRef.current = null;
          sseCloseRef.current = null;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantMsgId) return m;
              if (!m.content.trim() && !m.error) {
                return {
                  ...m,
                  streaming: false,
                  error: '解梦师暂时没有回应，请点击重试',
                  retryAction,
                };
              }
              return { ...m, streaming: false };
            })
          );
          if (receivedDone && !receivedError) {
            setDream((prev) => {
              if (!prev) return prev;
              const nextInterpreters = prev.interpreters.includes(interpreterId)
                ? prev.interpreters
                : [...prev.interpreters, interpreterId];
              return { ...prev, interpreter: interpreterId, interpreters: nextInterpreters };
            });
            invalidateDreamsCache().catch(() => undefined);
          }
        },
        async (err: SSEHttpError) => {
          if (!isMountedRef.current) return;

          if (err.status === 401 && err.code === 'INVALID_DEVICE_TOKEN' && allowDeviceRetry) {
            try {
              await refreshDeviceCredentials();
              runSSEStream({ ...options, allowDeviceRetry: false });
              return;
            } catch {
              // fall through to show error
            }
          }

          if (err.status === 401 && err.code === 'SESSION_EXPIRED') {
            notifySessionExpired('登录已过期，请重新登录');
          }

          const safeMsg = sanitizeErrorMessage(err, '连接解梦师失败，请重试');
          setIsStreaming(false);
          activeStreamMsgIdRef.current = null;
          sseCloseRef.current = null;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, streaming: false, error: safeMsg, retryAction }
                : m
            )
          );
          showToast(safeMsg, 'error');
        }
      );

      sseCloseRef.current = conn.close;
    },
    [closeActiveSSE, showToast]
  );

  const startInterpretation = useCallback(
    (dId: number, interp: InterpreterId, interpMode: InterpretationMode, regenerate = false) => {
      const assistantMsgId = `interpret-${Date.now()}`;
      const retryAction = { kind: 'interpret' as const };
      setMessages((prev) => [
        ...prev.filter((m) => !m.error),
        {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          streaming: true,
          retryAction,
        },
      ]);
      isNearBottomRef.current = true;

      runSSEStream({
        url: `${BASE_URL}/api/v1/dreams/${dId}/interpret`,
        body: { interpreter: interp, mode: interpMode, regenerate },
        assistantMsgId,
        interpreterId: interp,
        retryAction,
      });
    },
    [runSSEStream]
  );

  const sendFollowUp = useCallback(
    (rawPrompt?: string, reuseExistingUserBubble = false) => {
      const msg = (rawPrompt ?? inputText).trim();
      if (!msg || !dreamId || isStreaming) return;

      const userMsgId = `user-${Date.now()}`;
      const assistantMsgId = `assistant-${Date.now() + 1}`;
      const retryAction = { kind: 'chat' as const, prompt: msg };

      if (!rawPrompt) {
        setInputText('');
      }
      isNearBottomRef.current = true;

      setMessages((prev) => {
        const cleaned = prev.filter((m) => !(m.role === 'assistant' && m.error && !m.content));
        const nextList: ChatMessage[] = reuseExistingUserBubble
          ? cleaned
          : [...cleaned, { id: userMsgId, role: 'user', content: msg }];
        return [
          ...nextList,
          { id: assistantMsgId, role: 'assistant', content: '', streaming: true, retryAction },
        ];
      });

      runSSEStream({
        url: `${BASE_URL}/api/v1/dreams/${dreamId}/chat`,
        body: {
          message: msg,
          interpreter: activeInterpreter,
          mode: modeRef.current,
        },
        assistantMsgId,
        interpreterId: activeInterpreter,
        retryAction,
      });
    },
    [inputText, dreamId, isStreaming, activeInterpreter, runSSEStream]
  );

  const handleRetryMessage = useCallback(
    (item: ChatMessage) => {
      if (!dreamId || isStreaming || !item.retryAction) return;
      setMessages((prev) => prev.filter((m) => m.id !== item.id));

      if (item.retryAction.kind === 'interpret') {
        startInterpretation(dreamId, activeInterpreter, modeRef.current, true);
      } else if (item.retryAction.prompt) {
        sendFollowUp(item.retryAction.prompt, true);
      }
    },
    [dreamId, isStreaming, activeInterpreter, startInterpretation, sendFollowUp]
  );

  const loadSession = useCallback(
    async (targetDreamId: number, targetInterpreter: InterpreterId, isInitial: boolean) => {
      const seq = ++sessionLoadSeqRef.current;
      closeActiveSSE();
      setIsStreaming(false);
      setLoadError(null);

      if (isInitial) {
        setInitialLoading(true);
      } else {
        setSwitchingInterpreter(true);
      }

      try {
        const [dreamData, messagesData] = await Promise.all([
          fetchDream(targetDreamId),
          fetchMessages(targetDreamId, targetInterpreter),
        ]);

        if (!isMountedRef.current || seq !== sessionLoadSeqRef.current) return;

        setDream(dreamData);
        const meta = getInterpreterMeta(targetInterpreter, interpreters);
        setSuggestedQuestions(meta.suggested_questions);

        const chatMsgs: ChatMessage[] = messagesData.map((m) => ({
          id: String(m.id),
          role: m.role,
          content: m.content,
        }));

        if (chatMsgs.length === 0) {
          setMessages([]);
          setInitialLoading(false);
          setSwitchingInterpreter(false);
          startInterpretation(targetDreamId, targetInterpreter, modeRef.current, false);
        } else {
          setMessages(chatMsgs);
          setInitialLoading(false);
          setSwitchingInterpreter(false);
        }
      } catch (err) {
        if (!isMountedRef.current || seq !== sessionLoadSeqRef.current) return;
        const msg = sanitizeErrorMessage(err, '加载梦境对话失败，请稍后重试');
        setLoadError(msg);
        setInitialLoading(false);
        setSwitchingInterpreter(false);
        showToast(msg, 'error');
      }
    },
    [closeActiveSSE, interpreters, startInterpretation, showToast]
  );

  // 加载当前梦境 + 当前解梦师会话（无参时立即结束 loading 展现错误态，绝不无限转圈）
  useEffect(() => {
    if (!dreamId) {
      setInitialLoading(false);
      setLoadError('缺少有效的梦境编号，无法进入解梦对话');
      return;
    }
    loadSession(dreamId, activeInterpreter, dream === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dreamId, activeInterpreter]);

  const handleQuickSwitchInterpreter = useCallback(
    (nextId: InterpreterId) => {
      if (nextId === activeInterpreter) return;
      closeActiveSSE();
      setIsStreaming(false);
      prevParamInterpreterRef.current = nextId;
      setActiveInterpreter(nextId);
      if (dreamId) {
        router.setParams({ dreamId, interpreter: nextId });
      }
    },
    [activeInterpreter, closeActiveSSE, dreamId, router]
  );

  const handleVoicePress = useCallback(async () => {
    if (isVoiceRecording) {
      const result = await stopVoiceRecording();
      if (result.success && result.text) {
        setInputText((prev) =>
          (prev ? `${prev}${result.text}` : result.text).slice(0, MAX_CHAT_MESSAGE_LENGTH)
        );
      } else if (result.error) {
        showToast(result.error, 'error');
      }
    } else {
      const result = await startVoiceRecording();
      if (!result.success && result.error) {
        showToast(result.error, 'error');
      }
    }
  }, [isVoiceRecording, startVoiceRecording, stopVoiceRecording, showToast]);

  const handleCopyMessage = useCallback(
    async (text: string) => {
      const res = await copyOrShareText(text, `${config.name}解梦`);
      if (res.ok) {
        showToast(res.method === 'clipboard' ? '已复制解读内容' : '已调起分享', 'success');
      } else {
        showToast('复制失败，请稍后重试', 'error');
      }
    },
    [config.name, showToast]
  );

  const handleWebKeyPress = useCallback(
    (e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      if (Platform.OS !== 'web') return;
      const nativeEvt = e.nativeEvent as TextInputKeyPressEventData & { shiftKey?: boolean };
      if (nativeEvt.key === 'Enter' && !nativeEvt.shiftKey) {
        e.preventDefault();
        sendFollowUp();
      }
    },
    [sendFollowUp]
  );

  const latestInterpretationText = useMemo(() => {
    const assistantMessages = messages.filter((m) => m.role === 'assistant' && m.content.trim());
    if (assistantMessages.length > 0) {
      return assistantMessages[0].content;
    }
    const matched = dream?.interpretations?.find((i) => i.interpreter === activeInterpreter);
    return matched?.interpretation || dream?.interpretation || '';
  }, [messages, dream, activeInterpreter]);

  const headerTopPad = Platform.OS === 'web' ? 14 : Math.max(insets.top + 8, 14);
  const bottomBarPad = Platform.OS === 'web' ? 12 : Math.max(insets.bottom + 6, 12);

  const renderMessage = useCallback(
    ({ item }: { item: ChatMessage }) => {
      const isUser = item.role === 'user';

      if (isUser) {
        return (
          <View style={{ marginBottom: 16, alignItems: 'flex-end', width: '100%' }}>
            <View
              style={{
                backgroundColor: '#7C3AED',
                borderRadius: 20,
                borderTopRightRadius: 6,
                paddingHorizontal: 15,
                paddingVertical: 11,
                maxWidth: '82%',
              }}
            >
              <Text selectable style={{ color: '#FFFFFF', fontSize: 14, lineHeight: 22 }}>
                {item.content}
              </Text>
            </View>
          </View>
        );
      }

      const showThinking = Boolean(item.streaming && !item.content);
      const canCopy = Boolean(!item.streaming && item.content.trim());

      return (
        <View style={{ marginBottom: 18, alignItems: 'flex-start', width: '100%' }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, maxWidth: '92%' }}>
            <Image
              source={getInterpreterAvatar(config.id)}
              style={{
                width: 34,
                height: 34,
                borderRadius: 17,
                flexShrink: 0,
                borderWidth: 1,
                borderColor: `${config.accent_color}55`,
              }}
              contentFit="cover"
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <View
                style={{
                  backgroundColor: '#141935',
                  borderColor: item.error
                    ? 'rgba(248, 113, 113, 0.45)'
                    : `${config.accent_color}38`,
                  borderWidth: 1,
                  borderRadius: 20,
                  borderTopLeftRadius: 6,
                  paddingHorizontal: 16,
                  paddingVertical: 13,
                }}
              >
                {showThinking ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
                    <ThinkingDots color={config.accent_color} />
                    <Text style={{ color: '#9895B8', fontSize: 12.5 }}>
                      {`${config.name}正在凝神解读...`}
                    </Text>
                  </View>
                ) : item.content ? (
                  <MarkdownRenderer
                    content={item.content}
                    accentColor={config.accent_color}
                    textColor="#ECEAF6"
                  />
                ) : null}

                {item.stopped ? (
                  <View
                    style={{
                      marginTop: 10,
                      paddingTop: 8,
                      borderTopWidth: 1,
                      borderTopColor: 'rgba(196, 181, 253, 0.12)',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <Text style={{ color: '#9895B8', fontSize: 11.5 }}>已手动停止生成</Text>
                    {item.retryAction ? (
                      <TouchableOpacity
                        onPress={() => handleRetryMessage(item)}
                        accessibilityRole="button"
                        accessibilityLabel="重新生成回复"
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Text style={{ color: config.accent_color, fontSize: 12, fontWeight: '600' }}>
                          重新生成
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ) : null}

                {item.error ? (
                  <View
                    style={{
                      marginTop: item.content ? 10 : 0,
                      paddingTop: item.content ? 10 : 0,
                      borderTopWidth: item.content ? 1 : 0,
                      borderTopColor: 'rgba(248, 113, 113, 0.2)',
                      gap: 10,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <FontAwesome6 name="circle-exclamation" size={14} color="#FCA5A5" />
                      <Text style={{ color: '#FCA5A5', fontSize: 13, flex: 1, lineHeight: 19 }}>
                        {item.error}
                      </Text>
                    </View>
                    {item.retryAction ? (
                      <TouchableOpacity
                        onPress={() => handleRetryMessage(item)}
                        accessibilityRole="button"
                        accessibilityLabel="重试解梦"
                        style={{
                          alignSelf: 'flex-start',
                          minHeight: 34,
                          paddingHorizontal: 14,
                          borderRadius: 10,
                          backgroundColor: 'rgba(248, 113, 113, 0.16)',
                          borderWidth: 1,
                          borderColor: 'rgba(248, 113, 113, 0.45)',
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <FontAwesome6 name="rotate-right" size={11} color="#FCA5A5" />
                        <Text style={{ color: '#FECACA', fontSize: 12.5, fontWeight: '600' }}>
                          点击重试
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ) : null}
              </View>

              {/* Action row below completed assistant bubble */}
              {canCopy ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 6, paddingLeft: 6 }}>
                  <TouchableOpacity
                    onPress={() => handleCopyMessage(item.content)}
                    accessibilityRole="button"
                    accessibilityLabel="复制这段解读"
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
                  >
                    <FontAwesome6 name="copy" size={11} color="#9895B8" />
                    <Text style={{ color: '#9895B8', fontSize: 11.5 }}>复制解读</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          </View>
        </View>
      );
    },
    [config, handleCopyMessage, handleRetryMessage]
  );

  // 顶部原梦境上下文折叠卡片
  const DreamContextHeader = useMemo(() => {
    if (!dream) return null;
    const moodInfo = dream.mood ? MOOD_MAP[dream.mood] : null;
    return (
      <TouchableOpacity
        onPress={() => setDreamCardExpanded((prev) => !prev)}
        activeOpacity={0.86}
        accessibilityRole="button"
        accessibilityState={{ expanded: dreamCardExpanded }}
        accessibilityLabel="展开或收起原梦境内容"
        style={{
          backgroundColor: '#121734',
          borderRadius: 18,
          borderWidth: 1,
          borderColor: 'rgba(196, 181, 253, 0.18)',
          padding: 14,
          marginBottom: 18,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 8,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <FontAwesome6 name="cloud-moon" size={12} color="#C4B5FD" />
            <Text style={{ color: '#C4B5FD', fontSize: 12, fontWeight: '700' }}>我的原梦境</Text>
            <Text style={{ color: '#9895B8', fontSize: 11.5 }}>{formatDreamDate(dream.created_at)}</Text>
            {moodInfo ? (
              <View
                style={{
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: moodInfo.softBg,
                }}
              >
                <Text style={{ color: moodInfo.color, fontSize: 10.5, fontWeight: '600' }}>
                  {moodInfo.label}
                </Text>
              </View>
            ) : null}
          </View>
          <FontAwesome6
            name={dreamCardExpanded ? 'chevron-up' : 'chevron-down'}
            size={11}
            color="#9895B8"
          />
        </View>
        <Text
          style={{ color: '#E8E6F5', fontSize: 13.5, lineHeight: 21 }}
          numberOfLines={dreamCardExpanded ? undefined : 3}
        >
          {dream.content}
        </Text>
        {dream.tags.length > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
            {dream.tags.map((tag) => (
              <View
                key={tag}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: 'rgba(167, 139, 250, 0.14)',
                }}
              >
                <Text style={{ color: '#C4B5FD', fontSize: 11 }}>{tag}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </TouchableOpacity>
    );
  }, [dream, dreamCardExpanded]);

  if (initialLoading) {
    return (
      <Screen backgroundColor="#0A0D1F">
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 }}>
          <ActivityIndicator size="large" color="#C4B5FD" />
          <Text style={{ color: '#9895B8', fontSize: 14 }}>正在进入梦境对话...</Text>
        </View>
      </Screen>
    );
  }

  return (
    <Screen safeAreaEdges={['left', 'right']} backgroundColor="#0A0D1F">
      {/* Header */}
      <View
        style={{
          backgroundColor: '#0E122B',
          borderBottomWidth: 1,
          borderBottomColor: 'rgba(196, 181, 253, 0.14)',
          paddingTop: headerTopPad,
          paddingBottom: 10,
          paddingHorizontal: 14,
        }}
      >
        <PageContainer maxWidth={720}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <TouchableOpacity
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel="返回上一页"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={{
                width: 42,
                height: 42,
                borderRadius: 13,
                backgroundColor: '#141935',
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.18)',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <FontAwesome6 name="arrow-left" size={16} color="#C4B5FD" />
            </TouchableOpacity>

            <Image
              source={getInterpreterAvatar(config.id)}
              style={{
                width: 38,
                height: 38,
                borderRadius: 19,
                borderWidth: 1.5,
                borderColor: `${config.accent_color}88`,
              }}
              contentFit="cover"
            />

            <View style={{ flex: 1 }}>
              <Text style={{ color: '#F1EFFA', fontSize: 16, fontWeight: '700' }}>{config.name}</Text>
              <Text style={{ color: isStreaming ? config.accent_color : '#9895B8', fontSize: 11.5 }}>
                {isStreaming ? '正在凝神解读...' : config.title}
              </Text>
            </View>

            {/* Share Dream Card Button */}
            {dream ? (
              <TouchableOpacity
                onPress={() => setShareVisible(true)}
                disabled={isStreaming}
                accessibilityRole="button"
                accessibilityLabel="生成梦境解读分享卡"
                style={{
                  minHeight: 38,
                  paddingHorizontal: 12,
                  borderRadius: 12,
                  backgroundColor: '#141935',
                  borderWidth: 1,
                  borderColor: 'rgba(196, 181, 253, 0.22)',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  opacity: isStreaming ? 0.5 : 1,
                }}
              >
                <FontAwesome6 name="share-nodes" size={12} color="#C4B5FD" />
                <Text style={{ color: '#DDD6FE', fontSize: 12, fontWeight: '600' }}>分享卡</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {/* 4-Interpreter Quick Switcher Strip (1 Dream -> Multi-Session) */}
          {dreamId ? (
            <View style={{ marginTop: 10 }}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
              >
                {interpreters.map((interp) => {
                  const isActive = interp.id === activeInterpreter;
                  const hasDone = Boolean(dream?.interpreters.includes(interp.id));
                  return (
                    <TouchableOpacity
                      key={interp.id}
                      onPress={() => handleQuickSwitchInterpreter(interp.id)}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: isActive }}
                      accessibilityLabel={`切换至解梦师 ${interp.name}`}
                      style={{
                        minHeight: 34,
                        paddingLeft: 5,
                        paddingRight: 11,
                        paddingVertical: 4,
                        borderRadius: 999,
                        borderWidth: 1,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        backgroundColor: isActive ? `${interp.accent_color}24` : '#141935',
                        borderColor: isActive
                          ? interp.accent_color
                          : 'rgba(196, 181, 253, 0.14)',
                      }}
                    >
                      <Image
                        source={getInterpreterAvatar(interp.id)}
                        style={{ width: 22, height: 22, borderRadius: 11 }}
                        contentFit="cover"
                      />
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: isActive ? '700' : '500',
                          color: isActive ? '#FFFFFF' : '#B8B5D1',
                        }}
                      >
                        {interp.name}
                      </Text>
                      {hasDone && !isActive ? (
                        <View
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: interp.accent_color,
                          }}
                        />
                      ) : null}
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
        </PageContainer>
      </View>

      {/* Body + Input */}
      <KeyboardAvoidingView
        style={{ flex: 1, overflow: 'hidden' }}
        behavior={Platform.OS === 'ios' ? 'padding' : Platform.OS === 'android' ? 'height' : undefined}
      >
        {loadError && messages.length === 0 ? (
          <PageContainer
            maxWidth={520}
            fill
            style={{ justifyContent: 'center', alignItems: 'center', paddingHorizontal: 28 }}
          >
            <View
              style={{
                width: 72,
                height: 72,
                borderRadius: 36,
                backgroundColor: 'rgba(248, 113, 113, 0.14)',
                borderWidth: 1,
                borderColor: 'rgba(248, 113, 113, 0.35)',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: 16,
              }}
            >
              <FontAwesome6 name="triangle-exclamation" size={28} color="#FCA5A5" />
            </View>
            <Text style={{ color: '#F1EFFA', fontSize: 17, fontWeight: '700', marginBottom: 8 }}>
              暂时无法连接解梦对话
            </Text>
            <Text
              style={{
                color: '#9895B8',
                fontSize: 13.5,
                textAlign: 'center',
                lineHeight: 22,
                marginBottom: 24,
              }}
            >
              {loadError}
            </Text>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <TouchableOpacity
                onPress={() => router.back()}
                accessibilityRole="button"
                accessibilityLabel="返回梦境列表"
                style={{
                  minHeight: 46,
                  paddingHorizontal: 20,
                  borderRadius: 14,
                  backgroundColor: '#1B2145',
                  borderWidth: 1,
                  borderColor: 'rgba(196, 181, 253, 0.2)',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: '#D8D5EB', fontSize: 14, fontWeight: '600' }}>返回</Text>
              </TouchableOpacity>
              {dreamId ? (
                <TouchableOpacity
                  onPress={() => loadSession(dreamId, activeInterpreter, true)}
                  accessibilityRole="button"
                  accessibilityLabel="重新加载对话"
                  style={{
                    minHeight: 46,
                    paddingHorizontal: 22,
                    borderRadius: 14,
                    backgroundColor: '#7C3AED',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    justifyContent: 'center',
                  }}
                >
                  <FontAwesome6 name="rotate-right" size={13} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '600' }}>重试</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </PageContainer>
        ) : (
          <View style={{ flex: 1, position: 'relative' }}>
            <PageContainer maxWidth={720} fill>
              <FlatList
                ref={flatListRef}
                data={messages}
                keyExtractor={(item) => item.id}
                renderItem={renderMessage}
                ListHeaderComponent={DreamContextHeader}
                onScroll={handleListScroll}
                scrollEventThrottle={100}
                contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 18, flexGrow: 1 }}
                style={{ flex: 1, minHeight: 0 }}
                showsVerticalScrollIndicator={false}
                ListEmptyComponent={
                  switchingInterpreter ? (
                    <View style={{ alignItems: 'center', paddingVertical: 32, gap: 10 }}>
                      <ActivityIndicator size="small" color={config.accent_color} />
                      <Text style={{ color: '#9895B8', fontSize: 13 }}>
                        {`正在切换至 ${config.name}...`}
                      </Text>
                    </View>
                  ) : null
                }
              />
            </PageContainer>

            {/* Floating Scroll-to-Bottom Pill when user scrolls up */}
            {showScrollBottom ? (
              <TouchableOpacity
                onPress={() => scrollToBottom(true)}
                accessibilityRole="button"
                accessibilityLabel="回到底部最新消息"
                style={{
                  position: 'absolute',
                  bottom: 14,
                  alignSelf: 'center',
                  backgroundColor: '#1B2145',
                  borderColor: 'rgba(196, 181, 253, 0.45)',
                  borderWidth: 1,
                  borderRadius: 999,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <FontAwesome6 name="arrow-down" size={11} color="#DDD6FE" />
                <Text style={{ color: '#EDE9FE', fontSize: 12, fontWeight: '600' }}>回到底部</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        )}

        {/* Voice Recording Banner */}
        {isVoiceRecording ? (
          <View
            style={{
              backgroundColor: 'rgba(220, 38, 38, 0.14)',
              borderTopWidth: 1,
              borderTopColor: 'rgba(248, 113, 113, 0.35)',
              paddingVertical: 8,
              paddingHorizontal: 16,
            }}
          >
            <PageContainer maxWidth={720}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <VoiceWaveBars color="#FCA5A5" />
                  <Text style={{ color: '#FCA5A5', fontSize: 13, fontWeight: '700' }}>
                    {formatDuration(recordingDuration)}
                  </Text>
                  <Text style={{ color: '#E8E6F5', fontSize: 12.5 }}>录音中，点击停止转为文字</Text>
                </View>
                <TouchableOpacity
                  onPress={cancelVoiceRecording}
                  accessibilityRole="button"
                  accessibilityLabel="取消录音"
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={{ color: '#FCA5A5', fontSize: 12.5, fontWeight: '600' }}>取消</Text>
                </TouchableOpacity>
              </View>
            </PageContainer>
          </View>
        ) : null}

        {isVoiceProcessing ? (
          <View
            style={{
              backgroundColor: '#141935',
              borderTopWidth: 1,
              borderTopColor: 'rgba(196, 181, 253, 0.14)',
              paddingVertical: 8,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
            }}
          >
            <ActivityIndicator size="small" color="#C4B5FD" />
            <Text style={{ color: '#C4B5FD', fontSize: 12.5 }}>正在转写语音提问...</Text>
          </View>
        ) : null}

        {/* Suggested Follow-up Chips + Mode Toggle + Input Bar */}
        {!loadError ? (
          <View
            style={{
              backgroundColor: '#0E122B',
              borderTopColor: 'rgba(196, 181, 253, 0.16)',
              borderTopWidth: 1,
              paddingTop: 8,
              paddingBottom: bottomBarPad,
              paddingHorizontal: 14,
            }}
          >
            <PageContainer maxWidth={720}>
              {/* AI Suggested Questions Chips */}
              {!isStreaming && suggestedQuestions.length > 0 && messages.length > 0 ? (
                <View style={{ marginBottom: 8 }}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
                  >
                    {suggestedQuestions.slice(0, 3).map((q) => (
                      <TouchableOpacity
                        key={q}
                        onPress={() => sendFollowUp(q)}
                        accessibilityRole="button"
                        accessibilityLabel={`快捷追问：${q}`}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderRadius: 999,
                          backgroundColor: '#141935',
                          borderWidth: 1,
                          borderColor: `${config.accent_color}45`,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <FontAwesome6 name="comment-dots" size={11} color={config.accent_color} />
                        <Text style={{ color: '#E2DFF2', fontSize: 12 }} numberOfLines={1}>
                          {q}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              ) : null}

              {/* Mode toggle + character count */}
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <TouchableOpacity
                    onPress={() => setMode('detailed')}
                    disabled={isStreaming}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: mode === 'detailed' }}
                    style={{
                      minHeight: 32,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      paddingHorizontal: 12,
                      borderRadius: 999,
                      borderWidth: 1,
                      backgroundColor:
                        mode === 'detailed' ? 'rgba(167, 139, 250, 0.2)' : 'transparent',
                      borderColor:
                        mode === 'detailed'
                          ? 'rgba(196, 181, 253, 0.55)'
                          : 'rgba(196, 181, 253, 0.16)',
                    }}
                  >
                    <FontAwesome6
                      name="align-left"
                      size={10}
                      color={mode === 'detailed' ? '#DDD6FE' : '#9895B8'}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: '600',
                        color: mode === 'detailed' ? '#EDE9FE' : '#9895B8',
                      }}
                    >
                      详细解读
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => setMode('concise')}
                    disabled={isStreaming}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: mode === 'concise' }}
                    style={{
                      minHeight: 32,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      paddingHorizontal: 12,
                      borderRadius: 999,
                      borderWidth: 1,
                      backgroundColor:
                        mode === 'concise' ? 'rgba(56, 189, 248, 0.18)' : 'transparent',
                      borderColor:
                        mode === 'concise'
                          ? 'rgba(56, 189, 248, 0.55)'
                          : 'rgba(196, 181, 253, 0.16)',
                    }}
                  >
                    <FontAwesome6
                      name="compress"
                      size={10}
                      color={mode === 'concise' ? '#7DD3FC' : '#9895B8'}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: '600',
                        color: mode === 'concise' ? '#BAE6FD' : '#9895B8',
                      }}
                    >
                      精简要点
                    </Text>
                  </TouchableOpacity>
                </View>

                {inputText.length > 0 ? (
                  <Text style={{ color: '#9895B8', fontSize: 11.5 }}>
                    {`${inputText.length}/${MAX_CHAT_MESSAGE_LENGTH}`}
                  </Text>
                ) : Platform.OS === 'web' ? (
                  <Text style={{ color: '#9895B8', fontSize: 11 }}>Enter 发送 · Shift+Enter 换行</Text>
                ) : null}
              </View>

              {/* Input Row */}
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
                <TouchableOpacity
                  onPress={handleVoicePress}
                  disabled={isStreaming || isVoiceProcessing}
                  accessibilityRole="button"
                  accessibilityLabel={isVoiceRecording ? '停止录音' : '语音提问'}
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 22,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: isVoiceRecording
                      ? '#DC2626'
                      : isVoiceProcessing
                        ? 'rgba(124, 58, 237, 0.3)'
                        : '#1B2145',
                    borderWidth: 1,
                    borderColor: isVoiceRecording
                      ? '#FCA5A5'
                      : 'rgba(196, 181, 253, 0.22)',
                  }}
                >
                  {isVoiceProcessing ? (
                    <ActivityIndicator size="small" color="#C4B5FD" />
                  ) : (
                    <FontAwesome6
                      name={isVoiceRecording ? 'stop' : 'microphone'}
                      size={15}
                      color={isVoiceRecording ? '#FFFFFF' : '#C4B5FD'}
                    />
                  )}
                </TouchableOpacity>

                <View
                  style={{
                    flex: 1,
                    backgroundColor: '#141935',
                    borderRadius: 18,
                    borderWidth: 1,
                    borderColor: 'rgba(196, 181, 253, 0.22)',
                    paddingHorizontal: 14,
                    paddingVertical: Platform.OS === 'ios' ? 10 : 6,
                    minHeight: 44,
                    justifyContent: 'center',
                  }}
                >
                  <TextInput
                    placeholder={`继续向${config.name}追问梦境细节...`}
                    placeholderTextColor="#9895B8"
                    value={inputText}
                    onChangeText={setInputText}
                    onKeyPress={handleWebKeyPress}
                    multiline
                    maxLength={MAX_CHAT_MESSAGE_LENGTH}
                    editable={!isStreaming}
                    accessibilityLabel="追问输入框"
                    style={{
                      color: '#F1EFFA',
                      fontSize: 14,
                      lineHeight: 20,
                      maxHeight: 96,
                    }}
                  />
                </View>

                {/* Send or Stop Generation Button */}
                {isStreaming ? (
                  <TouchableOpacity
                    onPress={handleStopGeneration}
                    accessibilityRole="button"
                    accessibilityLabel="停止生成"
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: '#DC2626',
                    }}
                  >
                    <FontAwesome6 name="stop" size={14} color="#FFFFFF" />
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    onPress={() => sendFollowUp()}
                    disabled={!inputText.trim()}
                    accessibilityRole="button"
                    accessibilityLabel="发送消息"
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: inputText.trim() ? '#7C3AED' : 'rgba(124, 58, 237, 0.34)',
                    }}
                  >
                    <FontAwesome6 name="paper-plane" size={14} color="#FFFFFF" />
                  </TouchableOpacity>
                )}
              </View>
            </PageContainer>
          </View>
        ) : null}
      </KeyboardAvoidingView>

      {/* Dream Share Card Modal */}
      <DreamShareModal
        visible={shareVisible}
        dream={dream}
        interpreter={config}
        interpretationText={latestInterpretationText}
        onClose={() => setShareVisible(false)}
      />
    </Screen>
  );
}
