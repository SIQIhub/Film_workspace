const OPEN_SKILL_CENTER_EVENT = 'storyboard:open-skill-center';

export interface OpenSkillCenterEventDetail {
  /** Optional skill id to focus in the detail drawer. */
  skillId?: string;
}

export function openSkillCenterDialog(detail: OpenSkillCenterEventDetail = {}): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(new CustomEvent<OpenSkillCenterEventDetail>(OPEN_SKILL_CENTER_EVENT, { detail }));
}

export function subscribeOpenSkillCenterDialog(
  callback: (detail: OpenSkillCenterEventDetail) => void,
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<OpenSkillCenterEventDetail>;
    callback(customEvent.detail ?? {});
  };
  window.addEventListener(OPEN_SKILL_CENTER_EVENT, handler as EventListener);
  return () => {
    window.removeEventListener(OPEN_SKILL_CENTER_EVENT, handler as EventListener);
  };
}