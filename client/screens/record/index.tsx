import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Screen } from '@/components/Screen';
import { PageContainer } from '@/components/PageContainer';
import { ConfirmModal } from '@/components/ConfirmModal';
import { VoiceWaveBars } from '@/components/MotionEffects';
import { useToast } from '@/components/Toast';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useVoiceInput } from '@/hooks/useVoiceInput';
import { createDream } from '@/utils/api';
import {
  MAX_DREAM_CONTENT_LENGTH,
  MAX_TAGS,
  MAX_TAG_LENGTH,
  MOOD_OPTIONS,
  PRESET_TAGS,
  createElevationShadow,
  formatDuration,
  sanitizeErrorMessage,
  type DreamMood,
} from '@/constants/dream';

const DRAFT_STORAGE_KEY = '@dreamdiscover:record_draft_v2';

interface RecordDraft {
  content: string;
  mood: DreamMood | '';
  tags: string[];
}

export default function RecordScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();

  const [content, setContent] = useState('');
  const [mood, setMood] = useState<DreamMood | ''>('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [customTagInput, setCustomTagInput] = useState('');
  const [savingMode, setSavingMode] = useState<'none' | 'interpret' | 'only'>('none');
  const [draftRestored, setDraftRestored] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  const hydratedRef = useRef(false);

  const {
    isRecording,
    isProcessing,
    recordingDuration,
    startRecording,
    stopRecording,
    cancelRecording,
  } = useVoiceInput();

  // 启动时恢复草稿，避免醒来长文记录丢失
  useEffect(() => {
    let active = true;
    const restoreDraft = async () => {
      try {
        const raw = await AsyncStorage.getItem(DRAFT_STORAGE_KEY);
        if (raw && active) {
          const parsed = JSON.parse(raw) as Partial<RecordDraft>;
          if (typeof parsed.content === 'string' && parsed.content.trim()) {
            setContent(parsed.content);
            setDraftRestored(true);
          }
          if (parsed.mood === 'good' || parsed.mood === 'nightmare' || parsed.mood === 'neutral') {
            setMood(parsed.mood);
          }
          if (Array.isArray(parsed.tags)) {
            setSelectedTags(parsed.tags.slice(0, MAX_TAGS));
          }
        }
      } catch {
        // ignore corrupt draft
      } finally {
        hydratedRef.current = true;
      }
    };
    restoreDraft();
    return () => {
      active = false;
    };
  }, []);

  // 防抖自动暂存草稿（400ms）
  useEffect(() => {
    if (!hydratedRef.current) return;
    const timer = setTimeout(() => {
      if (!content.trim() && !mood && selectedTags.length === 0) {
        AsyncStorage.removeItem(DRAFT_STORAGE_KEY).catch(() => undefined);
      } else {
        const draft: RecordDraft = { content, mood, tags: selectedTags };
        AsyncStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft)).catch(() => undefined);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [content, mood, selectedTags]);

  const resetFormAndDraft = useCallback(async () => {
    setContent('');
    setMood('');
    setSelectedTags([]);
    setCustomTagInput('');
    setDraftRestored(false);
    await AsyncStorage.removeItem(DRAFT_STORAGE_KEY).catch(() => undefined);
  }, []);

  const toggleTag = useCallback(
    (tag: string) => {
      setSelectedTags((prev) => {
        if (prev.includes(tag)) {
          return prev.filter((t) => t !== tag);
        }
        if (prev.length >= MAX_TAGS) {
          showToast(`最多添加 ${MAX_TAGS} 个标签`, 'info');
          return prev;
        }
        return [...prev, tag];
      });
    },
    [showToast]
  );

  const addCustomTag = useCallback(() => {
    const tag = customTagInput.trim();
    if (!tag) return;
    if (selectedTags.includes(tag)) {
      showToast('该标签已存在', 'info');
      return;
    }
    if (selectedTags.length >= MAX_TAGS) {
      showToast(`最多添加 ${MAX_TAGS} 个标签`, 'info');
      return;
    }
    setSelectedTags((prev) => [...prev, tag]);
    setCustomTagInput('');
  }, [customTagInput, selectedTags, showToast]);

  const handleVoiceToggle = useCallback(async () => {
    if (isRecording) {
      const result = await stopRecording();
      if (result.success && result.text) {
        setContent((prev) => {
          const next = prev ? `${prev}\n${result.text}` : result.text;
          return next.slice(0, MAX_DREAM_CONTENT_LENGTH);
        });
        showToast('语音已转写并填入梦境内容', 'success');
      } else if (result.error) {
        showToast(result.error, 'error');
      }
    } else {
      const result = await startRecording();
      if (!result.success && result.error) {
        showToast(result.error, 'error');
      }
    }
  }, [isRecording, startRecording, stopRecording, showToast]);

  const handleCancelVoice = useCallback(async () => {
    await cancelRecording();
    showToast('已取消本次录音', 'info');
  }, [cancelRecording, showToast]);

  const handleSubmit = useCallback(
    async (goToInterpret: boolean) => {
      const trimmed = content.trim();
      if (!trimmed) {
        showToast('请先输入或语音录制梦境内容', 'error');
        return;
      }
      if (isRecording) {
        showToast('请先停止当前录音后再保存', 'info');
        return;
      }

      setSavingMode(goToInterpret ? 'interpret' : 'only');
      try {
        const dream = await createDream({
          content: trimmed,
          mood: mood || undefined,
          tags: selectedTags.length > 0 ? selectedTags : undefined,
        });
        await resetFormAndDraft();

        if (goToInterpret) {
          router.push('/interpreter-select', { dreamId: dream.id });
        } else {
          showToast('梦境已保存，可随时在首页选择解梦师解读', 'success');
          router.navigate('/');
        }
      } catch (err) {
        showToast(sanitizeErrorMessage(err, '保存梦境失败，请重试'), 'error');
      } finally {
        setSavingMode('none');
      }
    },
    [content, mood, selectedTags, isRecording, resetFormAndDraft, router, showToast]
  );

  const isDirty = Boolean(content.trim() || mood || selectedTags.length > 0 || isRecording);
  const isBusy = savingMode !== 'none' || isProcessing;

  const handleConfirmClear = useCallback(async () => {
    if (isRecording) {
      await cancelRecording();
    }
    await resetFormAndDraft();
    setShowClearConfirm(false);
    showToast('已清空，开始新记录', 'success');
  }, [isRecording, cancelRecording, resetFormAndDraft, showToast]);

  const headerTopPad = Platform.OS === 'web' ? 18 : Math.max(insets.top + 10, 18);

  return (
    <Screen safeAreaEdges={['left', 'right']} backgroundColor="#0A0D1F">
      {/* Compact Nocturnal Header */}
      <LinearGradient
        colors={['#151B3E', '#0E122C', '#0A0D1F']}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.4, y: 1 }}
        style={{ paddingTop: headerTopPad, paddingBottom: 12, paddingHorizontal: 18 }}
      >
        <PageContainer maxWidth={720}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <View>
              <Text style={{ color: '#F1EFFA', fontSize: 22, fontWeight: '800' }}>录梦</Text>
              <Text style={{ color: '#9895B8', fontSize: 12.5, marginTop: 2 }}>
                {draftRestored ? '已自动恢复未保存的梦境草稿' : '醒来第一件事，趁记忆温热记录下来'}
              </Text>
            </View>

            <TouchableOpacity
              onPress={() => {
                if (isDirty) setShowClearConfirm(true);
              }}
              disabled={!isDirty || isBusy}
              accessibilityRole="button"
              accessibilityLabel="清空当前内容开始新记录"
              accessibilityState={{ disabled: !isDirty || isBusy }}
              style={{
                minHeight: 38,
                paddingHorizontal: 13,
                borderRadius: 12,
                borderWidth: 1,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                backgroundColor: isDirty ? '#1B2145' : '#11152D',
                borderColor: isDirty ? 'rgba(196, 181, 253, 0.3)' : 'rgba(196, 181, 253, 0.1)',
                opacity: isDirty ? 1 : 0.45,
              }}
            >
              <FontAwesome6 name="rotate" size={11} color={isDirty ? '#C4B5FD' : '#9895B8'} />
              <Text style={{ color: isDirty ? '#C4B5FD' : '#9895B8', fontSize: 12.5, fontWeight: '600' }}>
                新记录
              </Text>
            </TouchableOpacity>
          </View>
        </PageContainer>
      </LinearGradient>

      {/* Main Scroll Form (compact spacing so mobile 390x844 sees core controls cleanly) */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 6, paddingBottom: 32 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <PageContainer maxWidth={720}>
          {/* Dream Content Input */}
          <View style={{ marginBottom: 14 }}>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
              }}
            >
              <Text style={{ color: '#F1EFFA', fontSize: 14.5, fontWeight: '700' }}>梦境内容</Text>
              <Text
                style={{
                  color: content.length > MAX_DREAM_CONTENT_LENGTH * 0.9 ? '#F59E0B' : '#9895B8',
                  fontSize: 12,
                }}
              >
                {`${content.length} / ${MAX_DREAM_CONTENT_LENGTH}`}
              </Text>
            </View>
            <View
              style={[
                {
                  backgroundColor: '#141935',
                  borderRadius: 20,
                  borderWidth: 1,
                  borderColor: content.trim()
                    ? 'rgba(167, 139, 250, 0.35)'
                    : 'rgba(196, 181, 253, 0.16)',
                  padding: 14,
                  minHeight: 132,
                },
                createElevationShadow('rgba(10, 13, 31, 0.35)', 4, 14, 3),
              ]}
            >
              <TextInput
                placeholder="描述你梦到的场景、人物与感受，细节越丰富，解读越深刻..."
                placeholderTextColor="#9895B8"
                value={content}
                onChangeText={setContent}
                multiline
                maxLength={MAX_DREAM_CONTENT_LENGTH}
                accessibilityLabel="梦境内容输入框"
                style={{
                  color: '#F1EFFA',
                  fontSize: 14.5,
                  lineHeight: 24,
                  minHeight: 104,
                  textAlignVertical: 'top',
                }}
              />
            </View>
          </View>

          {/* Compact Voice Input Capsule */}
          <View
            style={{
              backgroundColor: isRecording ? 'rgba(220, 38, 38, 0.12)' : '#141935',
              borderRadius: 18,
              borderWidth: 1,
              borderColor: isRecording
                ? 'rgba(248, 113, 113, 0.45)'
                : 'rgba(196, 181, 253, 0.16)',
              paddingHorizontal: 14,
              paddingVertical: 11,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              marginBottom: 16,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
              <TouchableOpacity
                onPress={handleVoiceToggle}
                disabled={isProcessing || savingMode !== 'none'}
                accessibilityRole="button"
                accessibilityLabel={isRecording ? '停止录音并转文字' : '开始语音录梦'}
                style={[
                  {
                    width: 48,
                    height: 48,
                    borderRadius: 24,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: isRecording ? '#DC2626' : '#7C3AED',
                    opacity: isProcessing ? 0.6 : 1,
                  },
                  createElevationShadow(
                    isRecording ? 'rgba(220, 38, 38, 0.45)' : 'rgba(124, 58, 237, 0.45)',
                    4,
                    12,
                    5
                  ),
                ]}
              >
                {isProcessing ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <FontAwesome6
                    name={isRecording ? 'stop' : 'microphone'}
                    size={18}
                    color="#FFFFFF"
                  />
                )}
              </TouchableOpacity>

              <View style={{ flex: 1 }}>
                {isRecording ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <VoiceWaveBars color="#FCA5A5" />
                    <Text style={{ color: '#FCA5A5', fontSize: 14, fontWeight: '700' }}>
                      {formatDuration(recordingDuration)}
                    </Text>
                    <Text style={{ color: '#E2DFF2', fontSize: 12.5 }}>录音中，点击停止</Text>
                  </View>
                ) : isProcessing ? (
                  <Text style={{ color: '#C4B5FD', fontSize: 13.5, fontWeight: '600' }}>
                    正在智能转写语音...
                  </Text>
                ) : (
                  <View>
                    <Text style={{ color: '#F1EFFA', fontSize: 13.5, fontWeight: '600' }}>
                      语音速记梦境
                    </Text>
                    <Text style={{ color: '#9895B8', fontSize: 12, marginTop: 1 }}>
                      点击左侧麦克风开口讲述，自动转成文字
                    </Text>
                  </View>
                )}
              </View>
            </View>

            {isRecording ? (
              <TouchableOpacity
                onPress={handleCancelVoice}
                accessibilityRole="button"
                accessibilityLabel="取消本次录音"
                style={{
                  minHeight: 36,
                  paddingHorizontal: 12,
                  borderRadius: 10,
                  backgroundColor: '#1B2145',
                  borderWidth: 1,
                  borderColor: 'rgba(248, 113, 113, 0.35)',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: '#FCA5A5', fontSize: 12.5, fontWeight: '600' }}>取消</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {/* Mood Selection */}
          <View style={{ marginBottom: 16 }}>
            <Text style={{ color: '#F1EFFA', fontSize: 14.5, fontWeight: '700', marginBottom: 8 }}>
              梦境感受
            </Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {MOOD_OPTIONS.map((opt) => {
                const active = mood === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.value}
                    onPress={() => setMood(active ? '' : opt.value)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`感受：${opt.label}`}
                    style={{
                      flex: 1,
                      minHeight: 48,
                      borderRadius: 16,
                      borderWidth: 1,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                      backgroundColor: active ? opt.softBg : '#141935',
                      borderColor: active ? opt.borderColor : 'rgba(196, 181, 253, 0.14)',
                    }}
                  >
                    <FontAwesome6
                      name={opt.icon}
                      size={15}
                      color={active ? opt.color : '#9895B8'}
                    />
                    <Text
                      style={{
                        fontSize: 13.5,
                        fontWeight: '600',
                        color: active ? opt.color : '#B8B5D1',
                      }}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Tags */}
          <View style={{ marginBottom: 20 }}>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
              }}
            >
              <Text style={{ color: '#F1EFFA', fontSize: 14.5, fontWeight: '700' }}>意象标签</Text>
              <Text style={{ color: '#9895B8', fontSize: 12 }}>
                {`${selectedTags.length} / ${MAX_TAGS}`}
              </Text>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              {PRESET_TAGS.map((tag) => {
                const isSelected = selectedTags.includes(tag);
                return (
                  <TouchableOpacity
                    key={tag}
                    onPress={() => toggleTag(tag)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                    style={{
                      minHeight: 36,
                      paddingHorizontal: 13,
                      paddingVertical: 7,
                      borderRadius: 999,
                      borderWidth: 1,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      backgroundColor: isSelected ? 'rgba(167, 139, 250, 0.22)' : '#141935',
                      borderColor: isSelected
                        ? 'rgba(196, 181, 253, 0.55)'
                        : 'rgba(196, 181, 253, 0.16)',
                    }}
                  >
                    {isSelected ? <FontAwesome6 name="check" size={10} color="#DDD6FE" /> : null}
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: '600',
                        color: isSelected ? '#EDE9FE' : '#B8B5D1',
                      }}
                    >
                      {tag}
                    </Text>
                  </TouchableOpacity>
                );
              })}

              {selectedTags
                .filter((t) => !PRESET_TAGS.includes(t))
                .map((tag) => (
                  <View
                    key={tag}
                    style={{
                      minHeight: 36,
                      paddingLeft: 13,
                      paddingRight: 6,
                      paddingVertical: 5,
                      borderRadius: 999,
                      borderWidth: 1,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      backgroundColor: 'rgba(56, 189, 248, 0.16)',
                      borderColor: 'rgba(56, 189, 248, 0.45)',
                    }}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: '#7DD3FC' }}>{tag}</Text>
                    <TouchableOpacity
                      onPress={() => toggleTag(tag)}
                      accessibilityRole="button"
                      accessibilityLabel={`移除标签 ${tag}`}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 12,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <FontAwesome6 name="xmark" size={11} color="#7DD3FC" />
                    </TouchableOpacity>
                  </View>
                ))}
            </View>

            {selectedTags.length < MAX_TAGS ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View
                  style={{
                    flex: 1,
                    backgroundColor: '#141935',
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: 'rgba(196, 181, 253, 0.16)',
                    paddingHorizontal: 13,
                    minHeight: 42,
                    justifyContent: 'center',
                  }}
                >
                  <TextInput
                    placeholder="添加自定义意象标签（如：飞翔、大海、旧友）..."
                    placeholderTextColor="#9895B8"
                    value={customTagInput}
                    onChangeText={setCustomTagInput}
                    onSubmitEditing={addCustomTag}
                    maxLength={MAX_TAG_LENGTH}
                    returnKeyType="done"
                    accessibilityLabel="自定义标签输入"
                    style={{ color: '#F1EFFA', fontSize: 13 }}
                  />
                </View>
                <TouchableOpacity
                  onPress={addCustomTag}
                  disabled={!customTagInput.trim()}
                  accessibilityRole="button"
                  accessibilityLabel="添加自定义标签"
                  style={{
                    minWidth: 44,
                    minHeight: 42,
                    borderRadius: 14,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: customTagInput.trim()
                      ? '#7C3AED'
                      : 'rgba(124, 58, 237, 0.32)',
                  }}
                >
                  <FontAwesome6 name="plus" size={13} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
            ) : null}
          </View>

          {/* Primary & Secondary Action CTAs */}
          <View style={{ gap: 10 }}>
            <TouchableOpacity
              onPress={() => handleSubmit(true)}
              disabled={!content.trim() || isBusy || isRecording}
              accessibilityRole="button"
              accessibilityLabel="保存并选择解梦师"
              style={[
                {
                  minHeight: 52,
                  borderRadius: 16,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  backgroundColor:
                    content.trim() && !isBusy && !isRecording
                      ? '#7C3AED'
                      : 'rgba(124, 58, 237, 0.34)',
                },
                content.trim() && !isBusy && !isRecording
                  ? createElevationShadow('rgba(124, 58, 237, 0.45)', 6, 18, 6)
                  : undefined,
              ]}
            >
              {savingMode === 'interpret' ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <FontAwesome6 name="wand-magic-sparkles" size={15} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontSize: 15.5, fontWeight: '700' }}>
                    保存并选择解梦师
                  </Text>
                </>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => handleSubmit(false)}
              disabled={!content.trim() || isBusy || isRecording}
              accessibilityRole="button"
              accessibilityLabel="先仅保存梦境"
              style={{
                minHeight: 46,
                borderRadius: 14,
                borderWidth: 1,
                borderColor:
                  content.trim() && !isBusy && !isRecording
                    ? 'rgba(196, 181, 253, 0.32)'
                    : 'rgba(196, 181, 253, 0.12)',
                backgroundColor: '#141935',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: content.trim() && !isBusy && !isRecording ? 1 : 0.5,
              }}
            >
              {savingMode === 'only' ? (
                <ActivityIndicator size="small" color="#C4B5FD" />
              ) : (
                <Text style={{ color: '#D8D5EB', fontSize: 14, fontWeight: '600' }}>
                  先仅保存，稍后解读
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </PageContainer>
      </ScrollView>

      <ConfirmModal
        visible={showClearConfirm}
        title="开始新记录"
        message="将清空当前梦境正文、感受与标签（含未保存草稿），确定清空吗？"
        confirmLabel="清空重来"
        cancelLabel="保留内容"
        destructive
        onConfirm={handleConfirmClear}
        onCancel={() => setShowClearConfirm(false)}
      />
    </Screen>
  );
}
