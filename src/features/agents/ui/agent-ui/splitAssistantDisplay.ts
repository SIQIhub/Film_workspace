import { parseReplyProtocol } from '@/features/canvas/agent/domain/studioAgentProfiles';

const LEAKED_THINK_LINE =
  /^(?:the user\b|i (?:should|can|could|need|will|won't|want|won't)\b|let me\b|looking at\b|actually\b|wait[, ]|hmm\b|note:|tool policy\b|i'll\b|i am\b|i'm\b|since the image\b|i could also\b)/i;

const CLOSED_THINK_TAG = /<(?:think|thinking)\b[^>]*>([\s\S]*?)<\/(?:think|thinking)>/gi;
const UNCLOSED_THINK_TAG = /<(?:think|thinking)\b[^>]*>([\s\S]*)$/i;

function extractThinkTagBlocks(raw: string): { rest: string; thinkChunks: string[] } {
  const thinkChunks: string[] = [];
  let rest = raw.replace(CLOSED_THINK_TAG, (_match, inner: string) => {
    if (inner.trim()) thinkChunks.push(inner.trim());
    return '\n\n';
  });
  const unclosed = UNCLOSED_THINK_TAG.exec(rest);
  if (unclosed) {
    if (unclosed[1].trim()) thinkChunks.push(unclosed[1].trim());
    rest = rest.slice(0, unclosed.index);
  }
  return { rest, thinkChunks };
}

/**
 * Models sometimes emit `<think>...</think>` blocks or dump English scratchpad into the assistant answer.
 * Keep the user-facing answer in the bubble; fold `<think>` and leaked monologue into reasoning.
 * Also strips Studio `<reply>` hidden anti-inquiry token (blocking vs completed turns).
 */
export function partitionAssistantMessageContent(text: string): {
  answer: string;
  leakedReasoning?: string;
  isBlockingInquiry?: boolean;
} {
  if (!text) return { answer: text };
  const reply = parseReplyProtocol(text);
  const { rest, thinkChunks } = extractThinkTagBlocks(reply.visibleText);
  const trimmed = rest.trim();
  if (!trimmed) {
    if (thinkChunks.length) {
      return {
        answer: '',
        leakedReasoning: thinkChunks.join('\n\n'),
        ...(reply.isBlockingInquiry ? { isBlockingInquiry: true } : {}),
      };
    }
    return {
      answer: reply.hadReplyToken ? '' : text,
      ...(reply.isBlockingInquiry ? { isBlockingInquiry: true } : {}),
    };
  }

  const combineReasoning = (extra?: string): string | undefined => {
    const merged = [...thinkChunks, ...(extra ? [extra] : [])].filter(Boolean).join('\n\n');
    return merged || undefined;
  };

  const withReply = <T extends { answer: string; leakedReasoning?: string }>(
    value: T,
  ): T & { isBlockingInquiry?: boolean } => (
    reply.isBlockingInquiry ? { ...value, isBlockingInquiry: true } : value
  );

  const blocks = trimmed.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  if (blocks.length < 2) {
    const lines = trimmed.split('\n');
    const thinkStart = lines.findIndex((line) => LEAKED_THINK_LINE.test(line.trim()));
    if (thinkStart <= 0) {
      const leaked = combineReasoning();
      return withReply(leaked ? { answer: trimmed, leakedReasoning: leaked } : { answer: trimmed });
    }
    const answer = lines.slice(0, thinkStart).join('\n').trim();
    const leakedReasoning = lines.slice(thinkStart).join('\n').trim();
    if (!answer || !leakedReasoning) {
      const leaked = combineReasoning();
      return withReply(leaked ? { answer: trimmed, leakedReasoning: leaked } : { answer: trimmed });
    }
    return withReply({ answer, leakedReasoning: combineReasoning(leakedReasoning) });
  }

  const thinkStart = blocks.findIndex((block) => LEAKED_THINK_LINE.test(block));
  if (thinkStart <= 0) {
    // Scratchpad first: keep trailing non-think blocks as the answer when present.
    if (thinkStart === 0) {
      const answerStart = blocks.findIndex((block, index) => index > 0 && !LEAKED_THINK_LINE.test(block));
      if (answerStart > 0) {
        return withReply({
          answer: blocks.slice(answerStart).join('\n\n'),
          leakedReasoning: combineReasoning(blocks.slice(0, answerStart).join('\n\n')),
        });
      }
    }
    const leaked = combineReasoning();
    return withReply(leaked ? { answer: trimmed, leakedReasoning: leaked } : { answer: trimmed });
  }

  return withReply({
    answer: blocks.slice(0, thinkStart).join('\n\n'),
    leakedReasoning: combineReasoning(blocks.slice(thinkStart).join('\n\n')),
  });
}
