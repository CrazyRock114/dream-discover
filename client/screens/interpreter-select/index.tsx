import React, { useState, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { Screen } from '@/components/Screen';
import { PageContainer } from '@/components/PageContainer';
import { useToast } from '@/components/Toast';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import {
  fetchDream,
  fetchInterpreters,
  getCachedInterpreters,
  type Dream,
} from '@/utils/api';
import {
  createElevationShadow,
  getContrastTextOnAccent,
  getInterpreterAvatar,
  sanitizeErrorMessage,
  type InterpreterId,
  type InterpreterMeta,
} from '@/constants/dream';

export default function InterpreterSelectScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const params = useSafeSearchParams<{ dreamId?: number; current?: string }>();
  const dreamId = typeof params.dreamId === 'number' && params.dreamId > 0 ? params.dreamId : null;

  const [interpreters, setInterpreters] = useState<InterpreterMeta[]>(getCachedInterpreters);
  const [dream, setDream] = useState<Dream | null>(null);
  const [loadedDreamId, setLoadedDreamId] = useState<number | null>(null);
  const [dreamExpanded, setDreamExpanded] = useState(false);
  const [selected, setSelected] = useState<InterpreterId | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const loadingDream = Boolean(dreamId && loadedDreamId !== dreamId);

  useEffect(() => {
    let active = true;
    fetchInterpreters()
      .then((list) => {
        if (active) setInterpreters(list);
      })
      .catch(() => undefined);

    if (!dreamId) {
      return () => {
        active = false;
      };
    }

    fetchDream(dreamId)
      .then((d) => {
        if (active) setDream(d);
      })
      .catch((err) => {
        if (active) {
          showToast(sanitizeErrorMessage(err, '加载梦境摘录失败'), 'error');
        }
      })
      .finally(() => {
        if (active) setLoadedDreamId(dreamId);
      });

    return () => {
      active = false;
    };
  }, [dreamId, showToast]);

  const handleConfirm = useCallback(() => {
    if (!selected || !dreamId || submitting) return;
    setSubmitting(true);
    // 始终基于同一 dreamId 使用 replace 进入对话，避免复制梦境记录与导航栈无限堆积
    router.replace('/chat', {
      dreamId,
      interpreter: selected,
    });
  }, [selected, dreamId, submitting, router]);

  const headerTopPad = Platform.OS === 'web' ? 18 : Math.max(insets.top + 10, 18);
  const bottomBarPad = Platform.OS === 'web' ? 16 : Math.max(insets.bottom + 12, 16);

  if (!dreamId) {
    return (
      <Screen backgroundColor="#0A0D1F">
        <PageContainer
          maxWidth={520}
          fill
          style={{ justifyContent: 'center', alignItems: 'center', paddingHorizontal: 28 }}
        >
          <View
            style={{
              width: 76,
              height: 76,
              borderRadius: 38,
              backgroundColor: 'rgba(124, 58, 237, 0.16)',
              borderWidth: 1,
              borderColor: 'rgba(196, 181, 253, 0.25)',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 18,
            }}
          >
            <FontAwesome6 name="cloud-moon" size={30} color="#C4B5FD" />
          </View>
          <Text style={{ color: '#F1EFFA', fontSize: 18, fontWeight: '700', marginBottom: 8 }}>
            请先选择或记录一条梦境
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
            未检测到待解读的梦境编号，你可以先记录一个新梦境，或返回首页挑选历史记录。
          </Text>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <TouchableOpacity
              onPress={() => router.replace('/')}
              accessibilityRole="button"
              accessibilityLabel="返回首页"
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
              <Text style={{ color: '#D8D5EB', fontSize: 14, fontWeight: '600' }}>返回首页</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.replace('/record')}
              accessibilityRole="button"
              accessibilityLabel="去录梦"
              style={{
                minHeight: 46,
                paddingHorizontal: 22,
                borderRadius: 14,
                backgroundColor: '#7C3AED',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '600' }}>去录梦</Text>
            </TouchableOpacity>
          </View>
        </PageContainer>
      </Screen>
    );
  }

  const selectedMeta = selected ? interpreters.find((item) => item.id === selected) : null;

  return (
    <Screen safeAreaEdges={['left', 'right']} backgroundColor="#0A0D1F">
      {/* Nocturnal Header */}
      <LinearGradient
        colors={['#151B3E', '#0E122C', '#0A0D1F']}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.4, y: 1 }}
        style={{ paddingTop: headerTopPad, paddingBottom: 14, paddingHorizontal: 18 }}
      >
        <PageContainer maxWidth={720}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <TouchableOpacity
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel="返回上一页"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={{
                width: 44,
                height: 44,
                borderRadius: 14,
                backgroundColor: '#141935',
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.2)',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <FontAwesome6 name="arrow-left" size={16} color="#C4B5FD" />
            </TouchableOpacity>

            <View style={{ flex: 1 }}>
              <Text style={{ color: '#F1EFFA', fontSize: 21, fontWeight: '800' }}>选择解梦师</Text>
              <Text style={{ color: '#9895B8', fontSize: 12.5, marginTop: 2 }}>
                同一条梦境可邀请多位解梦师分别解读对比
              </Text>
            </View>
          </View>
        </PageContainer>
      </LinearGradient>

      {/* Scrollable Interpreters List */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 6, paddingBottom: 24 }}
        showsVerticalScrollIndicator={false}
      >
        <PageContainer maxWidth={720}>
          {/* Collapsible Dream Preview Card */}
          {loadingDream ? (
            <View
              style={{
                backgroundColor: '#141935',
                borderRadius: 18,
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.14)',
                padding: 14,
                marginBottom: 16,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <ActivityIndicator size="small" color="#C4B5FD" />
              <Text style={{ color: '#9895B8', fontSize: 13 }}>正在载入梦境摘录...</Text>
            </View>
          ) : dream ? (
            <TouchableOpacity
              onPress={() => setDreamExpanded((prev) => !prev)}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityState={{ expanded: dreamExpanded }}
              accessibilityLabel="展开或收起当前梦境摘录"
              style={{
                backgroundColor: '#141935',
                borderRadius: 18,
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.18)',
                padding: 14,
                marginBottom: 16,
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 6,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                  <FontAwesome6 name="cloud-moon" size={12} color="#C4B5FD" />
                  <Text style={{ color: '#C4B5FD', fontSize: 12, fontWeight: '700' }}>
                    当前待解读的梦境
                  </Text>
                </View>
                <FontAwesome6
                  name={dreamExpanded ? 'chevron-up' : 'chevron-down'}
                  size={11}
                  color="#9895B8"
                />
              </View>
              <Text
                style={{ color: '#E8E6F5', fontSize: 13.5, lineHeight: 21 }}
                numberOfLines={dreamExpanded ? undefined : 2}
              >
                {dream.content}
              </Text>
            </TouchableOpacity>
          ) : null}

          {/* 4 Interpreters Cards */}
          {interpreters.map((interp) => {
            const isSelected = selected === interp.id;
            const hasInterpreted = Boolean(dream?.interpreters.includes(interp.id));
            const onAccentColor = getContrastTextOnAccent();

            return (
              <TouchableOpacity
                key={interp.id}
                onPress={() => setSelected(interp.id)}
                activeOpacity={0.88}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`选择解梦师 ${interp.name}，${interp.title}`}
                style={[
                  {
                    marginBottom: 14,
                    borderRadius: 22,
                    borderWidth: 1.5,
                    padding: 18,
                    backgroundColor: isSelected ? '#1A2044' : '#141935',
                    borderColor: isSelected
                      ? interp.accent_color
                      : 'rgba(196, 181, 253, 0.14)',
                  },
                  isSelected
                    ? createElevationShadow(`${interp.accent_color}40`, 6, 20, 6)
                    : createElevationShadow('rgba(10, 13, 31, 0.35)', 4, 14, 3),
                ]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
                  {/* Portrait with high-contrast selection check */}
                  <View style={{ position: 'relative' }}>
                    <Image
                      source={getInterpreterAvatar(interp.id)}
                      style={{
                        width: 62,
                        height: 62,
                        borderRadius: 31,
                        borderWidth: 2,
                        borderColor: isSelected ? interp.accent_color : 'rgba(196, 181, 253, 0.22)',
                      }}
                      contentFit="cover"
                    />
                    {isSelected ? (
                      <View
                        style={{
                          position: 'absolute',
                          bottom: -2,
                          right: -2,
                          width: 24,
                          height: 24,
                          borderRadius: 12,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: interp.accent_color,
                          borderWidth: 2,
                          borderColor: '#1A2044',
                        }}
                      >
                        <FontAwesome6 name="check" size={11} color={onAccentColor} />
                      </View>
                    ) : null}
                  </View>

                  {/* Persona Info */}
                  <View style={{ flex: 1 }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 6,
                        marginBottom: 3,
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 7 }}>
                        <Text style={{ color: '#FFFFFF', fontSize: 17, fontWeight: '800' }}>
                          {interp.name}
                        </Text>
                        <Text style={{ color: '#9895B8', fontSize: 11.5 }}>
                          {interp.english_name}
                        </Text>
                      </View>
                      {hasInterpreted ? (
                        <View
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 2,
                            borderRadius: 999,
                            backgroundColor: `${interp.accent_color}22`,
                            borderWidth: 1,
                            borderColor: `${interp.accent_color}55`,
                          }}
                        >
                          <Text style={{ color: interp.accent_color, fontSize: 10.5, fontWeight: '600' }}>
                            已解读
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <Text
                      style={{
                        color: interp.accent_color,
                        fontSize: 12.5,
                        fontWeight: '600',
                        marginBottom: 6,
                      }}
                    >
                      {interp.title}
                    </Text>

                    {/* Style Tags */}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                      {interp.style_tags.map((tag) => (
                        <View
                          key={tag}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 3,
                            borderRadius: 999,
                            backgroundColor: 'rgba(255, 255, 255, 0.05)',
                            borderWidth: 1,
                            borderColor: 'rgba(196, 181, 253, 0.14)',
                          }}
                        >
                          <Text style={{ color: '#D2CFE6', fontSize: 11, fontWeight: '500' }}>
                            {tag}
                          </Text>
                        </View>
                      ))}
                    </View>

                    <Text style={{ color: '#B4B0CF', fontSize: 12.5, lineHeight: 19, marginBottom: 10 }}>
                      {interp.description}
                    </Text>

                    {/* Sample Interpretation Preview */}
                    <View
                      style={{
                        backgroundColor: 'rgba(10, 13, 31, 0.55)',
                        borderLeftWidth: 2.5,
                        borderLeftColor: interp.accent_color,
                        borderTopRightRadius: 10,
                        borderBottomRightRadius: 10,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                      }}
                    >
                      <Text style={{ color: '#9895B8', fontSize: 10.5, marginBottom: 3 }}>
                        解读语风预览
                      </Text>
                      <Text style={{ color: '#E2DFF2', fontSize: 12, lineHeight: 18, fontStyle: 'italic' }}>
                        {interp.sample_excerpt}
                      </Text>
                    </View>
                  </View>
                </View>
              </TouchableOpacity>
            );
          })}
        </PageContainer>
      </ScrollView>

      {/* Fixed Bottom Action Bar */}
      <View
        style={{
          backgroundColor: '#0C1026',
          borderTopWidth: 1,
          borderTopColor: 'rgba(196, 181, 253, 0.16)',
          paddingTop: 12,
          paddingBottom: bottomBarPad,
          paddingHorizontal: 18,
        }}
      >
        <PageContainer maxWidth={720}>
          <TouchableOpacity
            onPress={handleConfirm}
            disabled={!selected || submitting}
            accessibilityRole="button"
            accessibilityLabel={selectedMeta ? `邀请${selectedMeta.name}开始解梦` : '请先选择一位解梦师'}
            style={[
              {
                minHeight: 52,
                borderRadius: 16,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                backgroundColor: selected && !submitting ? '#7C3AED' : 'rgba(124, 58, 237, 0.34)',
              },
              selected && !submitting
                ? createElevationShadow('rgba(124, 58, 237, 0.45)', 6, 18, 6)
                : undefined,
            ]}
          >
            {submitting ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <FontAwesome6 name="wand-magic-sparkles" size={15} color="#FFFFFF" />
                <Text style={{ color: '#FFFFFF', fontSize: 15.5, fontWeight: '700' }}>
                  {selectedMeta
                    ? dream?.interpreters.includes(selectedMeta.id)
                      ? `进入 ${selectedMeta.name} 的解梦对话`
                      : `邀请 ${selectedMeta.name} 开始解梦`
                    : '请选择一位解梦师'}
                </Text>
              </>
            )}
          </TouchableOpacity>
        </PageContainer>
      </View>
    </Screen>
  );
}
