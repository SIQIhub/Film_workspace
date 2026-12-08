import { UiButton, UiModal } from "@/components/ui";
import { SkillsPage } from "./SkillsPage";

export function SkillCenterDialog({
  isOpen,
  onClose,
  initialSkillId,
}: {
  isOpen: boolean;
  onClose(): void;
  initialSkillId?: string;
}) {
  return (
    <UiModal
      isOpen={isOpen}
      title="技能中心"
      description="工作流默认使用内置专用技能。手动选择后，本次只使用所选技能。"
      onClose={onClose}
      widthClassName="w-[min(1280px,calc(100vw-1.5rem))]"
      footer={
        <UiButton variant="secondary" size="sm" onClick={onClose}>
          关闭
        </UiButton>
      }
    >
      <SkillsPage embedded initialSkillId={initialSkillId} />
    </UiModal>
  );
}
