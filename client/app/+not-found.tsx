import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';
import { Screen } from '@/components/Screen';
import { PageContainer } from '@/components/PageContainer';
import { useSafeRouter } from '@/hooks/useSafeRouter';

export default function NotFoundScreen() {
  const router = useSafeRouter();

  return (
    <Screen backgroundColor="#0A0D1F">
      <PageContainer maxWidth={480} fill style={{ justifyContent: 'center', alignItems: 'center', paddingHorizontal: 28 }}>
        <View
          style={{
            width: 84,
            height: 84,
            borderRadius: 42,
            backgroundColor: 'rgba(124, 58, 237, 0.18)',
            borderWidth: 1,
            borderColor: 'rgba(196, 181, 253, 0.28)',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 20,
          }}
        >
          <FontAwesome6 name="cloud-moon" size={34} color="#C4B5FD" />
        </View>

        <Text style={{ color: '#F1EFFA', fontSize: 22, fontWeight: '800', marginBottom: 8 }}>
          这片梦境尚未被点亮
        </Text>
        <Text
          style={{
            color: '#9895B8',
            fontSize: 14,
            lineHeight: 22,
            textAlign: 'center',
            marginBottom: 28,
          }}
        >
          你访问的页面不存在或已被星海隐去，返回梦境首页继续探索吧。
        </Text>

        <TouchableOpacity
          onPress={() => router.replace('/')}
          accessibilityRole="button"
          accessibilityLabel="返回梦境首页"
          style={{
            minHeight: 48,
            paddingHorizontal: 28,
            borderRadius: 16,
            backgroundColor: '#7C3AED',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <FontAwesome6 name="moon" size={14} color="#FFFFFF" />
          <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '600' }}>返回首页</Text>
        </TouchableOpacity>
      </PageContainer>
    </Screen>
  );
}
