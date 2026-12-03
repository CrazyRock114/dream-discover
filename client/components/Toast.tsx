import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
  type ReactNode,
} from 'react';
import { View, Text, Animated, TouchableOpacity, Platform, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { createElevationShadow } from '@/constants/dream';

export type ToastType = 'error' | 'success' | 'info';

export interface ToastPayload {
  id: number;
  message: string;
  type: ToastType;
  duration: number;
}

interface ToastContextValue {
  toast: ToastPayload | null;
  showToast: (message: string, type?: ToastType, duration?: number) => void;
  dismissToast: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const TOAST_STYLES: Record<
  ToastType,
  { bg: string; border: string; icon: 'circle-exclamation' | 'circle-check' | 'circle-info'; iconColor: string }
> = {
  error: {
    bg: '#3B1628',
    border: 'rgba(248, 113, 113, 0.55)',
    icon: 'circle-exclamation',
    iconColor: '#FCA5A5',
  },
  success: {
    bg: '#102C2A',
    border: 'rgba(52, 211, 153, 0.5)',
    icon: 'circle-check',
    iconColor: '#6EE7B7',
  },
  info: {
    bg: '#1E1D44',
    border: 'rgba(167, 139, 250, 0.55)',
    icon: 'circle-info',
    iconColor: '#C4B5FD',
  },
};

function ToastViewport({
  toast,
  onDismiss,
}: {
  toast: ToastPayload | null;
  onDismiss: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [opacity] = useState(() => new Animated.Value(0));
  const [translateY] = useState(() => new Animated.Value(-16));
  const useNativeDriver = Platform.OS !== 'web';
  const isDesktopWeb = Platform.OS === 'web' && width >= 768;

  const triggerDismiss = useCallback(() => {
    Animated.parallel([
      Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver }),
      Animated.timing(translateY, { toValue: -16, duration: 180, useNativeDriver }),
    ]).start(() => {
      onDismiss();
    });
  }, [opacity, translateY, useNativeDriver, onDismiss]);

  useEffect(() => {
    if (!toast) return;

    opacity.setValue(0);
    translateY.setValue(-16);

    Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver }),
      Animated.timing(translateY, { toValue: 0, duration: 200, useNativeDriver }),
    ]).start();

    const timer = setTimeout(() => {
      triggerDismiss();
    }, toast.duration);

    return () => {
      clearTimeout(timer);
    };
  }, [toast, opacity, translateY, useNativeDriver, triggerDismiss]);

  if (!toast) return null;

  const palette = TOAST_STYLES[toast.type];
  const topOffset = isDesktopWeb ? 20 : Platform.OS === 'web' ? 16 : Math.max(insets.top + 8, 16);

  return (
    <Animated.View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute',
        top: topOffset,
        left: isDesktopWeb ? undefined : 16,
        right: isDesktopWeb ? 24 : 16,
        zIndex: 9999,
        alignItems: isDesktopWeb ? 'flex-end' : 'center',
        pointerEvents: 'box-none',
        opacity,
        transform: [{ translateY }],
      }}
    >
      <View
        style={[
          {
            width: '100%',
            maxWidth: isDesktopWeb ? 380 : 420,
            backgroundColor: palette.bg,
            borderColor: palette.border,
            borderWidth: 1,
            borderRadius: 16,
            paddingLeft: 16,
            paddingRight: 8,
            paddingVertical: 12,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            pointerEvents: 'auto',
          },
          createElevationShadow('rgba(0, 0, 0, 0.45)', 8, 24, 8),
        ]}
      >
        <FontAwesome6 name={palette.icon} size={16} color={palette.iconColor} />
        <Text
          style={{
            color: '#F8F7FC',
            fontSize: 14,
            flex: 1,
            lineHeight: 20,
            fontWeight: '500',
          }}
        >
          {toast.message}
        </Text>
        <TouchableOpacity
          onPress={triggerDismiss}
          accessibilityRole="button"
          accessibilityLabel="关闭提示"
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <FontAwesome6 name="xmark" size={14} color="#E2DFF2" />
        </TouchableOpacity>
      </View>
    </Animated.View>
  );
}

/**
 * 应用级 ToastProvider：全局唯一 Toast 队列，彻底杜绝多 Tab 共享单例动画值互相打断的问题
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const seqRef = useRef(0);

  const showToast = useCallback(
    (message: string, type: ToastType = 'error', duration: number = 3200) => {
      if (!message.trim()) return;
      seqRef.current += 1;
      setToast({
        id: seqRef.current,
        message: message.trim(),
        type,
        duration,
      });
    },
    []
  );

  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({ toast, showToast, dismissToast }),
    [toast, showToast, dismissToast]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toast={toast} onDismiss={dismissToast} />
    </ToastContext.Provider>
  );
}

/**
 * 全局 Toast Hook（在无 Provider 的独立单元测试中自动回退到本地状态）
 */
export function useToast() {
  const ctx = useContext(ToastContext);
  const [localToast, setLocalToast] = useState<ToastPayload | null>(null);
  const localSeq = useRef(0);

  const localShow = useCallback(
    (message: string, type: ToastType = 'error', duration: number = 3200) => {
      localSeq.current += 1;
      setLocalToast({ id: localSeq.current, message, type, duration });
    },
    []
  );

  const localDismiss = useCallback(() => {
    setLocalToast(null);
  }, []);

  if (ctx) {
    return ctx;
  }

  return {
    toast: localToast,
    showToast: localShow,
    dismissToast: localDismiss,
  };
}

/**
 * 兼容旧引用：全局已由 ToastProvider 统一渲染，页面内不再重复挂载
 */
export function Toast(_props: {
  message?: string | null;
  type?: ToastType;
  duration?: number;
  onDismiss?: () => void;
}) {
  return null;
}
