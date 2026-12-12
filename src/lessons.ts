// Self-improvement memory. After a run each agent may keep one lesson: a reusable rule about how it argues
// or what it checks. A person overruling a gate recommendation also becomes a lesson. Lessons are loaded
// into the agent's prompt in later debates. They live beside the run cache, never inside the .agent.md
// profile, so a person can read, forget or promote them.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, type MemberConfig } from "./config.ts";
import { similarity } from "./ledger.ts";

export interface Lesson {
  text: string;
  /** What taught it: the agent's own retro, or a person at the Ready to build gate. */
  source: "retro" | "gate";
  task: string;
  at: string;
  /** How many runs taught the same thing; repeated lessons are kept longer. */
  seen: number;
}

export const MAX_LESSONS = 6;
const DUPLICATE = 0.5;

export class LessonBook {
  constructor(readonly dir = join(ROOT, ".roundtable", "lessons")) {}

  /** Built-in and locally designed agents are keyed by name; repo agents by their cached profile path, so squads don't share notes. */
  static key(m: Pick<MemberConfig, "agent" | "profile">): string {
    const k = m.profile && !m.profile.startsWith(".roundtable/local/") ? m.profile.replace(/^\.roundtable\/repos\//, "").replace(/\.agent\.md$/, "") : m.agent;
    return k.replace(/[^A-Za-z0-9_.-]+/g, "__");
  }

  private path(m: Pick<MemberConfig, "agent" | "profile">): string {
    return join(this.dir, `${LessonBook.key(m)}.json`);
  }

  load(m: Pick<MemberConfig, "agent" | "profile">): Lesson[] {
    const p = this.path(m);
    if (!existsSync(p)) return [];
    try {
      return JSON.parse(readFileSync(p, "utf8")) as Lesson[];
    } catch {
      return [];
    }
  }

  /** Writes to a temp file and renames it into place, so a reader never sees half a file. */
  private save(m: Pick<MemberConfig, "agent" | "profile">, lessons: Lesson[]): void {
    mkdirSync(this.dir, { recursive: true });
    const p = this.path(m);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(lessons, null, 2)}\n`);
    renameSync(tmp, p);
  }

  /**
   * Read-modify-write of one agent's lesson file. The file is re-read right before the change and the
   * whole step is synchronous, so it can't interleave with another table's write in this process: two
   * tables ending together queue up instead of overwriting each other's lessons.
   */
  private update<T>(m: Pick<MemberConfig, "agent" | "profile">, change: (lessons: Lesson[]) => T): T {
    const lessons = this.load(m);
    const out = change(lessons);
    this.save(m, lessons);
    return out;
  }

  /**
   * Adds a lesson. A near-duplicate refreshes the existing one instead (and counts as seen again).
   * When full, the least-confirmed, oldest lesson makes room; gate lessons from people go last.
   */
  add(m: Pick<MemberConfig, "agent" | "profile">, lesson: Omit<Lesson, "at" | "seen">): { lesson: Lesson; merged: boolean } {
    return this.update(m, (lessons) => {
      const at = new Date().toISOString();
      const dup = lessons.find((l) => similarity(l.text, lesson.text) >= DUPLICATE);
      if (dup) {
        Object.assign(dup, { text: lesson.text, task: lesson.task, at, seen: dup.seen + 1, source: dup.source === "gate" ? "gate" : lesson.source });
        return { lesson: dup, merged: true };
      }
      const added: Lesson = { ...lesson, at, seen: 1 };
      lessons.push(added);
      while (lessons.length > MAX_LESSONS) {
        const weight = (l: Lesson) => l.seen + (l.source === "gate" ? 2 : 0);
        const drop = lessons.slice(0, -1).reduce((a, b) => (weight(b) < weight(a) ? b : a));
        lessons.splice(lessons.indexOf(drop), 1);
      }
      return { lesson: added, merged: false };
    });
  }

  /** Forgets one lesson (1-based) or all of them. Returns how many were removed. */
  forget(m: Pick<MemberConfig, "agent" | "profile">, n?: number): number {
    return this.update(m, (lessons) => {
      if (n === undefined) return lessons.splice(0).length;
      if (n < 1 || n > lessons.length) return 0;
      lessons.splice(n - 1, 1);
      return 1;
    });
  }

  /** The prompt section an agent starts with. Empty when it has nothing learned yet. */
  prompt(m: Pick<MemberConfig, "agent" | "profile">): string {
    const lessons = this.load(m);
    if (!lessons.length) return "";
    return `\n\n# What you learned in earlier debates\nYour own notes from past runs. Apply them when they fit; the evidence in this task still comes first.\n${lessons
      .map((l) => `- ${l.text}${l.source === "gate" ? " (a person taught you this at the Ready to build gate)" : ""}`)
      .join("\n")}`;
  }
}
