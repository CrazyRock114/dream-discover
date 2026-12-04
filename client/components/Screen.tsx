import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, View, Keyboard, type ViewStyle } from 'react-native';
import { withUniwind, useCSSVariable } from 'uniwind';
import { useSafeAreaInsets, type Edge } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';

interface ScreenProps {
  children: React.ReactNode;
  /** 背景色，默认取设计令牌 --color-background (#0A0D1F) */
  backgroundColor?: string;
  /** 状态栏样式，夜幕暗色主题默认 'light' */
  statusBarStyle?: 'auto' | 'inverted' | 'light' | 'dark';
  /** 状态栏背景色 */
  statusBarColor?: string;
  /** 安全区避让边：默认 ['top', 'left', 'right', 'bottom'] */
  safeAreaEdges?: Edge[];
  /** 是否启用外层自带滚动容器（页面内已有 FlatList/ScrollView 时保持 false） */
  scroll?: boolean;
  /** 自定义容器样式 */
  style?: ViewStyle;
}

const RawScreen = ({
  children,
  backgroundColor,
  statusBarStyle = 'light',
  statusBarColor = 'transparent',
  safeAreaEdges = ['top', 'left', 'right', 'bottom'],
  scroll = false,
  style,
}: ScreenProps) => {
  const insets = useSafeAreaInsets();
  const tokenBackground = useCSSVariable('--color-background');
  const [keyboardShown, setKeyboardShown] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s1 = Keyboard.addListener(showEvent, () => setKeyboardShown(true));
    const s2 = Keyboard.addListener(hideEvent, () => setKeyboardShown(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  const resolvedBg =
    backgroundColor ||
    (typeof tokenBackground === 'string' && !tokenBackground.startsWith('var(')
      ? tokenBackground
      : '#0A0D1F');

  const hasTop = safeAreaEdges.includes('top');
  const hasBottom = safeAreaEdges.includes('bottom');
  const hasLeft = safeAreaEdges.includes('left');
  const hasRight = safeAreaEdges.includes('right');

  const bottomPadding = hasBottom ? (keyboardShown ? 0 : insets.bottom) : 0;

  const wrapperStyle: ViewStyle = {
    flex: 1,
    backgroundColor: resolvedBg,
    paddingTop: hasTop ? insets.top : 0,
    paddingLeft: hasLeft ? insets.left : 0,
    paddingRight: hasRight ? insets.right : 0,
    paddingBottom: scroll ? 0 : bottomPadding,
  };

  return (
    <View style={wrapperStyle}>
      <StatusBar style={statusBarStyle} backgroundColor={statusBarColor} translucent />

      {scroll ? (
        <KeyboardAwareScrollView
          style={[styles.innerContainer, style]}
          contentContainerStyle={{
            flexGrow: 1,
            paddingBottom: bottomPadding,
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          keyboardDismissMode="on-drag"
          enableOnAndroid
          extraHeight={100}
          {...(Platform.OS === 'ios' ? { contentInsetAdjustmentBehavior: 'never' as const } : {})}
        >
          {children}
        </KeyboardAwareScrollView>
      ) : (
        <View style={[styles.innerContainer, style]}>{children}</View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  innerContainer: {
    flex: 1,
    backgroundColor: 'transparent',
  },
});

export const Screen = withUniwind(RawScreen);
