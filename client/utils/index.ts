import { Platform } from 'react-native';

const MIME_EXTENSION_MAP: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

export function inferAudioMeta(mimeType?: string, rawName?: string): { mimeType: string; fileName: string } {
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const extFromMime = MIME_EXTENSION_MAP[cleanMime];
  const hasKnownExt = rawName && /\.(?:webm|m4a|mp4|mp3|ogg|wav)$/i.test(rawName);

  if (extFromMime) {
    const fileName = hasKnownExt && rawName ? rawName : `recording.${extFromMime}`;
    return { mimeType: cleanMime, fileName };
  }

  if (hasKnownExt && rawName) {
    const ext = rawName.split('.').pop()?.toLowerCase() || 'm4a';
    const inferredMime =
      ext === 'webm'
        ? 'audio/webm'
        : ext === 'mp3'
          ? 'audio/mpeg'
          : ext === 'ogg'
            ? 'audio/ogg'
            : ext === 'wav'
              ? 'audio/wav'
              : 'audio/mp4';
    return { mimeType: inferredMime, fileName: rawName };
  }

  return {
    mimeType: cleanMime || 'audio/mp4',
    fileName: 'recording.m4a',
  };
}

/**
 * 创建跨平台兼容的文件对象，用于 FormData.append()
 * - Web 端根据真实 Blob.type 动态修正 MIME 与扩展名，返回 File 对象
 * - 移动端返回 { uri, type, name } 对象（RN fetch 自动处理）
 */
export async function createFormDataFile(
  fileUri: string,
  fileName: string,
  mimeType: string
): Promise<File | { uri: string; type: string; name: string }> {
  if (Platform.OS === 'web') {
    const response = await fetch(fileUri);
    const blob = await response.blob();
    const resolved = inferAudioMeta(blob.type || mimeType, fileName);
    return new File([blob], resolved.fileName, { type: resolved.mimeType });
  }
  const resolved = inferAudioMeta(mimeType, fileName);
  return { uri: fileUri, type: resolved.mimeType, name: resolved.fileName };
}
