import React, { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  TextInput,
  SectionList,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Platform,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { Screen } from '@/components/Screen';
import { PageContainer } from '@/components/PageContainer';
import { useToast } from '@/components/Toast';
import { ConfirmModal } from '@/components/ConfirmModal';
import { DreamEditModal } from '@/components/DreamEditModal';
import { PulsingSkeletonCard } from '@/components/MotionEffects';
import {
  fetchDreams,
  fetchDreamTags,
  fetchInterpreters,
  deleteDream,
  updateDream,
  getCachedInterpreters,
  type Dream,
  type DreamTagCount,
} from '@/utils/api';
import {
  DREAMS_CACHE_KEY,
  getDreamsCacheVersion,
  subscribeDreamsCacheInvalidation,
} from '@/utils/storage';
import {
  MOOD_MAP,
  MOOD_OPTIONS,
  PRESET_TAGS,
  createElevationShadow,
  formatDreamDate,
  getDreamTimeGroup,
  getInterpreterAvatar,
  getInterpreterMeta,
  sanitizeErrorMessage,
  stripMarkdown,
  type DreamMood,
  type InterpreterId,
  type InterpreterMeta,
} from '@/constants/dream';

const CACHE_STALE_MS = 30_000;

interface DreamSection {
  title: string;
  data: Dream[];
}

function DreamCard({
  dream,
  interpreters,
  onPress,
  onEdit,
  onDelete,
}: {
  dream: Dream;
  interpreters: InterpreterMeta[];
  onPress: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const moodInfo = dream.mood ? MOOD_MAP[dream.mood] : null;
  const dateStr = formatDreamDate(dream.created_at);
  const cleanedInterpretation = useMemo(
    () => stripMarkdown(dream.interpretation),
    [dream.interpretation]
  );
  const interpretedList = useMemo(() => {
    if (dream.interpreters.length > 0) return dream.interpreters;
    if (dream.interpreter) return [dream.interpreter];
    return [];
  }, [dream.interpreters, dream.interpreter]);

  const tags = dream.tags || [];

  return (
    <View
      style={[
        {
          backgroundColor: '#141935',
          borderRadius: 22,
          padding: 18,
          marginBottom: 12,
          borderWidth: 1,
          borderColor: 'rgba(196, 181, 253, 0.14)',
          borderTopColor: 'rgba(196, 181, 253, 0.24)',
        },
        createElevationShadow('rgba(10, 13, 31, 0.45)', 6, 20, 4),
      ]}
    >
      {/* Top metadata & sibling action buttons (no nested button inside button) */}
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 10,
          gap: 8,
        }}
      >
        <TouchableOpacity
          onPress={onPress}
          onLongPress={onDelete}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={`打开记录于 ${dateStr} 的梦境`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}
        >
          <Text style={{ color: '#9895B8', fontSize: 12, fontWeight: '500' }}>{dateStr}</Text>
          {moodInfo ? (
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 999,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                backgroundColor: moodInfo.softBg,
                borderWidth: 1,
                borderColor: moodInfo.borderColor,
              }}
            >
              <FontAwesome6 name={moodInfo.icon} size={9} color={moodInfo.color} />
              <Text style={{ fontSize: 11, fontWeight: '600', color: moodInfo.color }}>
                {moodInfo.label}
              </Text>
            </View>
          ) : null}
        </TouchableOpacity>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <TouchableOpacity
            onPress={onEdit}
            accessibilityRole="button"
            accessibilityLabel="编辑梦境"
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 6 }}
            style={{
              width: 34,
              height: 34,
              borderRadius: 12,
              backgroundColor: 'rgba(167, 139, 250, 0.1)',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <FontAwesome6 name="pen" size={12} color="#C4B5FD" />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={onDelete}
            accessibilityRole="button"
            accessibilityLabel="删除梦境"
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 8 }}
            style={{
              width: 34,
              height: 34,
              borderRadius: 12,
              backgroundColor: 'rgba(248, 113, 113, 0.1)',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <FontAwesome6 name="trash-can" size={12} color="#FCA5A5" />
          </TouchableOpacity>
        </View>
      </View>

      {/* Clickable dream body, interpretation excerpt, tags & interpreter badges */}
      <TouchableOpacity
        onPress={onPress}
        onLongPress={onDelete}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={`查看梦境，记录于 ${dateStr}`}
      >
        {/* Dream content (natural numberOfLines truncation, no arbitrary 60-char slice) */}
        <Text
          style={{
            color: '#F1EFFA',
            fontSize: 14.5,
            lineHeight: 23,
            fontWeight: '400',
          }}
          numberOfLines={3}
        >
          {dream.content}
        </Text>

        {/* Cleaned interpretation excerpt */}
        {cleanedInterpretation ? (
          <View
            style={{
              marginTop: 12,
              paddingTop: 10,
              borderTopWidth: 1,
              borderTopColor: 'rgba(196, 181, 253, 0.1)',
            }}
          >
            <Text
              style={{
                color: '#B4B0CF',
                fontSize: 12.5,
                lineHeight: 19,
              }}
              numberOfLines={2}
            >
              {cleanedInterpretation}
            </Text>
          </View>
        ) : null}

        {/* Footer: tags & interpreter badges */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            marginTop: 12,
          }}
        >
          {/* Tags */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flex: 1 }}>
            {tags.slice(0, 4).map((tag) => {
              const isPreset = PRESET_TAGS.includes(tag);
              return (
                <View
                  key={tag}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 3,
                    borderRadius: 999,
                    backgroundColor: isPreset
                      ? 'rgba(167, 139, 250, 0.14)'
                      : 'rgba(56, 189, 248, 0.14)',
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: '500',
                      color: isPreset ? '#C4B5FD' : '#7DD3FC',
                    }}
                  >
                    {tag}
                  </Text>
                </View>
              );
            })}
            {tags.length > 4 ? (
              <Text style={{ color: '#9895B8', fontSize: 11, alignSelf: 'center' }}>
                {`+${tags.length - 4}`}
              </Text>
            ) : null}
          </View>

          {/* Interpreter badges or Pending badge */}
          {interpretedList.length > 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              {interpretedList.map((interpId) => {
                const meta = getInterpreterMeta(interpId, interpreters);
                return (
                  <View
                    key={interpId}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      paddingLeft: 4,
                      paddingRight: 9,
                      paddingVertical: 3,
                      borderRadius: 999,
                      backgroundColor: `${meta.accent_color}1F`,
                      borderWidth: 1,
                      borderColor: `${meta.accent_color}45`,
                    }}
                  >
                    <Image
                      source={getInterpreterAvatar(meta.id)}
                      style={{ width: 16, height: 16, borderRadius: 8 }}
                      contentFit="cover"
                    />
                    <Text style={{ fontSize: 11, fontWeight: '600', color: meta.accent_color }}>
                      {meta.name}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 999,
                backgroundColor: 'rgba(124, 58, 237, 0.22)',
                borderWidth: 1,
                borderColor: 'rgba(167, 139, 250, 0.45)',
              }}
            >
              <FontAwesome6 name="wand-magic-sparkles" size={10} color="#DDD6FE" />
              <Text style={{ fontSize: 11, fontWeight: '600', color: '#DDD6FE' }}>待解梦</Text>
            </View>
          )}
        </View>
      </TouchableOpacity>
    </View>
  );
}

