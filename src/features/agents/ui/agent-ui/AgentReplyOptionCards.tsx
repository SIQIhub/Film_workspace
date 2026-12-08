import { ArrowRight } from 'lucide-react';
import type { SyntheticEvent } from 'react';
import type { AgentReplyOption } from '@/features/agents/domain/agentReplyOptions';

type AgentReplyOptionCardsProps = {
  options: readonly AgentReplyOption[];
  onSelect: (option: AgentReplyOption) => void;
  disabled?: boolean;
  label?: string;
};

const stop = (event: SyntheticEvent) => event.stopPropagation();

/** Clickable numbered reply option cards extracted from assistant markdown endings. */
export function AgentReplyOptionCards({
  options,
  onSelect,
  disabled = false,
  label = '推荐下一步',
}: AgentReplyOptionCardsProps) {
  return (
    <div className="agent-reply-options" role="group" aria-label={label} data-testid="agent-reply-option-cards">
      {options.map((option) => (
        <button
          key={`${option.marker}-${option.text}`}
          type="button"
          className="agent-reply-option"
          disabled={disabled}
          title={option.text}
          onMouseDown={stop}
          onPointerDown={stop}
          onClick={(event) => {
            stop(event);
            onSelect(option);
          }}
        >
          <span className="agent-reply-option-marker" aria-hidden="true">
            {option.marker}
          </span>
          <span className="agent-reply-option-copy">
            <span className="agent-reply-option-title">{option.title}</span>
            {option.detail ? <span className="agent-reply-option-detail">{option.detail}</span> : null}
          </span>
          <ArrowRight className="agent-reply-option-arrow" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
