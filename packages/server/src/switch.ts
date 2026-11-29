import { type HistoryItem, reduceHistory, type SwitchStrategy } from '@benjamim/core';

const MAX_TEXT = 2000;
const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)} […]` : text);

/**
 * Plain-text transcript of the last `maxTurns` user turns: messages plus a
 * one-line summary of each tool call. Tool outputs are left out on purpose.
 */
export function transcript(
  items: HistoryItem[],
  currentAgentId: string,
  label: (agentId: string) => string,
  maxTurns = 10,
): string {
  const state = reduceHistory('replay', currentAgentId, items);
  // The agent that answered first: the `from` of the first switch, else the current one.
  const firstSwitch = items.find((i) => i.kind === 'agent_switched');
  let agentId = firstSwitch?.kind === 'agent_switched' ? firstSwitch.from : currentAgentId;
  const lines: string[][] = [];
  let current: string[] | null = null;
  for (const item of state.items) {
    switch (item.type) {
      case 'user':
        current = [`User: ${clip(item.text)}`];
        lines.push(current);
        break;
      case 'assistant':
        current?.push(`Assistant (${label(agentId)}): ${clip(item.text)}`);
        break;
      case 'tool':
        current?.push(`[tool: ${item.title} — ${item.status}]`);
        break;
      case 'agent_switched':
        agentId = item.to;
        current?.push(`[switched from ${label(item.from)} to ${label(item.to)}]`);
        break;
      default:
        break;
    }
  }
  return lines
    .slice(-maxTurns)
    .map((turn) => turn.join('\n'))
    .join('\n\n');
}

export const SUMMARY_PROMPT =
  'Summarize our conversation so far in at most 15 short bullet points so that another assistant can ' +
  'continue it: goals, decisions, files involved and open questions. Do not use tools. Reply with the ' +
  'summary only.';

export function contextPrompt(
  strategy: Exclude<SwitchStrategy, 'fresh'>,
  fromLabel: string,
  body: string,
): string {
  const what =
    strategy === 'replay'
      ? 'a transcript of the last turns'
      : 'a summary written by that assistant';
  return [
    '<previous-conversation-context>',
    `This conversation started with another coding assistant (${fromLabel}). Below is ${what}.`,
    'You do NOT have that assistant’s internal state (files it read, commands it ran) — only this text.',
    '',
    body || '(no previous messages)',
    '</previous-conversation-context>',
    '',
    'Reply only with a one-line acknowledgement that you received the context, then wait for the next message.',
  ].join('\n');
}
