import { CopilotClient, defineTool, approveAll } from "@microsoft/copilot-sdk";
import type { Config } from "./config.ts";
import { ROOT, loadAgent, loadSkill } from "./config.ts";
import { clamp, systemPrompt } from "./agent.ts";
import type { ChannelBot } from "./irc/bot.ts";
import { fmt } from "./irc/bot.ts";
import type { Ledger } from "./ledger.ts";
import type { Transcript } from "./transcript.ts";

export interface Assignment {
  item: string;
  title: string;
  owner: string;
  firstStep: string;
}

/**
 * MediatorBot is a hybrid: the phase engine (code) decides outcomes; this LLM session only
 * narrates the decision and assigns accepted items to owners.
 */
export async function mediate(
  client: CopilotClient,
  cfg: Config,
  bot: ChannelBot,
  ledger: Ledger,
  transcript: Transcript,
  roster: string,
  taskTitle: string,
  onUpdate: (assignments: Assignment[], summary: string) => void = () => undefined,
): Promise<{ assignments: Assignment[]; summary: string }> {
  const profile = loadAgent(cfg.mediator.agent);
  const nicks = cfg.team.map((m) => m.nick);
  const assignments: Assignment[] = [];
  let summary = "";
  const post = (text: string) => {
    transcript.add(bot.baseNick, text, "mediator");
    void bot.say(text);
    onUpdate(assignments, summary);
  };

  const session = await client.createSession({
    clientName: "roundtable",
    model: profile.model ?? cfg.model ?? undefined,
    workingDirectory: ROOT,
    systemMessage: systemPrompt(cfg.mediator.nick, "moderator", profile.body, loadSkill("consensus"), roster) as never,
    tools: {
      availableTools: ["custom:*"],
      definitions: [
        defineTool("assign", {
          description: "Assign one accepted ledger item to an owner with a concrete first step.",
          parameters: {
            type: "object",
            properties: {
              item: { type: "string" },
              owner: { type: "string", enum: nicks },
              first_step: { type: "string", description: "One sentence starting with a verb" },
            },
            required: ["item", "owner", "first_step"],
          },
          skipPermission: true,
          handler: ({ item, owner, first_step }: { item: string; owner: string; first_step: string }) => {
            const it = ledger.items.get(String(item).toUpperCase());
            if (!it || it.status !== "accepted") return `REJECTED: ${item} is not an accepted item`;
            if (!nicks.includes(owner)) return `REJECTED: unknown owner ${owner}`;
            if (assignments.some((a) => a.item === it.id)) return `REJECTED: ${it.id} is already assigned`;
            const a = { item: it.id, title: it.title, owner, firstStep: clamp(first_step, 200) };
            assignments.push(a);
            post(`${fmt.bold(a.item)} "${a.title}" ${fmt.grey("->")} ${fmt.bold(owner)}: ${a.firstStep}`);
            return "OK";
          },
        }),
        defineTool("decide", {
          description: "Post the final decision summary (at most 3 sentences). Call once, after all assignments.",
          parameters: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
          skipPermission: true,
          isTerminal: true,
          handler: ({ summary: s }: { summary: string }) => {
            summary = clamp(s, 500);
            post(`${fmt.bold("Decision:")} ${summary}`);
            return "OK";
          },
        }),
      ],
    },
    permissions: { onRequest: approveAll },
  });

  const accepted = ledger.byStatus("accepted");
  const prompt = [
    `Task: ${taskTitle}`,
    `Final ledger (outcomes are final):\n${ledger.snapshot()}`,
    `Minds changed during the debate: ${ledger.mindsChanged}`,
    `Debate transcript:\n${transcript.lines
      .filter((l) => l.kind !== "system")
      .slice(-80)
      .map((l) => `<${l.nick}> ${l.text}`)
      .join("\n")}`,
    accepted.length
      ? `Assign each accepted item (${accepted.map((i) => i.id).join(", ")}) exactly once with assign, then call decide.`
      : "Nothing was accepted. Call decide to explain why and what the squad should do next.",
  ].join("\n\n");

  try {
    await session.sendAndWait({ prompt }, cfg.debate.turnTimeoutSeconds * 1000);
  } finally {
    await session.disconnect().catch(() => undefined);
  }

  // Deterministic fallback so every accepted item always has an owner.
  for (const it of accepted) {
    if (assignments.some((a) => a.item === it.id)) continue;
    const a = { item: it.id, title: it.title, owner: it.proposer, firstStep: `Draft the acceptance criteria for "${it.title}".` };
    assignments.push(a);
    post(`${fmt.bold(a.item)} "${a.title}" ${fmt.grey("->")} ${fmt.bold(a.owner)}: ${a.firstStep}`);
  }
  if (!summary) {
    summary = `MVP: ${accepted.map((i) => i.title).join(", ") || "nothing yet"}.`;
    post(`${fmt.bold("Decision:")} ${summary}`);
  }
  await bot.drain();
  return { assignments, summary };
}
