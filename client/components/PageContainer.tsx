import React from 'react';
import { View, type ViewStyle, type StyleProp } from 'react-native';

interface PageContainerProps {
  children: React.ReactNode;
  maxWidth?: number;
  fill?: boolean;
  style?: StyleProp<ViewStyle>;
  className?: string;
}

/**
 * 响应式居中内容容器：
 * - 移动端自然铺满视口宽度
 * - 平板与桌面 Web 居中限宽（默认 720px），避免卡片、表单和对话行宽过度拉伸
 */
export function PageContainer({
  children,
  maxWidth = 720,
  fill = false,
  style,
  className,
}: PageContainerProps) {
  return (
    <View
      className={className}
      style={[
        {
          width: '100%',
          maxWidth,
          alignSelf: 'center',
          ...(fill ? { flex: 1 } : {}),
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}