export default function HomeScreen() {
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();

  const [dreams, setDreams] = useState<Dream[]>([]);
  const [interpreters, setInterpreters] = useState<InterpreterMeta[]>(getCachedInterpreters);
  const [serverTags, setServerTags] = useState<DreamTagCount[]>([]);
  const [firstLoad, setFirstLoad] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  // 搜索与多维筛选
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [moodFilter, setMoodFilter] = useState<DreamMood | ''>('');
  const [tagFilter, setTagFilter] = useState('');
  const [interpreterFilter, setInterpreterFilter] = useState<InterpreterId | ''>('');
  const [showMoreFilters, setShowMoreFilters] = useState(false);

  // 编辑 / 删除弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<Dream | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editTarget, setEditTarget] = useState<Dream | null>(null);
  const [editing, setEditing] = useState(false);

  const lastLoadTimeRef = useRef<number>(0);
  const lastCacheVersionRef = useRef<number>(-1);
  const lastTagsCacheVersionRef = useRef<number>(-1);
  const loadingMoreRef = useRef(false);
  const requestIdRef = useRef(0);
  const hasLoadedUnfilteredRef = useRef(false);

  const isFiltered = Boolean(moodFilter || tagFilter || interpreterFilter || debouncedQuery);

  // 搜索防抖（320ms）
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 320);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // 启动加载解梦师元数据与首屏无筛选缓存
  useEffect(() => {
    fetchInterpreters().then(setInterpreters).catch(() => undefined);

    const loadInitialCache = async () => {
      try {
        const cached = await AsyncStorage.getItem(DREAMS_CACHE_KEY);
        if (!cached) return;
        const parsed = JSON.parse(cached) as {
          data?: Dream[];
          next_cursor?: string | null;
          has_more?: boolean;
          timestamp?: number;
        };
        if (Array.isArray(parsed.data) && parsed.data.length > 0) {
          setDreams((prev) => (prev.length === 0 ? parsed.data! : prev));
          setNextCursor(parsed.next_cursor ?? null);
          setHasMore(Boolean(parsed.has_more));
          lastLoadTimeRef.current = parsed.timestamp || 0;
          hasLoadedUnfilteredRef.current = true;
          setFirstLoad(false);
        }
      } catch {
        // ignore corrupt cache
      }
    };
    loadInitialCache();
  }, []);

  const refreshTags = useCallback(async () => {
    try {
      const list = await fetchDreamTags();
      setServerTags(list);
    } catch {
      // tag counts are non-critical
    }
  }, []);

  const loadDreams = useCallback(
    async (options: { reset?: boolean; silent?: boolean } = {}) => {
      const reset = options.reset ?? true;
      const silent = options.silent ?? false;

      if (!reset) {
        if (loadingMoreRef.current || !hasMore || !nextCursor) return;
        loadingMoreRef.current = true;
        setLoadingMore(true);
      }

      const currentReqId = ++requestIdRef.current;

      try {
        const result = await fetchDreams({
          limit: 20,
          cursor: reset ? undefined : nextCursor || undefined,
          mood: moodFilter || undefined,
          tag: tagFilter || undefined,
          q: debouncedQuery || undefined,
          interpreter: interpreterFilter || undefined,
        });

        if (currentReqId !== requestIdRef.current) return;

        setLoadError(null);
        setNextCursor(result.next_cursor);
        setHasMore(result.has_more);

        if (reset) {
          setDreams(result.data);
          lastLoadTimeRef.current = Date.now();
          lastCacheVersionRef.current = getDreamsCacheVersion();

          // 仅无任何筛选条件的首屏结果写入缓存，防止筛选子集污染全局缓存
          if (!moodFilter && !tagFilter && !interpreterFilter && !debouncedQuery) {
            hasLoadedUnfilteredRef.current = true;
            AsyncStorage.setItem(
              DREAMS_CACHE_KEY,
              JSON.stringify({
                data: result.data,
                next_cursor: result.next_cursor,
                has_more: result.has_more,
                timestamp: Date.now(),
              })
            ).catch(() => undefined);
          }
        } else {
          setDreams((prev) => {
            const seen = new Set(prev.map((d) => d.id));
            const uniqueNext = result.data.filter((d) => !seen.has(d.id));
            return [...prev, ...uniqueNext];
          });
        }
      } catch (err) {
        if (currentReqId !== requestIdRef.current) return;
        const msg = sanitizeErrorMessage(err, '加载梦境列表失败，请检查网络后重试');
        setLoadError(msg);
        if (!silent) {
          showToast(msg, 'error');
        }
      } finally {
        if (currentReqId === requestIdRef.current) {
          setFirstLoad(false);
          setRefreshing(false);
          setLoadingMore(false);
          loadingMoreRef.current = false;
        }
      }
    },
    [moodFilter, tagFilter, interpreterFilter, debouncedQuery, hasMore, nextCursor, showToast]
  );

  // 订阅全局缓存失效（新建/编辑/删除/登录/登出时立即置过期，聚焦或当前页立刻刷新）
  useEffect(() => {
    return subscribeDreamsCacheInvalidation(() => {
      lastLoadTimeRef.current = 0;
    });
  }, []);

  // 筛选或搜索词变化时，始终绕过 30s 缓存门禁立即拉取最新列表
  useEffect(() => {
    setLoadError(null);
    loadDreams({ reset: true, silent: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moodFilter, tagFilter, interpreterFilter, debouncedQuery]);

  // 页面获得焦点时：缓存失效（版本变化）或超 30s 自动刷新；标签仅首屏或缓存版本变化时拉取，避免切筛选重复请求
  useFocusEffect(
    useCallback(() => {
      const cacheVersion = getDreamsCacheVersion();
      if (lastTagsCacheVersionRef.current !== cacheVersion) {
        lastTagsCacheVersionRef.current = cacheVersion;
        refreshTags();
      }
      const isInvalidated = cacheVersion !== lastCacheVersionRef.current;
      const isStale = Date.now() - lastLoadTimeRef.current > CACHE_STALE_MS;

      if (isInvalidated || isStale) {
        loadDreams({ reset: true, silent: dreams.length > 0 });
      }
    }, [refreshTags, loadDreams, dreams.length])
  );

  const handleManualRefresh = useCallback(() => {
    setRefreshing(true);
    lastTagsCacheVersionRef.current = getDreamsCacheVersion();
    refreshTags();
    loadDreams({ reset: true, silent: false });
  }, [loadDreams, refreshTags]);

  const handleClearFilters = useCallback(() => {
    setSearchInput('');
    setDebouncedQuery('');
    setMoodFilter('');
    setTagFilter('');
    setInterpreterFilter('');
    setShowMoreFilters(false);
  }, []);

  const handleDreamPress = useCallback(
    (dream: Dream) => {
      const targetInterp = dream.interpreter || dream.interpreters[0];
      if (targetInterp && (dream.interpretation || dream.interpreters.length > 0)) {
        router.push('/chat', { dreamId: dream.id, interpreter: targetInterp });
      } else {
        router.push('/interpreter-select', { dreamId: dream.id });
      }
    },
    [router]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteDream(deleteTarget.id);
      setDreams((prev) => prev.filter((d) => d.id !== deleteTarget.id));
      setDeleteTarget(null);
      refreshTags();
      showToast('已删除该条梦境记录', 'success');
    } catch (err) {
      showToast(sanitizeErrorMessage(err, '删除梦境失败，请重试'), 'error');
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, refreshTags, showToast]);

  const handleSaveEdit = useCallback(
    async (payload: { content: string; mood: DreamMood; tags: string[] }) => {
      if (!editTarget) return;
      setEditing(true);
      try {
        const updated = await updateDream(editTarget.id, payload);
        setDreams((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
        setEditTarget(null);
        refreshTags();
        showToast('梦境已更新', 'success');
      } catch (err) {
        showToast(sanitizeErrorMessage(err, '保存修改失败，请重试'), 'error');
      } finally {
        setEditing(false);
      }
    },
    [editTarget, refreshTags, showToast]
  );

  // 按「今天 / 本周 / YYYY年M月」分组
  const sections = useMemo<DreamSection[]>(() => {
    const groups = new Map<string, Dream[]>();
    for (const dream of dreams) {
      const title = getDreamTimeGroup(dream.created_at);
      const list = groups.get(title) || [];
      list.push(dream);
      groups.set(title, list);
    }
    return Array.from(groups.entries()).map(([title, data]) => ({ title, data }));
  }, [dreams]);

  // 合并服务端标签（带计数）与预置标签
  const mergedTagFilters = useMemo<DreamTagCount[]>(() => {
    const map = new Map<string, number>();
    for (const preset of PRESET_TAGS) {
      map.set(preset, 0);
    }
    for (const item of serverTags) {
      map.set(item.tag, item.count);
    }
    return Array.from(map.entries()).map(([tag, count]) => ({ tag, count }));
  }, [serverTags]);

  const headerTopPad = Platform.OS === 'web' ? 18 : Math.max(insets.top + 10, 18);

  return (
    <Screen safeAreaEdges={['left', 'right']} backgroundColor="#0A0D1F">
      {/* Nocturnal Aurora Header */}
      <LinearGradient
        colors={['#151B3E', '#0E122C', '#0A0D1F']}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.4, y: 1 }}
        style={{ paddingTop: headerTopPad, paddingBottom: 14, paddingHorizontal: 18 }}
      >
        <PageContainer maxWidth={720}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 14,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 14,
                  backgroundColor: 'rgba(124, 58, 237, 0.28)',
                  borderWidth: 1,
                  borderColor: 'rgba(196, 181, 253, 0.35)',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <FontAwesome6 name="moon" size={18} color="#DDD6FE" />
              </View>
              <View>
                <Text style={{ color: '#F1EFFA', fontSize: 22, fontWeight: '800', letterSpacing: 0.3 }}>
                  梦境录
                </Text>
                <Text style={{ color: '#9895B8', fontSize: 12, marginTop: 1 }}>
                  记录每一个梦，照见潜意识的回响
                </Text>
              </View>
            </View>

            <TouchableOpacity
              onPress={handleManualRefresh}
              disabled={refreshing}
              accessibilityRole="button"
              accessibilityLabel="刷新梦境列表"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={{
                width: 40,
                height: 40,
                borderRadius: 14,
                backgroundColor: '#141935',
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.2)',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {refreshing ? (
                <ActivityIndicator size="small" color="#C4B5FD" />
              ) : (
                <FontAwesome6 name="rotate-right" size={15} color="#C4B5FD" />
              )}
            </TouchableOpacity>
          </View>

          {/* Search Bar */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              backgroundColor: '#141935',
              borderRadius: 16,
              borderWidth: 1,
              borderColor: searchInput
                ? 'rgba(167, 139, 250, 0.5)'
                : 'rgba(196, 181, 253, 0.16)',
              paddingHorizontal: 14,
              minHeight: 44,
              marginBottom: 12,
            }}
          >
            <FontAwesome6 name="magnifying-glass" size={14} color="#9895B8" />
            <TextInput
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="搜索梦境原文或解读关键词..."
              placeholderTextColor="#9895B8"
              returnKeyType="search"
              accessibilityLabel="搜索梦境关键词"
              style={{
                flex: 1,
                color: '#F1EFFA',
                fontSize: 14,
                paddingVertical: 10,
              }}
            />
            {searchInput ? (
              <TouchableOpacity
                onPress={() => setSearchInput('')}
                accessibilityRole="button"
                accessibilityLabel="清空搜索"
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}
              >
                <FontAwesome6 name="circle-xmark" size={15} color="#9895B8" />
              </TouchableOpacity>
            ) : null}
          </View>

          {/* Primary Mood Filter + Expandable Filter Toggle */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <TouchableOpacity
              onPress={() => setMoodFilter('')}
              accessibilityRole="tab"
              accessibilityState={{ selected: moodFilter === '' }}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 999,
                borderWidth: 1,
                backgroundColor: moodFilter === '' ? '#7C3AED' : '#141935',
                borderColor: moodFilter === '' ? '#A78BFA' : 'rgba(196, 181, 253, 0.16)',
              }}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: '600',
                  color: moodFilter === '' ? '#FFFFFF' : '#B8B5D1',
                }}
              >
                全部
              </Text>
            </TouchableOpacity>

            {MOOD_OPTIONS.map((opt) => {
              const active = moodFilter === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  onPress={() => setMoodFilter(active ? '' : opt.value)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  style={{
                    paddingHorizontal: 13,
                    paddingVertical: 8,
                    borderRadius: 999,
                    borderWidth: 1,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    backgroundColor: active ? opt.softBg : '#141935',
                    borderColor: active ? opt.borderColor : 'rgba(196, 181, 253, 0.16)',
                  }}
                >
                  <FontAwesome6
                    name={opt.icon}
                    size={11}
                    color={active ? opt.color : '#9895B8'}
                  />
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: '600',
                      color: active ? opt.color : '#B8B5D1',
                    }}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}

            <TouchableOpacity
              onPress={() => setShowMoreFilters((prev) => !prev)}
              accessibilityRole="button"
              accessibilityState={{ expanded: showMoreFilters }}
              accessibilityLabel="展开标签与解梦师筛选"
              style={{
                paddingHorizontal: 13,
                paddingVertical: 8,
                borderRadius: 999,
                borderWidth: 1,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                backgroundColor:
                  tagFilter || interpreterFilter || showMoreFilters
                    ? 'rgba(56, 189, 248, 0.16)'
                    : '#141935',
                borderColor:
                  tagFilter || interpreterFilter || showMoreFilters
                    ? 'rgba(56, 189, 248, 0.5)'
                    : 'rgba(196, 181, 253, 0.16)',
              }}
            >
              <FontAwesome6
                name="sliders"
                size={11}
                color={tagFilter || interpreterFilter || showMoreFilters ? '#7DD3FC' : '#9895B8'}
              />
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: '600',
                  color: tagFilter || interpreterFilter || showMoreFilters ? '#7DD3FC' : '#B8B5D1',
                }}
              >
                {tagFilter || (interpreterFilter ? getInterpreterMeta(interpreterFilter, interpreters).name : '筛选')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Expandable Tags & Interpreters Filter Drawer */}
          {showMoreFilters ? (
            <View
              style={{
                marginTop: 12,
                backgroundColor: '#141935',
                borderRadius: 18,
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.16)',
                padding: 14,
                gap: 12,
              }}
            >
              <View>
                <Text style={{ color: '#9895B8', fontSize: 11.5, fontWeight: '600', marginBottom: 8 }}>
                  按解梦师筛选
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {interpreters.map((interp) => {
                    const active = interpreterFilter === interp.id;
                    return (
                      <TouchableOpacity
                        key={interp.id}
                        onPress={() => setInterpreterFilter(active ? '' : interp.id)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 999,
                          borderWidth: 1,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          backgroundColor: active ? `${interp.accent_color}26` : '#1B2145',
                          borderColor: active ? `${interp.accent_color}88` : 'rgba(196, 181, 253, 0.14)',
                        }}
                      >
                        <Image
                          source={getInterpreterAvatar(interp.id)}
                          style={{ width: 16, height: 16, borderRadius: 8 }}
                          contentFit="cover"
                        />
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: '600',
                            color: active ? interp.accent_color : '#D2CFE6',
                          }}
                        >
                          {interp.name}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <View>
                <Text style={{ color: '#9895B8', fontSize: 11.5, fontWeight: '600', marginBottom: 8 }}>
                  按标签筛选
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {mergedTagFilters.map((item) => {
                    const active = tagFilter === item.tag;
                    return (
                      <TouchableOpacity
                        key={item.tag}
                        onPress={() => setTagFilter(active ? '' : item.tag)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={{
                          paddingHorizontal: 11,
                          paddingVertical: 6,
                          borderRadius: 999,
                          borderWidth: 1,
                          backgroundColor: active ? 'rgba(56, 189, 248, 0.2)' : '#1B2145',
                          borderColor: active ? 'rgba(56, 189, 248, 0.55)' : 'rgba(196, 181, 253, 0.14)',
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: '500',
                            color: active ? '#7DD3FC' : '#D2CFE6',
                          }}
                        >
                          {item.count > 0 ? `${item.tag} (${item.count})` : item.tag}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            </View>
          ) : null}

          {/* Active filter summary bar */}
          {isFiltered ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginTop: 10,
                paddingHorizontal: 4,
              }}
            >
              <Text style={{ color: '#9895B8', fontSize: 12, flex: 1 }} numberOfLines={1}>
                {[
                  debouncedQuery ? `关键词「${debouncedQuery}」` : '',
                  moodFilter ? MOOD_MAP[moodFilter].label : '',
                  interpreterFilter ? getInterpreterMeta(interpreterFilter, interpreters).name : '',
                  tagFilter ? `#${tagFilter}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <TouchableOpacity
                onPress={handleClearFilters}
                accessibilityRole="button"
                accessibilityLabel="清除全部筛选"
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Text style={{ color: '#C4B5FD', fontSize: 12.5, fontWeight: '600' }}>
                  清除筛选
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </PageContainer>
      </LinearGradient>

      {/* Main List / Skeleton / Empty / Error Area */}
      <PageContainer maxWidth={720} fill style={{ paddingHorizontal: 18 }}>
        {firstLoad && dreams.length === 0 ? (
          <View style={{ paddingTop: 6 }}>
            <PulsingSkeletonCard />
            <PulsingSkeletonCard />
            <PulsingSkeletonCard />
          </View>
        ) : loadError && dreams.length === 0 ? (
          <View
            style={{
              flex: 1,
              justifyContent: 'center',
              alignItems: 'center',
              paddingHorizontal: 28,
            }}
          >
            <View
              style={{
                width: 72,
                height: 72,
                borderRadius: 36,
                backgroundColor: 'rgba(248, 113, 113, 0.14)',
                borderWidth: 1,
                borderColor: 'rgba(248, 113, 113, 0.3)',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: 16,
              }}
            >
              <FontAwesome6 name="triangle-exclamation" size={28} color="#FCA5A5" />
            </View>
            <Text style={{ color: '#F1EFFA', fontSize: 17, fontWeight: '700', marginBottom: 8 }}>
              梦境档案加载遇到波折
            </Text>
            <Text
              style={{
                color: '#9895B8',
                fontSize: 13.5,
                textAlign: 'center',
                lineHeight: 21,
                marginBottom: 22,
              }}
            >
              {loadError}
            </Text>
            <TouchableOpacity
              onPress={handleManualRefresh}
              accessibilityRole="button"
              accessibilityLabel="重新加载梦境列表"
              style={{
                minHeight: 46,
                paddingHorizontal: 24,
                borderRadius: 16,
                backgroundColor: '#7C3AED',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <FontAwesome6 name="rotate-right" size={14} color="#FFFFFF" />
              <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '600' }}>重新加载</Text>
            </TouchableOpacity>
          </View>
        ) : dreams.length === 0 ? (
          <View
            style={{
              flex: 1,
              justifyContent: 'center',
              alignItems: 'center',
              paddingHorizontal: 28,
            }}
          >
            <View
              style={{
                width: 80,
                height: 80,
                borderRadius: 40,
                backgroundColor: 'rgba(124, 58, 237, 0.16)',
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.25)',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: 18,
              }}
            >
              <FontAwesome6
                name={isFiltered ? 'magnifying-glass' : 'cloud-moon'}
                size={32}
                color="#C4B5FD"
              />
            </View>
            <Text style={{ color: '#F1EFFA', fontSize: 18, fontWeight: '700', marginBottom: 8 }}>
              {isFiltered ? '未找到匹配的梦境' : '星夜静谧，尚无梦境记录'}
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
              {isFiltered
                ? '换个关键词或放宽筛选条件再试试吧'
                : '醒来趁记忆犹新，用语音或文字记下昨晚的梦境，让解梦师为你点亮潜意识线索'}
            </Text>
            <TouchableOpacity
              onPress={isFiltered ? handleClearFilters : () => router.navigate('/record')}
              accessibilityRole="button"
              accessibilityLabel={isFiltered ? '清除筛选条件' : '记录第一个梦'}
              style={{
                minHeight: 48,
                paddingHorizontal: 26,
                borderRadius: 16,
                backgroundColor: '#7C3AED',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <FontAwesome6
                name={isFiltered ? 'rotate-right' : 'microphone'}
                size={14}
                color="#FFFFFF"
              />
              <Text style={{ color: '#FFFFFF', fontSize: 14.5, fontWeight: '600' }}>
                {isFiltered ? '清除筛选条件' : '记录第一个梦'}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          <SectionList
            sections={sections}
            keyExtractor={(item) => String(item.id)}
            stickySectionHeadersEnabled={false}
            renderSectionHeader={({ section }) => (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  paddingTop: 8,
                  paddingBottom: 10,
                }}
              >
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: '#A78BFA',
                  }}
                />
                <Text style={{ color: '#C4B5FD', fontSize: 12.5, fontWeight: '700', letterSpacing: 0.4 }}>
                  {section.title}
                </Text>
                <View
                  style={{
                    flex: 1,
                    height: 1,
                    backgroundColor: 'rgba(196, 181, 253, 0.1)',
                  }}
                />
              </View>
            )}
            renderItem={({ item }) => (
              <DreamCard
                dream={item}
                interpreters={interpreters}
                onPress={() => handleDreamPress(item)}
                onEdit={() => setEditTarget(item)}
                onDelete={() => setDeleteTarget(item)}
              />
            )}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleManualRefresh}
                tintColor="#C4B5FD"
              />
            }
            onEndReached={() => {
              if (hasMore && !loadingMoreRef.current) {
                loadDreams({ reset: false, silent: true });
              }
            }}
            onEndReachedThreshold={0.4}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 28 }}
            ListFooterComponent={
              loadingMore ? (
                <View style={{ paddingVertical: 16, alignItems: 'center' }}>
                  <ActivityIndicator size="small" color="#C4B5FD" />
                </View>
              ) : !hasMore && dreams.length > 0 ? (
                <View style={{ paddingVertical: 14, alignItems: 'center' }}>
                  <Text style={{ color: '#9895B8', fontSize: 12 }}>已展示全部梦境记录</Text>
                </View>
              ) : null
            }
          />
        )}
      </PageContainer>

      {/* Cross-platform Delete Confirm Modal */}
      <ConfirmModal
        visible={Boolean(deleteTarget)}
        title="删除梦境记录"
        message="删除后，该梦境的原文及所有解梦师对话都将永久移除，确定继续吗？"
        confirmLabel="确认删除"
        cancelLabel="再想想"
        destructive
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Dream Edit Modal */}
      <DreamEditModal
        visible={Boolean(editTarget)}
        dream={editTarget}
        saving={editing}
        onClose={() => setEditTarget(null)}
        onSave={handleSaveEdit}
      />
    </Screen>
  );
}
