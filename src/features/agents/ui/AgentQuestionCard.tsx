import { useMemo, useState } from 'react';
import { Check, ChevronRight, MessageCircleQuestion } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiInput } from '@/components/ui';
import {
  answerAgentUserInput,
  readAgentUserInputAnswer,
  validateAgentUserAnswers,
  type AgentQuestionBinding,
  type AgentUserInputRequest,
} from '@/features/canvas/agent/application/agentUserInput';
import type { AgentApprovalCardStatus } from './AgentApprovalCard';

function resolveAnswerLabels(request: AgentUserInputRequest, answers: Record<string, string>): string[] {
  return request.questions.flatMap((question) => {
    const value = answers[question.id]?.trim();
    if (!value) return [];
    const option = question.options.find((entry) => entry.value === value);
    return [`${question.title}：${option?.label ?? value}`];
  });
}

/**
 * Compact clarification control for the turn workbench (W5).
 * Pending: chip options + short actions. Settled: one-line step, expandable.
 */
export function AgentQuestionCard({
  request,
  binding,
  status,
  disabled,
  expiresAt,
  onDecide,
}: {
  request: AgentUserInputRequest;
  binding: AgentQuestionBinding;
  status: AgentApprovalCardStatus;
  disabled: boolean;
  expiresAt: number;
  onDecide: (approve: boolean) => void;
}) {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState<Record<string, string>>(
    () => readAgentUserInputAnswer(binding, request) ?? {},
  );
  const [custom, setCustom] = useState<Record<string, boolean>>(() => Object.fromEntries(
    request.questions.map((question) => [
      question.id,
      Boolean(answers[question.id] && !question.options.some((option) => option.value === answers[question.id])),
    ]),
  ));
  const [showCustom, setShowCustom] = useState<Record<string, boolean>>(() => ({ ...custom }));
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const pending = status === 'pending' && Date.now() < expiresAt;
  const statusKey = pending
    ? 'canvasAgent.question.title'
    : status === 'approved' || status === 'approving'
      ? (status === 'approving' ? 'canvasAgent.question.continuing' : 'canvasAgent.question.answered')
      : status === 'rejected' || status === 'rejecting'
        ? 'canvasAgent.question.cancelled'
        : 'canvasAgent.question.expired';
  const visibleQuestions = useMemo(() => request.questions.slice(0, 4), [request.questions]);
  const answerLabels = useMemo(() => resolveAnswerLabels({ questions: visibleQuestions }, answers), [visibleQuestions, answers]);
  let complete = false;
  try {
    validateAgentUserAnswers({ questions: visibleQuestions }, answers);
    complete = true;
  } catch {
    /* Keep Continue disabled until every answer is present. */
  }

  const submit = (nextAnswers = answers) => {
    if (disabled || !pending) return;
    try {
      answerAgentUserInput(binding, { questions: visibleQuestions }, nextAnswers);
      onDecide(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('canvasAgent.question.invalid'));
    }
  };

  const applyRecommended = () => {
    if (disabled || !pending) return;
    const recommended: Record<string, string> = { ...answers };
    for (const question of visibleQuestions) {
      if (recommended[question.id]?.trim()) continue;
      const preferred =
        question.options.find((option) => /推荐|默认|首选|建议/u.test(option.label)) ??
        question.options[0];
      if (preferred) recommended[question.id] = preferred.value;
    }
    setCustom((previous) => {
      const next = { ...previous };
      for (const question of visibleQuestions) next[question.id] = false;
      return next;
    });
    setShowCustom((previous) => {
      const next = { ...previous };
      for (const question of visibleQuestions) next[question.id] = false;
      return next;
    });
    setAnswers(recommended);
    submit(recommended);
  };

  const canRecommend = visibleQuestions.some((question) => question.options.length > 0);

  if (!pending && !expanded) {
    return (
      <div className="agent-feed-enter min-w-0" data-testid="agent-question-collapsed">
        <button type="button" className="agent-activity" data-agent-tone="other" aria-expanded="false" onClick={() => setExpanded(true)}>
          <span className="agent-activity-glyph" aria-hidden="true"><MessageCircleQuestion className="h-3 w-3" /></span>
          <span className="agent-activity-title">已确认创作方向</span>
          <span className="agent-activity-summary truncate">
            {answerLabels.length ? answerLabels.join(' · ') : t(statusKey)}
          </span>
          <ChevronRight className="agent-activity-chevron" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <article
      className="agent-question-compact agent-feed-enter"
      data-tone={pending ? 'attention' : undefined}
      aria-label={t('canvasAgent.question.title')}
    >
      {!pending ? (
        <header className="mb-1.5 flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-[11px] text-text-muted">{t(statusKey)}</p>
          <button type="button" className="text-[11px] text-text-subtle hover:text-text" onClick={() => setExpanded(false)}>
            {t('common.collapse', { defaultValue: '收起' })}
          </button>
        </header>
      ) : null}

      {visibleQuestions.map((question, index) => (
        <fieldset key={question.id} className={`${index > 0 ? 'mt-2' : ''} min-w-0`} disabled={!pending || disabled}>
          <legend className="mb-1 text-[12.5px] font-medium leading-5 text-text">
            {visibleQuestions.length > 1 ? `${index + 1}. ` : ''}{question.title}
          </legend>
          <div className="flex flex-wrap gap-1.5">
            {question.options.map((option) => {
              const selected = !custom[question.id] && answers[question.id] === option.value;
              return (
                <label
                  key={option.value}
                  title={option.description || option.label}
                  className={`agent-question-chip ${selected ? 'is-selected' : ''}`}
                >
                  <input
                    type="radio"
                    className="sr-only"
                    name={`${binding.runId}-${binding.callId}-${question.id}`}
                    value={option.value}
                    checked={selected}
                    onChange={() => {
                      setCustom((previous) => ({ ...previous, [question.id]: false }));
                      setShowCustom((previous) => ({ ...previous, [question.id]: false }));
                      setAnswers((previous) => ({ ...previous, [question.id]: option.value }));
                    }}
                  />
                  <span className="truncate">{option.label}</span>
                  {selected ? <Check className="h-3 w-3 shrink-0" aria-hidden="true" /> : null}
                </label>
              );
            })}
            {question.allowCustom ? (
              <button
                type="button"
                className={`agent-question-chip ${showCustom[question.id] || custom[question.id] ? 'is-selected' : ''}`}
                disabled={!pending || disabled}
                onClick={() => setShowCustom((previous) => ({ ...previous, [question.id]: true }))}
              >
                {t('canvasAgent.question.custom')}
              </button>
            ) : null}
          </div>
          {question.allowCustom && (showCustom[question.id] || custom[question.id]) ? (
            <UiInput
              className="mt-1.5 h-8 w-full text-xs"
              maxLength={4000}
              aria-label={t('canvasAgent.question.custom')}
              value={custom[question.id] || !question.options.length ? answers[question.id] ?? '' : ''}
              onChange={(event) => {
                setCustom((previous) => ({ ...previous, [question.id]: true }));
                setAnswers((previous) => ({ ...previous, [question.id]: event.target.value }));
              }}
            />
          ) : null}
        </fieldset>
      ))}

      {error ? <p role="alert" className="mt-1.5 text-xs text-danger">{error}</p> : null}

      {pending ? (
        <div className="mt-2 flex flex-wrap justify-end gap-1.5">
          <UiButton variant="secondary" size="sm" className="min-h-8 px-2.5 text-xs" disabled={disabled} onClick={() => onDecide(false)}>
            {t('canvasAgent.question.cancel')}
          </UiButton>
          {canRecommend ? (
            <UiButton
              variant="secondary"
              size="sm"
              className="min-h-8 border-[#00c1cd]/45 px-2.5 text-xs text-[#00c1cd]"
              disabled={disabled}
              onClick={applyRecommended}
            >
              按推荐方案开始
            </UiButton>
          ) : null}
          <UiButton variant="primary" size="sm" className="min-h-8 px-2.5 text-xs" disabled={disabled || !complete} onClick={() => submit()}>
            {t('canvasAgent.question.continue')}
          </UiButton>
        </div>
      ) : null}
    </article>
  );
}
