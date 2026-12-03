import { ExpoConfig, ConfigContext } from 'expo/config';

const appName = process.env.APP_NAME || process.env.EXPO_PUBLIC_APP_NAME || '梦境录';
const projectId = process.env.APP_ID || process.env.EXPO_PUBLIC_APP_ID;
const slugAppName = projectId ? `app${projectId}` : 'dream-discover';

export default ({ config }: ConfigContext): ExpoConfig => {
  return {
    ...config,
    name: appName,
    slug: slugAppName,
    version: '2.0.0',
    orientation: 'portrait',
    icon: './assets/images/icon.png',
    scheme: 'dreamdiscover',
    userInterfaceStyle: 'dark',
    newArchEnabled: true,
    ios: {
      supportsTablet: true,
      bundleIdentifier: 'top.dreamdiscover.app',
    },
    android: {
      adaptiveIcon: {
        foregroundImage: './assets/images/adaptive-icon.png',
        backgroundColor: '#0A0D1F',
      },
      package: 'top.dreamdiscover.app',
    },
    web: {
      bundler: 'metro',
      output: 'single',
      favicon: './assets/images/favicon.png',
    },
    plugins: [
      process.env.EXPO_PUBLIC_BACKEND_BASE_URL
        ? [
            'expo-router',
            {
              origin: process.env.EXPO_PUBLIC_BACKEND_BASE_URL,
            },
          ]
        : 'expo-router',
      [
        'expo-splash-screen',
        {
          image: './assets/images/splash-icon.png',
          imageWidth: 200,
          resizeMode: 'contain',
          backgroundColor: '#0A0D1F',
        },
      ],
      [
        'expo-av',
        {
          microphonePermission: '允许梦境录访问您的麦克风，以便通过语音记录梦境与向解梦师提问。',
        },
      ],
      'expo-secure-store',
    ],
    experiments: {
      typedRoutes: true,
    },
  };
};
