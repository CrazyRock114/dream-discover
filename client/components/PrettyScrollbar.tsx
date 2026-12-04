import { useEffect, type ReactNode } from 'react';
import { Platform } from 'react-native';

const STYLE_ID = 'dream-nocturnal-web-polish';

function WebOnlyPrettyScrollbar({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      let style = document.getElementById(STYLE_ID);
      if (!style) {
        style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
          html, body, #root {
            background-color: #0A0D1F;
            color: #F1EFFA;
            color-scheme: dark;
          }

          ::-webkit-scrollbar {
            width: 6px;
            height: 6px;
          }

          ::-webkit-scrollbar-track {
            background: transparent;
          }

          ::-webkit-scrollbar-thumb {
            background: rgba(167, 139, 250, 0.32);
            border-radius: 3px;
          }

          ::-webkit-scrollbar-thumb:hover {
            background: rgba(167, 139, 250, 0.55);
          }

          textarea {
            resize: none !important;
          }

          textarea:focus, input:focus {
            outline: none;
          }

          button:focus-visible,
          a:focus-visible,
          [role="button"]:focus-visible,
          [role="tab"]:focus-visible {
            outline: 2px solid #A78BFA !important;
            outline-offset: 2px !important;
          }
        `;
        document.head.appendChild(style);
      }

      return () => {
        const existingStyle = document.getElementById(STYLE_ID);
        if (existingStyle) {
          existingStyle.remove();
        }
      };
    }
  }, []);

  return <>{children}</>;
}

export { WebOnlyPrettyScrollbar };
