import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface Task {
  title: string;
  body: string;
  source: { kind: "text" } | { kind: "issue"; repo: string; number: number; url: string };
}

/** Accepts `owner/repo#12` or `https://github.com/owner/repo/issues/12`. */
export function parseIssueRef(ref: string): { repo: string; number: number } | undefined {
  const s = ref.trim();
  const short = s.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (short) return { repo: short[1], number: Number(short[2]) };
  const url = s.match(/^https?:\/\/[^/]+\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/);
  if (url) return { repo: url[1], number: Number(url[2]) };
  return undefined;
}

export function textTask(text: string): Task {
  return { title: text.trim().slice(0, 200), body: "", source: { kind: "text" } };
}

/** Reads a real GitHub issue (title, body, recent comments) with the GitHub CLI. */
export async function issueTask(ref: string): Promise<Task> {
  const parsed = parseIssueRef(ref);
  if (!parsed) throw new Error(`not an issue reference: ${ref} (use owner/repo#123 or an issue URL)`);
  const { stdout } = await run(
    "gh",
    ["issue", "view", String(parsed.number), "--repo", parsed.repo, "--json", "title,body,url,labels,comments"],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const issue = JSON.parse(stdout) as {
    title: string;
    body: string;
    url: string;
    labels: { name: string }[];
    comments: { author: { login: string }; body: string }[];
  };
  const labels = issue.labels.map((l) => l.name).join(", ");
  const comments = issue.comments
    .slice(-5)
    .map((c) => `- ${c.author.login}: ${c.body.slice(0, 600)}`)
    .join("\n");
  const body = [
    issue.body?.slice(0, 4000) ?? "",
    labels ? `Labels: ${labels}` : "",
    comments ? `Recent comments:\n${comments}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { title: issue.title, body, source: { kind: "issue", repo: parsed.repo, number: parsed.number, url: issue.url } };
}

export async function commentOnIssue(task: Task, markdown: string): Promise<string> {
  if (task.source.kind !== "issue") throw new Error("this task did not come from a GitHub issue");
  const { stdout } = await run("gh", ["issue", "comment", String(task.source.number), "--repo", task.source.repo, "--body", markdown]);
  return stdout.trim();
}
