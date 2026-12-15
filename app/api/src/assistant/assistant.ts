// "Ask the data": answers front-office questions with Claude tool use.
//
// Guardrails:
//  * The model can only call the read-only tools in tools.ts (no SQL, no writes).
//  * Every tool input is validated with zod before it touches the database.
//  * At most MAX_TOOL_ROUNDS rounds of tool calls per question.
//  * The response lists every tool call, so a user can see where each number came from.
import type Anthropic from '@anthropic-ai/sdk';
import type { Repository } from '../repository.js';
import { GENERAL_ACCESS, type Access } from '../repository.js';
import { TOOLS, toolSchemas, type ToolDef } from './tools.js';

export const MAX_TOOL_ROUNDS = 6;

const SYSTEM = `You are an assistant for a baseball operations front office.
Answer only from tool results. Do not use outside knowledge for statistics, and never guess a number.
If the data cannot answer the question, say so plainly and say what data would be needed.
Seasons, teams, and statistics come from published GOLD tables; the most recent season in the data is the latest one available.
Scouting reports are SYNTHETIC demonstration data: label them as synthetic whenever you mention them.
Be concise: lead with the answer, then the supporting numbers.`;

type MessagesClient = Pick<Anthropic['messages'], 'create'>;

export interface AssistantResult {
  answer: string;
  toolCalls: { name: string; input: unknown; ok: boolean }[];
}

export async function askAssistant(
  client: { messages: MessagesClient },
  model: string,
  repo: Repository,
  question: string,
  permitted: { tools: ToolDef[]; access: Access } = { tools: TOOLS, access: GENERAL_ACCESS },
): Promise<AssistantResult> {
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: question }];
  const toolCalls: AssistantResult['toolCalls'] = [];
  const tools = toolSchemas(permitted.tools);

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    const response = await client.messages.create({
      model,
      max_tokens: 1024,
      system: SYSTEM,
      tools: round < MAX_TOOL_ROUNDS ? tools : [], // final round: answer with what was gathered
      messages,
    });
    const uses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || uses.length === 0) {
      const answer = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      return { answer, toolCalls };
    }

    messages.push({ role: 'assistant', content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const use of uses) {
      const tool = permitted.tools.find((t) => t.name === use.name); // a tool not offered is refused
      const parsed = tool?.input.safeParse(use.input);
      if (!tool || !parsed?.success) {
        toolCalls.push({ name: use.name, input: use.input, ok: false });
        results.push({
          type: 'tool_result',
          tool_use_id: use.id,
          is_error: true,
          content: tool ? `Invalid input: ${parsed?.error?.issues.map((i) => i.message).join('; ')}` : 'Unknown tool',
        });
        continue;
      }
      try {
        const data = await tool.run(repo, parsed.data, permitted.access);
        toolCalls.push({ name: use.name, input: parsed.data, ok: true });
        results.push({ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify(data ?? null) });
      } catch {
        toolCalls.push({ name: use.name, input: parsed.data, ok: false });
        results.push({ type: 'tool_result', tool_use_id: use.id, is_error: true, content: 'Query failed' });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  return { answer: 'I could not complete that question within the tool-call limit.', toolCalls };
}
