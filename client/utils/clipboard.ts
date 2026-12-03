import { Platform, Share } from 'react-native';

/**
 * 跨平台复制到剪贴板（Web 使用 Clipboard API + execCommand 降级，Native 使用系统 Share 菜单）
 */
export async function copyOrShareText(
  text: string,
  title?: string
): Promise<{ ok: boolean; method: 'clipboard' | 'share' }> {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined') {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return { ok: true, method: 'clipboard' };
      }
    } catch {
      // fall through to textarea fallback
    }

    if (typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', 'true');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (copied) return { ok: true, method: 'clipboard' };
      } catch {
        // fall through
      }
    }
    return { ok: false, method: 'clipboard' };
  }

  try {
    await Share.share({ message: text, title });
    return { ok: true, method: 'share' };
  } catch {
    return { ok: false, method: 'share' };
  }
}

/**
 * 导出文本文件（Web 触发浏览器文件下载，Native 唤起系统分享面板）
 */
export async function exportTextFile(
  content: string,
  filename: string,
  mimeType: string
): Promise<{ ok: boolean; method: 'download' | 'share' }> {
  if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { ok: true, method: 'download' };
    } catch {
      return { ok: false, method: 'download' };
    }
  }

  try {
    await Share.share({ message: content, title: filename });
    return { ok: true, method: 'share' };
  } catch {
    return { ok: false, method: 'share' };
  }
}
