// Bounded tool-calling loop shared by both Level 3 agents (3A filing, 3B review).
//
// No framework: the loop is ~100 lines and every iteration is visible in the
// returned tool_calls log, which the API responses surface to the UI.
//
// Bounds:
// - at most `maxSteps` model round trips; then ONE final call with tools
//   disabled, so the agent always ends with an answer, never a runaway loop
// - a tool that throws or returns malformed arguments is reported back to the
//   model as an error result — failures are recovered, not fatal
// - tool results are truncated before they re-enter the model's context

import { chat } from "./model-client.js";

const MAX_STEPS_DEFAULT = 8;
const RESULT_TRUNCATE_CHARS = 2400; // what the model sees again
const LOG_SUMMARY_CHARS = 400; // what the visible log shows

export class LoopBudgetError extends Error {
  constructor(message) {
    super(message);
    this.name = "LoopBudgetError";
  }
}

function summarize(value, limit) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > limit ? `${text.slice(0, limit)}…(${text.length} chars)` : text;
}

/**
 * Run a bounded agent loop.
 * @param {object} args
 *   system: system prompt string
 *   messages: conversation so far ([{role:'user'|'assistant', content}])
 *   tools: [{ name, description, parameters, handler(args) -> any }] — the
 *     OpenAI function schema is derived from name/description/parameters
 *   context: object shared with tool handlers (agents keep state here)
 *   maxSteps: model round trips with tools enabled (default 8)
 * @returns {{ message: string, toolCalls: array, usage: object }}
 */
export async function runAgentLoop({ system, messages, tools = [], context = {}, maxSteps = MAX_STEPS_DEFAULT, chatFn = chat }) {
  const toolLog = [];
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const byName = new Map(tools.map((t) => [t.name, t]));
  const wireTools = tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));

  const convo = [{ role: "system", content: system }, ...messages];

  const addUsage = (u) => {
    if (!u) return;
    usage.prompt_tokens += u.prompt_tokens ?? 0;
    usage.completion_tokens += u.completion_tokens ?? 0;
    usage.total_tokens += u.total_tokens ?? 0;
  };

  let emptyNudged = false;
  let step = 0;
  while (step < maxSteps) {
    step += 1;
    const { message, usage: callUsage } = await chatFn({
      messages: convo,
      tools: wireTools.length ? wireTools : undefined,
    });
    addUsage(callUsage);

    const calls = message.tool_calls ?? [];
    if (!calls.length) {
      const content = typeof message.content === "string" ? message.content.trim() : "";
      if (!content && !emptyNudged) {
        // The model produced nothing usable (a reasoning model can spend its
        // whole token budget thinking). Nudge once instead of returning "".
        emptyNudged = true;
        convo.push({
          role: "user",
          content: "Continue: give your reply now, as text addressed to the human.",
        });
        step -= 1; // the nudge must not consume the tool budget
        continue;
      }
      return { message: content, toolCalls: toolLog, usage };
    }

    convo.push({ role: "assistant", content: message.content ?? "", tool_calls: calls });

    for (const call of calls) {
      const name = call.function?.name;
      const tool = byName.get(name);
      let args;
      let result;
      let ok = true;
      const startedAt = Date.now();
      if (!tool) {
        ok = false;
        result = { error: `Unknown tool "${name}". Available tools: ${[...byName.keys()].join(", ")}.` };
      } else {
        try {
          args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
          result = await tool.handler(args, context);
        } catch (err) {
          ok = false;
          result = { error: err.message ?? String(err) };
        }
      }
      toolLog.push({
        step,
        tool: name ?? "(unnamed)",
        arguments: args ?? null,
        ok,
        result: summarize(result, LOG_SUMMARY_CHARS),
        ms: Date.now() - startedAt,
      });
      convo.push({
        role: "tool",
        tool_call_id: call.id,
        content: summarize(result, RESULT_TRUNCATE_CHARS),
      });
    }
  }

  // Budget exhausted: one last call with no tools, so the agent must answer
  // with what it has instead of looping forever.
  const final = await chatFn({
    messages: [
      ...convo,
      {
        role: "user",
        content:
          "Tool budget exhausted. Give your final answer now using only what you already learned from the tools. Do not attempt further tool calls.",
      },
    ],
  });
  addUsage(final.usage);
  return {
    message:
      (typeof final.message.content === "string" ? final.message.content.trim() : "") ||
      "I couldn't finish within my tool budget. Please try again or contact support.",
    toolCalls: toolLog,
    usage,
  };
}
