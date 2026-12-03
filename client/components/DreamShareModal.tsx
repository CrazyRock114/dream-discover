import React, { useState, useMemo, useCallback } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  Pressable,
  Platform,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { type Dream } from '@/utils/api';
import {
  createElevationShadow,
  formatDreamDate,
  getInterpreterAvatar,
  stripMarkdown,
  type InterpreterMeta,
} from '@/constants/dream';
import { copyOrShareText } from '@/utils/clipboard';
import { useToast } from '@/components/Toast';

interface DreamShareModalProps {
  visible: boolean;
  dream: Dream | null;
  interpreter: InterpreterMeta;
  interpretationText: string;
  onClose: () => void;
}

/**
 * 暗夜极光「梦境解读分享卡片」弹窗
 * 支持隐私开关（一键隐藏原梦境正文，仅分享精选解读）与一键复制/系统分享
 */
export function DreamShareModal({
  visible,
  dream,
  interpreter,
  interpretationText,
  onClose,
}: DreamShareModalProps) {
  const { showToast } = useToast();
  const [hideDreamContent, setHideDreamContent] = useState(false);

  const cleanedInterpretation = useMemo(() => {
    const plain = stripMarkdown(interpretationText);
    return plain.length > 360 ? `${plain.slice(0, 360)}...` : plain;
  }, [interpretationText]);

  const shareText = useMemo(() => {
    const lines: string[] = [
      `【梦境录 · ${interpreter.name}解梦】`,
      dream?.created_at ? `时间：${formatDreamDate(dream.created_at)}` : '',
    ];
    if (!hideDreamContent && dream?.content) {
      lines.push('', `梦境摘录：${dream.content.trim()}`);
    }
    if (cleanedInterpretation) {
      lines.push('', `${interpreter.name}解读：`, cleanedInterpretation);
    }
    lines.push('', `「${interpreter.tagline}」`, '—— 来自 梦境录 Dream Discover');
    return lines.filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');
  }, [dream, interpreter, hideDreamContent, cleanedInterpretation]);

  const handleShareCopy = useCallback(async () => {
    const result = await copyOrShareText(shareText, `梦境录 · ${interpreter.name}解梦`);
    if (result.ok) {
      showToast(
        result.method === 'clipboard' ? '已复制分享卡片文案' : '已调起系统分享',
        'success'
      );
    } else {
      showToast('复制失败，请稍后重试', 'error');
    }
  }, [shareText, interpreter.name, showToast]);

  if (!visible || !dream) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View
        style={{
          flex: 1,
          backgroundColor: 'rgba(5, 7, 18, 0.78)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 16,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭分享预览"
          onPress={onClose}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        />

        <View
          style={[
            {
              width: '100%',
              maxWidth: 460,
              maxHeight: '90%',
              backgroundColor: '#141935',
              borderRadius: 28,
              borderWidth: 1,
              borderColor: 'rgba(196, 181, 253, 0.22)',
              overflow: 'hidden',
            },
            createElevationShadow('rgba(0, 0, 0, 0.6)', 16, 40, 14),
          ]}
        >
          {/* Top Bar */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: 20,
              paddingVertical: 14,
              borderBottomWidth: 1,
              borderBottomColor: 'rgba(196, 181, 253, 0.12)',
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <FontAwesome6 name="share-nodes" size={15} color="#A78BFA" />
              <Text style={{ color: '#F1EFFA', fontSize: 16, fontWeight: '700' }}>梦境分享卡</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="关闭分享卡片"
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={{
                width: 34,
                height: 34,
                borderRadius: 17,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: '#1B2145',
              }}
            >
              <FontAwesome6 name="xmark" size={14} color="#D8D5EB" />
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={{ padding: 18, gap: 16 }}>
            {/* Nocturnal Card Preview */}
            <View
              style={{
                borderRadius: 22,
                overflow: 'hidden',
                borderWidth: 1,
                borderColor: `${interpreter.accent_color}55`,
              }}
            >
              <LinearGradient
                colors={['#121738', '#0C1028', '#171336']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={{ padding: 20 }}
              >
                {/* Brand & Date */}
                <View
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 16,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 8,
                        backgroundColor: 'rgba(167, 139, 250, 0.2)',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <FontAwesome6 name="moon" size={12} color="#C4B5FD" />
                    </View>
                    <Text style={{ color: '#E2DFF2', fontSize: 13, fontWeight: '700' }}>梦境录</Text>
                  </View>
                  <Text style={{ color: '#9895B8', fontSize: 11 }}>
                    {formatDreamDate(dream.created_at)}
                  </Text>
                </View>

                {/* Interpreter Banner */}
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    marginBottom: 14,
                  }}
                >
                  <Image
                    source={getInterpreterAvatar(interpreter.id)}
                    style={{
                      width: 46,
                      height: 46,
                      borderRadius: 23,
                      borderWidth: 1.5,
                      borderColor: `${interpreter.accent_color}88`,
                    }}
                    contentFit="cover"
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '700' }}>
                      {interpreter.name}
                    </Text>
                    <Text style={{ color: interpreter.accent_color, fontSize: 12, marginTop: 2 }}>
                      {interpreter.title}
                    </Text>
                  </View>
                </View>

                {/* Optional Dream Snippet */}
                {!hideDreamContent ? (
                  <View
                    style={{
                      backgroundColor: 'rgba(255, 255, 255, 0.04)',
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: 'rgba(196, 181, 253, 0.14)',
                      padding: 12,
                      marginBottom: 14,
                    }}
                  >
                    <Text style={{ color: '#9895B8', fontSize: 11, marginBottom: 4 }}>原梦摘录</Text>
                    <Text
                      style={{ color: '#E8E6F5', fontSize: 13, lineHeight: 20 }}
                      numberOfLines={4}
                    >
                      {dream.content}
                    </Text>
                  </View>
                ) : (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 8,
                      backgroundColor: 'rgba(167, 139, 250, 0.08)',
                      borderRadius: 12,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      marginBottom: 14,
                    }}
                  >
                    <FontAwesome6 name="eye-slash" size={12} color="#9895B8" />
                    <Text style={{ color: '#9895B8', fontSize: 12 }}>
                      已开启隐私保护，隐藏原梦境正文
                    </Text>
                  </View>
                )}

                {/* Interpretation Excerpt */}
                <View style={{ marginBottom: 16 }}>
                  <Text
                    style={{
                      color: interpreter.accent_color,
                      fontSize: 12,
                      fontWeight: '600',
                      marginBottom: 6,
                    }}
                  >
                    解读摘记
                  </Text>
                  <Text style={{ color: '#F1EFFA', fontSize: 13.5, lineHeight: 22 }}>
                    {cleanedInterpretation || '暂无解读内容，完成一次解梦后即可生成精选分享卡。'}
                  </Text>
                </View>

                {/* Footer quote */}
                <View
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: 'rgba(196, 181, 253, 0.14)',
                    paddingTop: 12,
                    flexDirection: 'row',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <Text
                    style={{
                      color: '#9895B8',
                      fontSize: 11,
                      fontStyle: 'italic',
                      flex: 1,
                      paddingRight: 8,
                    }}
                    numberOfLines={1}
                  >
                    {`「${interpreter.tagline}」`}
                  </Text>
                  <Text style={{ color: '#C4B5FD', fontSize: 11, fontWeight: '600' }}>
                    Dream Discover
                  </Text>
                </View>
              </LinearGradient>
            </View>

            {/* Privacy Toggle */}
            <TouchableOpacity
              onPress={() => setHideDreamContent((prev) => !prev)}
              accessibilityRole="switch"
              accessibilityState={{ checked: hideDreamContent }}
              accessibilityLabel="隐藏原梦境正文"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: '#1B2145',
                borderRadius: 16,
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.16)',
                paddingHorizontal: 14,
                paddingVertical: 12,
                minHeight: 48,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <FontAwesome6
                  name={hideDreamContent ? 'eye-slash' : 'eye'}
                  size={14}
                  color={hideDreamContent ? '#C4B5FD' : '#9895B8'}
                />
                <Text style={{ color: '#F1EFFA', fontSize: 14, fontWeight: '500' }}>
                  隐藏原梦境内容（隐私保护）
                </Text>
              </View>
              <View
                style={{
                  width: 44,
                  height: 24,
                  borderRadius: 12,
                  backgroundColor: hideDreamContent ? '#7C3AED' : '#2C335E',
                  justifyContent: 'center',
                  paddingHorizontal: 3,
                  alignItems: hideDreamContent ? 'flex-end' : 'flex-start',
                }}
              >
                <View
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 9,
                    backgroundColor: '#FFFFFF',
                  }}
                />
              </View>
            </TouchableOpacity>

            {/* Action Button */}
            <TouchableOpacity
              onPress={handleShareCopy}
              accessibilityRole="button"
              accessibilityLabel="复制分享文案"
              style={{
                minHeight: 48,
                borderRadius: 16,
                backgroundColor: '#7C3AED',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              <FontAwesome6
                name={Platform.OS === 'web' ? 'copy' : 'share-nodes'}
                size={15}
                color="#FFFFFF"
              />
              <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '600' }}>
                {Platform.OS === 'web' ? '复制精选分享文案' : '分享 / 复制梦境卡'}
              </Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
