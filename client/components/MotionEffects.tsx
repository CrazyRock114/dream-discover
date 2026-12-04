import React, { useEffect, useState } from 'react';
import { View, Animated, Platform } from 'react-native';

/**
 * 呼吸动效骨架卡片（首页加载态）
 */
export function PulsingSkeletonCard() {
  const [pulse] = useState(() => new Animated.Value(0.45));
  const useNativeDriver = Platform.OS !== 'web';

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.9, duration: 850, useNativeDriver }),
        Animated.timing(pulse, { toValue: 0.45, duration: 850, useNativeDriver }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, useNativeDriver]);

  return (
    <Animated.View
      style={{
        opacity: pulse,
        backgroundColor: '#141935',
        borderRadius: 22,
        borderWidth: 1,
        borderColor: 'rgba(196, 181, 253, 0.14)',
        padding: 18,
        marginBottom: 12,
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 12 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ width: 72, height: 12, borderRadius: 6, backgroundColor: '#252C54' }} />
          <View style={{ width: 46, height: 12, borderRadius: 6, backgroundColor: '#252C54' }} />
        </View>
        <View style={{ width: 58, height: 18, borderRadius: 9, backgroundColor: '#252C54' }} />
      </View>
      <View style={{ width: '96%', height: 13, borderRadius: 6, backgroundColor: '#252C54', marginBottom: 8 }} />
      <View style={{ width: '78%', height: 13, borderRadius: 6, backgroundColor: '#252C54', marginBottom: 14 }} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ width: 52, height: 18, borderRadius: 9, backgroundColor: '#1E2549' }} />
        <View style={{ width: 64, height: 18, borderRadius: 9, backgroundColor: '#1E2549' }} />
      </View>
    </Animated.View>
  );
}

/**
 * 三点交错跳动动画（解梦师思考态）
 */
export function ThinkingDots({ color = '#A78BFA' }: { color?: string }) {
  const [dots] = useState(() => [
    new Animated.Value(0.35),
    new Animated.Value(0.35),
    new Animated.Value(0.35),
  ]);
  const useNativeDriver = Platform.OS !== 'web';

  useEffect(() => {
    const loops = dots.map((val, idx) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(idx * 160),
          Animated.timing(val, { toValue: 1, duration: 360, useNativeDriver }),
          Animated.timing(val, { toValue: 0.35, duration: 360, useNativeDriver }),
          Animated.delay(360 - idx * 160),
        ])
      )
    );
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [dots, useNativeDriver]);

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {dots.map((anim, i) => (
        <Animated.View
          key={i}
          style={{
            width: 7,
            height: 7,
            borderRadius: 4,
            backgroundColor: color,
            opacity: anim,
            transform: [
              {
                scale: anim.interpolate({
                  inputRange: [0.35, 1],
                  outputRange: [0.8, 1.2],
                }),
              },
            ],
          }}
        />
      ))}
    </View>
  );
}

/**
 * 录音动态声波条（全端生效，替代原生无效的 CSS animate-pulse）
 */
export function VoiceWaveBars({ color = '#FCA5A5' }: { color?: string }) {
  const [bars] = useState(() => [
    new Animated.Value(0.4),
    new Animated.Value(0.75),
    new Animated.Value(1),
    new Animated.Value(0.6),
    new Animated.Value(0.45),
  ]);
  const useNativeDriver = Platform.OS !== 'web';

  useEffect(() => {
    const loops = bars.map((bar, idx) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(idx * 90),
          Animated.timing(bar, { toValue: 1, duration: 280, useNativeDriver }),
          Animated.timing(bar, { toValue: 0.3, duration: 280, useNativeDriver }),
        ])
      )
    );
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [bars, useNativeDriver]);

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, height: 18 }}>
      {bars.map((bar, idx) => (
        <Animated.View
          key={idx}
          style={{
            width: 3,
            height: 16,
            borderRadius: 2,
            backgroundColor: color,
            transform: [{ scaleY: bar }],
          }}
        />
      ))}
    </View>
  );
}
