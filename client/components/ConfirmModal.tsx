import React, { useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  Pressable,
  ActivityIndicator,
  Platform,
} from 'react-native';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { createElevationShadow } from '@/constants/dream';

export interface ConfirmModalProps {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 统一暗夜极光确认弹窗（全端一致，替代 Web 上无响应的 Alert.alert 与原生 window.confirm）
 */
export function ConfirmModal({
  visible,
  title,
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  destructive = false,
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  useEffect(() => {
    if (!visible || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, loading, onCancel]);

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!loading) onCancel();
      }}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: 'rgba(5, 7, 18, 0.72)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 20,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭弹窗"
          onPress={() => {
            if (!loading) onCancel();
          }}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        />

        <View
          accessibilityRole="alert"
          style={[
            {
              width: '100%',
              maxWidth: 400,
              backgroundColor: '#141935',
              borderRadius: 24,
              borderWidth: 1,
              borderColor: 'rgba(196, 181, 253, 0.2)',
              padding: 22,
            },
            createElevationShadow('rgba(0, 0, 0, 0.55)', 12, 32, 12),
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: 14,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: destructive
                  ? 'rgba(248, 113, 113, 0.16)'
                  : 'rgba(167, 139, 250, 0.16)',
              }}
            >
              <FontAwesome6
                name={destructive ? 'triangle-exclamation' : 'circle-info'}
                size={18}
                color={destructive ? '#FCA5A5' : '#C4B5FD'}
              />
            </View>
            <Text style={{ color: '#F1EFFA', fontSize: 17, fontWeight: '700', flex: 1 }}>
              {title}
            </Text>
          </View>

          <Text style={{ color: '#C5C2DC', fontSize: 14, lineHeight: 22, marginBottom: 22 }}>
            {message}
          </Text>

          <View style={{ flexDirection: 'row', gap: 12 }}>
            <TouchableOpacity
              onPress={onCancel}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={cancelLabel}
              style={{
                flex: 1,
                minHeight: 46,
                borderRadius: 14,
                backgroundColor: '#1B2145',
                borderWidth: 1,
                borderColor: 'rgba(196, 181, 253, 0.18)',
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: 14,
              }}
            >
              <Text style={{ color: '#D8D5EB', fontSize: 14, fontWeight: '600' }}>
                {cancelLabel}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={onConfirm}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={confirmLabel}
              style={{
                flex: 1,
                minHeight: 46,
                borderRadius: 14,
                backgroundColor: destructive ? '#DC2626' : '#7C3AED',
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: 14,
                opacity: loading ? 0.7 : 1,
              }}
            >
              {loading ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '600' }}>
                  {confirmLabel}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}
