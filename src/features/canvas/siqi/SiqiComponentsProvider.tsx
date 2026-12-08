import type { ReactNode } from 'react';
import { App, ConfigProvider, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import enUS from 'antd/locale/en_US';
import { useTranslation } from 'react-i18next';
import { useActiveTheme } from './siqi-theme';
import './siqi.css';

export function SiqiComponentsProvider({ children }: { children: ReactNode }) {
  const dark = useActiveTheme() === 'dark';
  const { i18n } = useTranslation();
  const floatingClassNames = { root: 'canvas-themed-surface' };
  const readCssHex = (varName: string, fallback: string) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
    const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    if (!raw) return fallback;
    const parts = raw.split(/\s+/).map(Number);
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      return `rgb(${parts[0]}, ${parts[1]}, ${parts[2]})`;
    }
    return raw;
  };
  const primaryColor = readCssHex('--accent-rgb', dark ? '#5c94ff' : '#3b7df0');
  const elevatedBg = readCssHex('--elevated-rgb', dark ? '#212127' : '#ffffff');
  const surfaceBg = readCssHex('--surface-rgb', dark ? '#1a1a1f' : '#ffffff');
  const textColor = readCssHex('--text-rgb', dark ? '#ececf1' : '#1a1a1f');
  return <ConfigProvider locale={i18n.language.startsWith('zh') ? zhCN : enUS}
    popover={{ classNames: floatingClassNames }} dropdown={{ classNames: floatingClassNames }}
    tooltip={{ classNames: floatingClassNames }} select={{ classNames: { popup: floatingClassNames } }}
    modal={{ classNames: floatingClassNames, styles: { container: { background: 'var(--canvas-node-menu-bg)' }, header: { background: 'var(--canvas-node-menu-bg)' } } }}
    theme={{
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: { fontFamily: 'var(--font-ui)', colorPrimary: primaryColor, colorBgElevated: elevatedBg,
      colorBgContainer: surfaceBg, colorBgSpotlight: elevatedBg,
      colorTextLightSolid: '#ffffff',
      colorText: textColor, borderRadius: 8, fontSize: 13, zIndexPopupBase: 14100 },
  }}><App className="contents canvas-themed-surface">{children}</App></ConfigProvider>;
}
