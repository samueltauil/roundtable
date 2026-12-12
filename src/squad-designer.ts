import { CopilotClient, defineTool, approveAll } from "@microsoft/copilot-sdk";
import type { Config } from "./config.ts";
import { ROOT, loadAgent, loadConfig, loadSkill } from "./config.ts";
import { clamp, systemPrompt } from "./agent.ts";
import type { ChannelBot } from "./irc/bot.ts";
import { fmt } from "./irc/bot.ts";
import { agentName, createAgent, listAgents, saveSquad, squadName, type AgentSpec, type SquadMemberSpec } from "./squads.ts";
import { LOCAL_DIR } from "./local-squads.ts";
import { join } from "node:path";

export interface DesignedMember {
  nick: string;
  role: string;
  veto: boolean;
  duty?: "edge-cases" | "readiness";
  goal: string;
  /** Squad-specific behavior for a reused agent. */
  brief?: string;
  isNew: boolean;
}

export interface SquadDesign {
  request: string;
  requestedBy: string;
  members: DesignedMember[];
  label?: string;
  description?: string;
  squad?: string;
  error?: string;
}

type Duty = "edge-cases" | "readiness" | "none";

/**
 * MediatorBot designs a squad from a plain-language request with a Copilot session. New members become
 * ordinary .agent.md profiles (written only when the squad is saved), so the squad is reusable everywhere.
 */
