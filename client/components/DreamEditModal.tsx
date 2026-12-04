import React, { useState, useCallback } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { type Dream } from '@/utils/api';
import {
  MAX_DREAM_CONTENT_LENGTH,
  MAX_TAGS,
  MAX_TAG_LENGTH,
  MOOD_OPTIONS,
  PRESET_TAGS,
  createElevationShadow,
  type DreamMood,
} from '@/constants/dream';

interface DreamEditModalProps {
  visible: boolean;
  dream: Dream | null;
  saving?: boolean;
  onClose: () => void;
  onSave: (payload: { content: string; mood: DreamMood; tags: string[] }) => Promise<void> | void;
}

function DreamEditForm({
  dream,
  saving,
  onClose,
  onSave,
}: {
  dream: Dream;
  saving: boolean;
  onClose: () => void;
  onSave: (payload: { content: string; mood: DreamMood; tags: string[] }) => Promise<void> | void;
}) {
  const [content, setContent] = useState(dream.content);
  const [mood, setMood] = useState<DreamMood>(dream.mood || 'neutral');
  const [tags, setTags] = useState<string[]>(() => dream.tags.slice(0, MAX_TAGS));
  const [customTag, setCustomTag] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const toggleTag = useCallback((tag: string) => {
    setErrorMsg(null);
    setTags((prev) => {
      if (prev.includes(tag)) {
        return prev.filter((t) => t !== tag);
      }
      if (prev.length >= MAX_TAGS) {
        setErrorMsg(`最多选择 ${MAX_TAGS} 个标签`);
        return prev;
      }
      return [...prev, tag];
    });
  }, []);

  const addCustomTag = useCallback(() => {
    const trimmed = customTag.trim();
    if (!trimmed) return;
    if (tags.includes(trimmed)) {
      setErrorMsg('该标签已添加');
      return;
    }
    if (tags.length >= MAX_TAGS) {
      setErrorMsg(`最多选择 ${MAX_TAGS} 个标签`);
      return;
    }
    setTags((prev) => [...prev, trimmed]);
    setCustomTag('');
    setErrorMsg(null);
  }, [customTag, tags]);

  const handleSubmit = useCallback(async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      setErrorMsg('梦境内容不能为空');
      return;
    }
    setErrorMsg(null);
    await onSave({ content: trimmed, mood, tags });
  }, [content, mood, tags, onSave]);

  return (
    <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{
          flex: 1,
          backgroundColor: 'rgba(5, 7, 18, 0.76)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 16,
        }}
      >
        <View
          style={[
            {
              width: '100%',
              maxWidth: 560,
              maxHeight: '88%',
              backgroundColor: '#141935',
              borderRadius: 24,
              borderWidth: 1,
              borderColor: 'rgba(196, 181, 253, 0.22)',
              overflow: 'hidden',
            },
            createElevationShadow('rgba(0, 0, 0, 0.55)', 12, 36, 12),
          ]}
        >
          {/* Header */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 20,
              paddingVertical: 16,
              borderBottomWidth: 1,
              borderBottomColor: 'rgba(196, 181, 253, 0.12)',
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <FontAwesome6 name="pen-to-square" size={16} color="#A78BFA" />
              <Text style={{ color: '#F1EFFA', fontSize: 16, fontWeight: '700' }}>编辑梦境</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              disabled={saving}
              accessibilityRole="button"
              accessibilityLabel="关闭编辑弹窗"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={{
                width: 36,
                height: 36,
                borderRadius: 18,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: '#1B2145',
              }}
            >
              <FontAwesome6 name="xmark" size={15} color="#D8D5EB" />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={{ paddingHorizontal: 20 }}
            contentContainerStyle={{ paddingVertical: 16, gap: 18 }}
            keyboardShouldPersistTaps="handled"
          >
            {/* Content */}
            <View>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 8,
                }}
              >
                <Text style={{ color: '#F1EFFA', fontSize: 14, fontWeight: '600' }}>梦境内容</Text>
                <Text style={{ color: '#9895B8', fontSize: 12 }}>
                  {`${content.length} / ${MAX_DREAM_CONTENT_LENGTH}`}
                </Text>
              </View>
              <View
                style={{
                  backgroundColor: '#1B2145',
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: 'rgba(196, 181, 253, 0.2)',
                  padding: 12,
                }}
              >
                <TextInput
                  value={content}
                  onChangeText={setContent}
                  multiline
                  maxLength={MAX_DREAM_CONTENT_LENGTH}
                  placeholder="补充或修改梦境细节..."
                  placeholderTextColor="#9895B8"
                  style={{
                    color: '#F1EFFA',
                    fontSize: 14,
                    lineHeight: 22,
                    minHeight: 110,
                    maxHeight: 220,
                    textAlignVertical: 'top',
                  }}
                />
              </View>
            </View>

            {/* Mood */}
            <View>
              <Text style={{ color: '#F1EFFA', fontSize: 14, fontWeight: '600', marginBottom: 8 }}>
                梦境感受
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                {MOOD_OPTIONS.map((opt) => {
                  const active = mood === opt.value;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      onPress={() => setMood(active ? 'neutral' : opt.value)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={`梦境感受：${opt.label}`}
                      style={{
                        flex: 1,
                        minHeight: 46,
                        borderRadius: 14,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        borderWidth: 1,
                        backgroundColor: active ? opt.softBg : '#1B2145',
                        borderColor: active ? opt.borderColor : 'rgba(196, 181, 253, 0.14)',
                      }}
                    >
                      <FontAwesome6
                        name={opt.icon}
                        size={14}
                        color={active ? opt.color : '#9895B8'}
                      />
                      <Text
                        style={{
                          fontSize: 13,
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
            <View>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 8,
                }}
              >
                <Text style={{ color: '#F1EFFA', fontSize: 14, fontWeight: '600' }}>标签</Text>
                <Text style={{ color: '#9895B8', fontSize: 12 }}>
                  {`${tags.length} / ${MAX_TAGS}`}
                </Text>
              </View>

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                {PRESET_TAGS.map((tag) => {
                  const selected = tags.includes(tag);
                  return (
                    <TouchableOpacity
                      key={tag}
                      onPress={() => toggleTag(tag)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: selected }}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 999,
                        borderWidth: 1,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        backgroundColor: selected ? 'rgba(167, 139, 250, 0.2)' : '#1B2145',
                        borderColor: selected ? 'rgba(196, 181, 253, 0.55)' : 'rgba(196, 181, 253, 0.16)',
                      }}
                    >
                      {selected ? <FontAwesome6 name="check" size={10} color="#C4B5FD" /> : null}
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: '500',
                          color: selected ? '#E9D5FF' : '#B8B5D1',
                        }}
                      >
                        {tag}
                      </Text>
                    </TouchableOpacity>
                  );
                })}

                {tags
                  .filter((t) => !PRESET_TAGS.includes(t))
                  .map((tag) => (
                    <View
                      key={tag}
                      style={{
                        paddingLeft: 12,
                        paddingRight: 6,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        backgroundColor: 'rgba(56, 189, 248, 0.16)',
                        borderColor: 'rgba(56, 189, 248, 0.45)',
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '500', color: '#7DD3FC' }}>{tag}</Text>
                      <TouchableOpacity
                        onPress={() => toggleTag(tag)}
                        accessibilityRole="button"
                        accessibilityLabel={`移除标签 ${tag}`}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                        style={{ width: 22, height: 22, alignItems: 'center', justifyContent: 'center' }}
                      >
                        <FontAwesome6 name="xmark" size={11} color="#7DD3FC" />
                      </TouchableOpacity>
                    </View>
                  ))}
              </View>

              {tags.length < MAX_TAGS ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View
                    style={{
                      flex: 1,
                      backgroundColor: '#1B2145',
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: 'rgba(196, 181, 253, 0.18)',
                      paddingHorizontal: 12,
                      justifyContent: 'center',
                      minHeight: 42,
                    }}
                  >
                    <TextInput
                      value={customTag}
                      onChangeText={setCustomTag}
                      onSubmitEditing={addCustomTag}
                      placeholder="添加自定义标签..."
                      placeholderTextColor="#9895B8"
                      maxLength={MAX_TAG_LENGTH}
                      returnKeyType="done"
                      style={{ color: '#F1EFFA', fontSize: 13 }}
                    />
                  </View>
                  <TouchableOpacity
                    onPress={addCustomTag}
                    disabled={!customTag.trim()}
                    accessibilityRole="button"
                    accessibilityLabel="添加标签"
                    style={{
                      minWidth: 44,
                      minHeight: 42,
                      borderRadius: 12,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: customTag.trim() ? '#7C3AED' : 'rgba(124, 58, 237, 0.35)',
                    }}
                  >
                    <FontAwesome6 name="plus" size={13} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>

            {errorMsg ? (
              <Text style={{ color: '#FCA5A5', fontSize: 13 }}>{errorMsg}</Text>
            ) : null}
          </ScrollView>

          {/* Footer */}
          <View
            style={{
              flexDirection: 'row',
              gap: 12,
              paddingHorizontal: 20,
              paddingVertical: 14,
              borderTopWidth: 1,
              borderTopColor: 'rgba(196, 181, 253, 0.12)',
            }}
          >
            <TouchableOpacity
              onPress={onClose}
              disabled={saving}
              accessibilityRole="button"
              accessibilityLabel="取消编辑"
              style={{
                flex: 1,
                minHeight: 46,
                borderRadius: 14,
                backgroundColor: '#1B2145',
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.18)',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ color: '#D8D5EB', fontSize: 14, fontWeight: '600' }}>取消</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleSubmit}
              disabled={saving || !content.trim()}
              accessibilityRole="button"
              accessibilityLabel="保存修改"
              style={{
                flex: 1,
                minHeight: 46,
                borderRadius: 14,
                backgroundColor: content.trim() && !saving ? '#7C3AED' : 'rgba(124, 58, 237, 0.4)',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {saving ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '600' }}>保存修改</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
  );
}

/**
 * 编辑既有梦境弹窗：支持修改梦境原文、情绪与标签（最多 5 个）
 */
export function DreamEditModal({
  visible,
  dream,
  saving = false,
  onClose,
  onSave,
}: DreamEditModalProps) {
  if (!visible || !dream) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <DreamEditForm
        key={`${dream.id}-${dream.updated_at || dream.created_at}`}
        dream={dream}
        saving={saving}
        onClose={onClose}
        onSave={onSave}
      />
    </Modal>
  );
}
