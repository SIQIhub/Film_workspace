import i18n from '@/i18n';
import { useTranslation } from 'react-i18next';
import messages from './siqi-messages.json';

i18n.addResourceBundle('zh', 'siqi', messages.zh, true, false);
i18n.addResourceBundle('en', 'siqi', messages.en, true, false);

export function useSiqiTranslation() {
  return useTranslation('siqi');
}

export function translate(key: string) {
  return i18n.t(key, { ns: 'siqi' });
}