export async function designSquad(
  client: CopilotClient,
  cfg: Config,
  bot: ChannelBot,
  request: string,
  requestedBy: string,
  onUpdate: (d: SquadDesign) => void,
): Promise<SquadDesign> {
  const profile = loadAgent(cfg.mediator.agent);
  const existing = listAgents();
  const design: SquadDesign = { request, requestedBy, members: [] };
  const pending = new Map<string, { spec?: AgentSpec; member: SquadMemberSpec }>();
  const update = () => onUpdate({ ...design, members: [...design.members] });
  const say = (text: string) => void bot.say(text);
  const dutyOf = (d?: Duty) => (d === "edge-cases" || d === "readiness" ? d : undefined);
  const taken = (nick: string) => design.members.some((m) => m.nick.toLowerCase() === nick.toLowerCase());
  const announce = (m: DesignedMember) =>
    say(
      `${fmt.green("+")} ${fmt.bold(m.nick)}, ${m.role}${m.veto ? ` ${fmt.red("(veto)")}` : ""}${m.duty ? fmt.grey(` [${m.duty}]`) : ""}${m.isNew ? ` ${fmt.blue("new")}` : ""}: ${m.goal}`,
    );

  const session = await client.createSession({
    clientName: "roundtable",
    model: profile.model ?? cfg.model ?? undefined,
    workingDirectory: ROOT,
    systemMessage: systemPrompt(cfg.mediator.nick, "moderator", profile.body, loadSkill("squad-design"), "(you are designing a new squad)") as never,
    tools: {
      availableTools: ["custom:*"],
      definitions: [
        defineTool("reuse", {
          description: "Add an existing agent to the squad.",
          parameters: {
            type: "object",
            properties: {
              agent: { type: "string", enum: existing.map((a) => a.agent) },
              veto: { type: "boolean" },
              duty: { type: "string", enum: ["edge-cases", "readiness", "none"] },
              brief: { type: "string", description: "Behavior the person asked for in this role that the existing profile lacks, in their words. Empty if none." },
            },
            required: ["agent", "veto"],
          },
          skipPermission: true,
          handler: ({ agent, veto, duty, brief }: { agent: string; veto: boolean; duty?: Duty; brief?: string }) => {
            const a = existing.find((x) => x.agent === agent);
            if (!a) return `REJECTED: unknown agent ${agent}`;
            if (taken(a.nick)) return `REJECTED: ${a.nick} is already in the squad`;
            if (design.members.length >= 7) return "REJECTED: the squad is full (7)";
            const b = brief?.trim() ? clamp(brief, 300) : undefined;
            const m: DesignedMember = { nick: a.nick, role: a.role, veto, duty: dutyOf(duty), goal: b ?? (a.description.replace(/^[^,]+, the [^.]+\.\s*/, "") || a.role), brief: b, isNew: false };
            design.members.push(m);
            pending.set(a.nick, { member: { agent: a.agent, veto, duty: m.duty, brief: b } });
            announce(m);
            update();
            return "OK";
          },
        }),
        defineTool("create_member", {
          description: "Create a new agent persona and add it to the squad.",
          parameters: {
            type: "object",
            properties: {
              nick: { type: "string", description: "CamelCase, ends in Bot, for example DataBot" },
              role: { type: "string" },
              goal: { type: "string" },
              personality: { type: "string" },
              priorities: { type: "array", items: { type: "string" } },
              argue: { type: "array", items: { type: "string" }, description: "How this member argues: concrete behaviors" },
              failure_mode: { type: "string" },
              opening: { type: "string" },
              veto: { type: "boolean" },
              duty: { type: "string", enum: ["edge-cases", "readiness", "none"] },
            },
            required: ["nick", "role", "goal", "personality", "priorities", "argue", "opening", "veto"],
          },
          skipPermission: true,
          handler: (a: { nick: string; role: string; goal: string; personality: string; priorities: string[]; argue: string[]; failure_mode?: string; opening: string; veto: boolean; duty?: Duty }) => {
            const nick = String(a.nick ?? "").trim();
            if (!/^[A-Z][A-Za-z0-9]{1,15}$/.test(nick)) return "REJECTED: nick must be CamelCase letters and digits, for example DataBot";
            if (taken(nick)) return `REJECTED: ${nick} is already in the squad`;
            if (existing.some((x) => x.nick.toLowerCase() === nick.toLowerCase() || x.agent === agentName(nick)))
              return `REJECTED: ${nick} already exists; use reuse with agent ${existing.find((x) => x.nick.toLowerCase() === nick.toLowerCase())?.agent ?? agentName(nick)}`;
            if (design.members.length >= 7) return "REJECTED: the squad is full (7)";
            const spec: AgentSpec = {
              nick,
              role: clamp(a.role, 60),
              goal: clamp(a.goal, 240),
              personality: a.personality,
              priorities: a.priorities,
              argue: a.argue,
              failureMode: a.failure_mode,
              opening: a.opening,
              veto: a.veto,
            };
            const m: DesignedMember = { nick, role: spec.role.toLowerCase(), veto: a.veto, duty: dutyOf(a.duty), goal: spec.goal, isNew: true };
            design.members.push(m);
            pending.set(nick, { spec, member: { agent: agentName(nick), veto: a.veto, duty: m.duty } });
            announce(m);
            update();
            return "OK";
          },
        }),
        defineTool("save_squad", {
          description: "Save the squad once every member is added. Call once, last.",
          parameters: { type: "object", properties: { label: { type: "string" }, description: { type: "string" } }, required: ["label", "description"] },
          skipPermission: true,
          isTerminal: true,
          handler: ({ label, description }: { label: string; description: string }) => {
            if (design.members.length < 2) return "REJECTED: add at least 2 members first";
            design.label = clamp(label, 40);
            design.description = clamp(description, 240);
            return "OK";
          },
        }),
      ],
    },
    permissions: { onRequest: approveAll },
  });

  const prompt = [
    `${requestedBy} asked in the channel: "${request}"`,
    `Existing agents you can reuse:\n${existing.map((a) => `- ${a.agent}: ${a.nick}, ${a.role}${a.veto ? " (usually holds a veto)" : ""}`).join("\n")}`,
    "Design the squad: call reuse or create_member once per member, then save_squad.",
  ].join("\n\n");

  try {
    await session.sendAndWait({ prompt }, cfg.debate.turnTimeoutSeconds * 1000);
  } finally {
    await session.disconnect().catch(() => undefined);
  }

  if (design.members.length < 2) {
    design.error = "Copilot did not add enough members";
    update();
    return design;
  }
  // Each duty goes to one member; fix up whatever the model produced.
  for (const duty of ["edge-cases", "readiness"] as const) {
    const holders = design.members.filter((m) => m.duty === duty);
    for (const extra of holders.slice(1)) extra.duty = undefined;
  }
  design.label ??= `Squad for ${request.slice(0, 24)}`;
  try {
    let name = squadName(design.label) || "custom";
    if (name in loadConfig().squads) name = `${name}-${Date.now().toString(36).slice(-4)}`;
    for (const m of design.members) {
      const p = pending.get(m.nick)!;
      p.member.duty = m.duty;
      if (p.spec) createAgent(p.spec, join(LOCAL_DIR, name, "agents"));
    }
    design.squad = saveSquad(name, design.label, design.description, design.members.map((m) => pending.get(m.nick)!.member), { request, requestedBy });
  } catch (err) {
    design.error = (err as Error).message;
  }
  update();
  return design;
}
