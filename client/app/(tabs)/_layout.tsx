import React from 'react';
import { Tabs } from 'expo-router';
import { Platform, View, Text, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import FontAwesome6 from '@expo/vector-icons/FontAwesome6';

const TAB_ITEMS: Record<
  string,
  { label: string; icon: 'moon' | 'microphone' | 'user' }
> = {
  index: { label: '梦境', icon: 'moon' },
  record: { label: '录梦', icon: 'microphone' },
  profile: { label: '我的', icon: 'user' },
};

function NocturnalTabBar({ state, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const bottomPad = Platform.OS === 'web' ? 6 : Math.max(insets.bottom, 6);

  return (
    <View
      style={{
        backgroundColor: '#0C1026',
        borderTopWidth: 1,
        borderTopColor: 'rgba(196, 181, 253, 0.16)',
        paddingBottom: bottomPad,
        paddingTop: 6,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          width: '100%',
          maxWidth: 520,
          alignSelf: 'center',
          paddingHorizontal: 12,
        }}
      >
        {state.routes.map((route, index) => {
          const item = TAB_ITEMS[route.name];
          if (!item) return null;
          const isFocused = state.index === index;

          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!isFocused && !event.defaultPrevented) {
              navigation.navigate(route.name, route.params);
            }
          };

          const onLongPress = () => {
            navigation.emit({
              type: 'tabLongPress',
              target: route.key,
            });
          };

          return (
            <TouchableOpacity
              key={route.key}
              onPress={onPress}
              onLongPress={onLongPress}
              accessibilityRole="tab"
              accessibilityState={{ selected: isFocused }}
              accessibilityLabel={item.label}
              style={{
                flex: 1,
                minHeight: 46,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 14,
                backgroundColor: isFocused ? 'rgba(124, 58, 237, 0.16)' : 'transparent',
                paddingVertical: 4,
                gap: 3,
              }}
            >
              <FontAwesome6
                name={item.icon}
                size={18}
                color={isFocused ? '#C4B5FD' : '#9895B8'}
              />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: isFocused ? '700' : '500',
                  color: isFocused ? '#EDE9FE' : '#9895B8',
                }}
              >
                {item.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

export default function TabLayout() {
  return (
    <Tabs
      tabBar={(props) => <NocturnalTabBar {...props} />}
      screenOptions={{
        headerShown: false,
      }}
    >
      <Tabs.Screen name="index" options={{ title: '梦境' }} />
      <Tabs.Screen name="record" options={{ title: '录梦' }} />
      <Tabs.Screen name="profile" options={{ title: '我的' }} />
    </Tabs>
  );
}
