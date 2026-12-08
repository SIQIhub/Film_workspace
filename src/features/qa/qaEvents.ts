import type { QaReport } from './domain/types';

const OPEN_QA_REPORT_EVENT = 'storyboard:open-qa-report';

export interface OpenQaReportEventDetail {
  report?: QaReport;
  /** Re-run inspect before opening (default true when report omitted). */
  inspect?: boolean;
  nodeIds?: string[];
}

export function openQaReportPanel(detail: OpenQaReportEventDetail = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenQaReportEventDetail>(OPEN_QA_REPORT_EVENT, { detail }));
}

export function subscribeOpenQaReportPanel(
  callback: (detail: OpenQaReportEventDetail) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<OpenQaReportEventDetail>;
    callback(customEvent.detail ?? {});
  };
  window.addEventListener(OPEN_QA_REPORT_EVENT, handler as EventListener);
  return () => window.removeEventListener(OPEN_QA_REPORT_EVENT, handler as EventListener);
}