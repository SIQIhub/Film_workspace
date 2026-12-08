import { useState } from 'react';
import { Blocks } from 'lucide-react';

import { CanvasAgentSkillLibraryModal } from '@/features/skills/ui/CanvasAgentSkillLibraryModal';
import { noNodeSkillSelection, useNodeSkillSelections } from '../application/nodeSkillRunner';

export function NodeExecutionSkillPicker({ nodeId }: { nodeId: string }) {
  const selectedIds = useNodeSkillSelections((state) => state[nodeId] ?? noNodeSkillSelection);
  return <ExecutionSkillPicker selectedIds={selectedIds} onChange={(ids) => useNodeSkillSelections.setState({ [nodeId]: ids })} />;
}

export function ExecutionSkillPicker({ selectedIds, onChange, purpose = '生成', disabled }: {
  selectedIds: readonly string[];
  onChange: (ids: string[]) => void;
  purpose?: '生成' | '润色';
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        title={`为本次${purpose}选择技能`}
        disabled={disabled}
        onClick={(event) => { event.stopPropagation(); setOpen(true); }}
        className="nodrag nopan inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] text-text-muted hover:bg-white/10"
      >
        <Blocks className="size-3.5" />
        {selectedIds.length ? `已选技能 ${selectedIds.length}` : '选择本次技能'}
      </button>
      {open ? (
        <CanvasAgentSkillLibraryModal
          open
          nodeRunPurpose={purpose}
          selectedSkillIds={selectedIds}
          onClose={() => setOpen(false)}
          onClearSelection={() => onChange([])}
          onToggleSkill={(id) => onChange(
            selectedIds.includes(id) ? selectedIds.filter((selected) => selected !== id) : [...selectedIds, id],
          )}
        />
      ) : null}
    </>
  );
}
