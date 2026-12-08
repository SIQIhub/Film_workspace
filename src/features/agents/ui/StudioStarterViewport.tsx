import { useState, type ReactNode } from 'react';
import {
  Aperture,
  BookOpen,
  Camera,
  Clapperboard,
  FolderKanban,
  Globe2,
  Layers,
  Orbit,
  RefreshCw,
  Scissors,
  Sparkles,
  Users,
  Video,
  WandSparkles,
  X,
} from 'lucide-react';
import {
  getCycledStarterPrompts,
  getPrimaryStartersForScope,
  type AgentWorkbenchScope,
  type StudioComposerModeId,
  type StudioStarterIconKind,
  type StudioStarterMode,
} from '../domain/studioAssistantModel';

export interface StarterIntentSelection {
  readonly prompt: string;
  readonly starterId?: StudioStarterMode['id'];
  readonly starterLabel?: string;
  readonly composerModeId?: StudioComposerModeId;
  readonly skillHint?: string;
}

function StarterIcon({ kind }: { kind: StudioStarterIconKind }) {
  switch (kind) {
    case 'scissors':
      return <Scissors className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'folder-sparkles':
      return <FolderKanban className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'film-sparkles':
      return <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'layers-scissors':
      return <Layers className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'frame-sparkles':
      return <WandSparkles className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'camera':
      return <Camera className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'users':
      return <Users className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'orbit':
      return <Orbit className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'aperture':
      return <Aperture className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'video':
      return <Video className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'book':
      return <BookOpen className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'globe':
      return <Globe2 className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
    case 'clapperboard':
      return <Clapperboard className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />;
  }
}

export function FourPointStarIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z" />
    </svg>
  );
}

export interface StudioStarterViewportProps {
  readonly scope?: AgentWorkbenchScope;
  readonly starters?: readonly StudioStarterMode[];
  readonly subtitle?: string;
  readonly actionSlot?: ReactNode;
  readonly showCycledPrompts?: boolean;
  readonly extraScopeChips?: ReadonlyArray<{ key: string; label: string; onClick: () => void }>;
  readonly onSelectIntent: (selection: StarterIntentSelection) => void;
  readonly onActiveStarterModeChange?: (mode: StudioStarterMode | null) => void;
}

export function StudioStarterViewport({
  scope = 'clip',
  starters,
  subtitle,
  actionSlot,
  showCycledPrompts,
  extraScopeChips,
  onSelectIntent,
  onActiveStarterModeChange,
}: StudioStarterViewportProps) {
  const primaryStarters = starters ?? getPrimaryStartersForScope(scope);
  const allowCycledPrompts = showCycledPrompts ?? (scope === 'canvas' || scope === 'home' || scope === 'clip');
  const [activeModeId, setActiveModeId] = useState<StudioStarterMode['id'] | null>(null);
  const [cycleIndex, setCycleIndex] = useState(0);

  const activeMode = primaryStarters.find((item) => item.id === activeModeId) ?? null;
  const cycledPrompts = getCycledStarterPrompts(cycleIndex);

  const selectStarterMode = (mode: StudioStarterMode) => {
    setActiveModeId(mode.id);
    onActiveStarterModeChange?.(mode);
  };

  const dismissStarterMode = () => {
    setActiveModeId(null);
    onActiveStarterModeChange?.(null);
  };

  const groupLabel =
    scope === 'stage' ? '3D 舞台快捷任务' : scope === 'home' ? '创作策划快捷任务' : scope === 'canvas' ? '画布助手快捷任务' : '剪辑助手快捷任务';

  return (
    <section
      className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-2 py-5"
      data-testid="studio-starter-viewport"
      data-scope={scope}
    >
      <div className="flex flex-col items-start gap-2">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#00c1cd]/14 text-[#00c1cd] shadow-[inset_0_0_0_1px_rgba(0,193,205,0.28)]">
            <FourPointStarIcon className="h-4 w-4" />
          </span>
          <h3 className="text-[16px] font-semibold tracking-tight text-text-dark">
            今天想创作些什么？
          </h3>
        </div>
        {subtitle ? (
          <p className="pl-[42px] text-xs leading-5 text-text-muted">{subtitle}</p>
        ) : null}
        {actionSlot ? <div className="pl-[42px] pt-1">{actionSlot}</div> : null}
      </div>

      {activeMode ? (
        <div className="flex flex-col gap-2.5" data-testid="studio-active-submode">
          <div className="flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-[#00c1cd] bg-[#00c1cd]/10 px-3 py-1 text-xs font-medium text-[#00c1cd]"
              data-testid="active-submode-pill"
            >
              <FourPointStarIcon className="h-3 w-3" />
              <span>{activeMode.label}</span>
              <button
                type="button"
                aria-label={`退出${activeMode.label}子模式`}
                title={`退出${activeMode.label}`}
                className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-[#00c1cd]/20"
                onClick={dismissStarterMode}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          </div>

          <div className="flex flex-col gap-2" role="list" aria-label={`${activeMode.label}推荐指令`}>
            {activeMode.subIntents.map((subIntent) => (
              <button
                key={subIntent.id}
                type="button"
                role="listitem"
                className="group flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-elevated/80 px-3.5 py-2.5 text-left text-xs text-text-dark transition-colors hover:border-[#00c1cd]/55 hover:bg-[#00c1cd]/[0.07]"
                onClick={() =>
                  onSelectIntent({
                    prompt: subIntent.prompt,
                    starterId: activeMode.id,
                    starterLabel: activeMode.label,
                    composerModeId: activeMode.composerModeId,
                    skillHint: subIntent.skillHint ?? activeMode.skillHint,
                  })
                }
              >
                <span className="min-w-0 flex-1 leading-5">{subIntent.label}</span>
                <span className="shrink-0 text-[11px] text-[#00c1cd] opacity-70 transition-opacity group-hover:opacity-100">
                  填入 ↗
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label={groupLabel}>
            {primaryStarters.map((starter) => (
              <button
                key={starter.id}
                type="button"
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-elevated/80 px-3 py-1.5 text-xs font-medium text-text-dark transition-colors hover:border-[#00c1cd]/60 hover:bg-[#00c1cd]/10"
                onClick={() => selectStarterMode(starter)}
              >
                <StarterIcon kind={starter.icon} />
                <span>{starter.label}</span>
              </button>
            ))}
          </div>

          {allowCycledPrompts ? (
            <>
              <div className="flex flex-col gap-1.5 pt-1">
                {cycledPrompts.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="flex w-full items-center gap-2 rounded-xl border border-[var(--line)] bg-surface/70 px-3 py-2 text-left text-xs text-text-muted transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--hover)] hover:text-text-dark"
                    onClick={() =>
                      onSelectIntent({
                        prompt: item.prompt,
                        skillHint: item.skillHint,
                      })
                    }
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-start pt-0.5">
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] text-text-muted transition-colors hover:bg-[var(--hover)] hover:text-text-dark"
                  onClick={() => setCycleIndex((current) => current + 1)}
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>换一换</span>
                </button>
              </div>
            </>
          ) : null}

          {extraScopeChips && extraScopeChips.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {extraScopeChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className="agent-suggestion flex-1 min-w-[140px]"
                  onClick={chip.onClick}
                >
                  <Sparkles size={15} />
                  <span>{chip.label}</span>
                </button>
              ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
