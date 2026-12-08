import { lazy, Suspense, useState } from 'react';
import { Boxes, FileClock, Loader2, NotebookPen, Palette, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiModal, UiTabs } from '@/components/ui';
import { useProjectStore } from '@/stores/projectStore';
import { canvasNavigationFacade } from '../application/canvasNavigationFacade';
import { applyMaterialToSelectedCanvasNode, applyCharacterToProject, applyToolboxTemplateToProject, reuseCanvasHistoryInProject } from '@/features/library/application/projectLibraryActions';
import type { MaterialEntry } from '@/features/library/materials/materials';
import { useWorkbenchStore } from '@/features/workbench/store/workbenchStore';
import { requestHistoryNavigation, requestStudioPageNavigation } from '@/features/studio/studioNavigation';
import { insertCharacterCards } from '@/features/characters/application/characterCanvasActions';

// Load only the selected library: Markdown, vault tools and other editors are not canvas boot dependencies.
const Characters = lazy(() => import('@/features/characters/ui/CharacterLibraryPage').then(module => ({ default: module.CharacterLibraryPage })));
const Materials = lazy(() => import('@/features/library/ui/MaterialLibraryPage').then(module => ({ default: module.MaterialLibraryPage })));
const Toolbox = lazy(() => import('@/features/library/ui/ToolboxPage').then(module => ({ default: module.ToolboxPage })));
const History = lazy(() => import('@/features/library/ui/GenerationHistoryPage').then(module => ({ default: module.GenerationHistoryPage })));
const Knowledge = lazy(() => import('@/features/knowledge/ui/KnowledgeLibraryPage').then(module => ({ default: module.KnowledgeLibraryPage })));

export type CanvasLibraryTab = 'materials' | 'characters' | 'toolbox' | 'history' | 'knowledge';

export function CanvasLibraryDialog({ initialTab, onClose }: { initialTab: CanvasLibraryTab; onClose(): void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<CanvasLibraryTab>(initialTab);
  const project = () => {
    const id = useProjectStore.getState().currentProjectId;
    if (!id) throw new Error(t('rework.generationHistory.sourceMissing'));
    return id;
  };
  const focus = async (ids: string[]) => { await canvasNavigationFacade.focusNodeIds(ids, { select: true, padding: 0.3 }); };
  const applyMaterial = async (entry: MaterialEntry) => {
    await applyMaterialToSelectedCanvasNode(entry);
  };
  return <UiModal isOpen title={t('rework.libraryHub.title')} onClose={onClose} widthClassName="w-[min(1080px,calc(100vw-1.5rem))]">
    <UiTabs value={tab} onChange={setTab} aria-label={t('rework.libraryHub.title')} className="max-w-full overflow-x-auto" options={[
      { value: 'materials', label: t('rework.materialLibrary.title'), icon: <Palette className="h-4 w-4" /> },
      { value: 'characters', label: t('characters.title'), icon: <Users className="h-4 w-4" /> },
      { value: 'toolbox', label: t('rework.toolbox.title'), icon: <Boxes className="h-4 w-4" /> },
      { value: 'history', label: t('rework.generationHistory.title'), icon: <FileClock className="h-4 w-4" /> },
      { value: 'knowledge', label: t('rework.knowledge.title'), icon: <NotebookPen className="h-4 w-4" /> },
    ]} />
    <div className="mt-4 h-[min(68vh,740px)] min-h-48"><Suspense fallback={<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-text-muted"><Loader2 className="h-4 w-4 animate-spin" />{t('common.loading')}</div>}>
      {tab === 'characters' ? <Characters compact onApply={async character => { await focus(await applyCharacterToProject(character, project())); }} onInsertCard={async character => { await insertCharacterCards([{ characterId: character.id }]); }} />
        : tab === 'materials' ? <Materials compact onUse={applyMaterial} />
          : tab === 'toolbox' ? <Toolbox compact onUse={async template => { await focus(await applyToolboxTemplateToProject(template, project())); }} />
            : tab === 'knowledge' ? <Knowledge />
              : <History compact onJump={source => { requestHistoryNavigation(source); onClose(); }} onReuse={async draft => {
                if (draft.surface === 'canvas') await focus(await reuseCanvasHistoryInProject(draft, project()));
                else { await useWorkbenchStore.getState().initialize(); useWorkbenchStore.getState().setDraft(draft.draft); requestStudioPageNavigation('workbench'); onClose(); }
              }} />}
    </Suspense></div>
  </UiModal>;
}
