export interface Line {
  ts: string;
  nick: string;
  text: string;
  kind: "agent" | "mediator" | "human" | "system";
  /** Who the line answers, when it was addressed to someone ("QABot: ..."). */
  to?: string;
}

const stripFormatting = (s: string) => s.replace(/\x03\d{0,2}(,\d{1,2})?|[\x02\x0f\x16\x1d\x1f]/g, "");

/** Shared record of everything said in the channel; each agent reads what is new since its last turn. */
export class Transcript {
  readonly lines: Line[] = [];
  private readonly cursors = new Map<string, number>();
  private readonly listeners: ((l: Line) => void)[] = [];

  add(nick: string, text: string, kind: Line["kind"], to?: string): Line {
    const line: Line = { ts: new Date().toISOString(), nick, text: stripFormatting(text), kind, ...(to ? { to } : {}) };
    this.lines.push(line);
    for (const fn of this.listeners) fn(line);
    return line;
  }

  onLine(fn: (l: Line) => void): void {
    this.listeners.push(fn);
  }

  /** Lines added since `nick` last read, excluding its own. Advances the cursor. */
  since(nick: string): Line[] {
    const start = this.cursors.get(nick) ?? 0;
    this.cursors.set(nick, this.lines.length);
    return this.lines.slice(start).filter((l) => l.nick !== nick);
  }

  static render(lines: Line[]): string {
    if (lines.length === 0) return "(nothing new)";
    return lines.map((l) => `<${l.nick}${l.kind === "human" ? " (human)" : ""}> ${l.text}`).join("\n");
  }
}
