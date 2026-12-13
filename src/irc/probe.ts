import IRC from "irc-framework";

export interface ProbeTarget {
  host: string;
  port: number;
  tls: boolean;
  password?: string;
  sasl?: { account: string; password: string };
  channel?: string;
}

export interface ProbeStep {
  id: "connect" | "register" | "sasl" | "channel" | "prefixes";
  label: string;
  /** null: skipped because an earlier step failed or the step doesn't apply. */
  ok: boolean | null;
  detail: string;
}

export interface ProbeResult {
  ok: boolean;
  network?: string;
  ms: number;
  steps: ProbeStep[];
}

const IRC_ERRORS: Record<string, string> = {
  password_mismatch: "the server password was rejected",
  channel_is_full: "the channel is full",
  invite_only_channel: "the channel is invite only",
  banned_from_channel: "this connection is banned from the channel",
  bad_channel_key: "the channel needs a key",
  cannot_send_to_channel: "the channel doesn't accept messages from this connection",
};

/**
 * Tries a connection the way the bots would make it, with a throwaway nick, and reports each step:
 * the socket (and TLS), registration, the SASL login MediatorBot would use, joining the channel, and
 * whether the server has the halfop (%) prefix that marks veto seats. Always disconnects.
 */
export function probeIrc(t: ProbeTarget, timeoutMs = 12000): Promise<ProbeResult> {
  const started = Date.now();
  const steps: ProbeStep[] = [
    { id: "connect", label: t.tls ? "TLS connection" : "Connection", ok: null, detail: `${t.host}:${t.port}` },
    { id: "register", label: "Registration", ok: null, detail: "" },
    { id: "sasl", label: "SASL login (MediatorBot)", ok: null, detail: t.sasl ? t.sasl.account : "No account set: MediatorBot connects without one" },
    { id: "channel", label: "Join channel", ok: null, detail: t.channel ?? "" },
    { id: "prefixes", label: "Veto marks (%)", ok: null, detail: "" },
  ];
  const step = (id: ProbeStep["id"]) => steps.find((s) => s.id === id)!;
  const client = new IRC.Client();
  // Parts of irc-framework the bundled typings leave out.
  const raw = client as unknown as { network: { name?: string; supports(f: string): unknown }; connection?: { end?: () => void } };
  let network: string | undefined;

  return new Promise((resolve) => {
    let done = false;
    const finish = (reason?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (reason) {
        const open = steps.find((s) => s.ok === null && (s.id !== "sasl" || t.sasl));
        if (open) Object.assign(open, { ok: false, detail: reason });
      }
      try {
        client.quit("roundtable connection test");
      } catch {
        // already closed
      }
      setTimeout(() => raw.connection?.end?.(), 300);
      const ok = steps.every((s) => s.ok !== false) && step("register").ok === true;
      resolve({ ok, network, ms: Date.now() - started, steps });
    };
    const timer = setTimeout(() => finish(`no answer within ${Math.round(timeoutMs / 1000)} seconds`), timeoutMs);

    client.on("socket connected", () => Object.assign(step("connect"), { ok: true, detail: `${t.host}:${t.port}${t.tls ? ", certificate accepted" : ""}` }));
    client.on("socket close", (err?: Error) => {
      if (done) return;
      const msg = err?.message ?? "the server closed the connection";
      finish(step("connect").ok ? msg : `could not connect: ${msg}`);
    });
    client.on("irc error", (e: { error: string; channel?: string; reason?: string }) => {
      const why = IRC_ERRORS[e.error] ?? e.reason ?? e.error;
      if (e.error === "password_mismatch") return finish(why);
      if (e.channel && t.channel && e.channel.toLowerCase() === t.channel.toLowerCase()) {
        Object.assign(step("channel"), { ok: false, detail: `${t.channel}: ${why}` });
        afterChannel();
      }
    });
    client.on("loggedin", (e: { account?: string }) => Object.assign(step("sasl"), { ok: true, detail: `logged in as ${e.account ?? t.sasl?.account}` }));
    client.on("sasl failed", (e: { reason?: string; message?: string }) => Object.assign(step("sasl"), { ok: false, detail: `${t.sasl?.account}: ${e.message ?? e.reason ?? "rejected"}` }));

    const afterChannel = () => {
      const prefix = (raw.network.supports("PREFIX") || []) as { symbol: string; mode: string }[];
      const hasHalfop = prefix.some((p) => p.mode === "h");
      Object.assign(step("prefixes"), hasHalfop
        ? { ok: true, detail: `supported (${prefix.map((p) => p.symbol).join(" ")})` }
        : { ok: null, detail: `not supported (${prefix.map((p) => p.symbol).join(" ") || "no prefixes"}): veto seats show as + only` });
      finish();
    };

    client.on("registered", () => {
      network = raw.network.name || undefined;
      Object.assign(step("register"), { ok: true, detail: `as ${client.user.nick}${network ? ` on ${network}` : ""}` });
      if (t.sasl && step("sasl").ok === null) Object.assign(step("sasl"), { ok: false, detail: `${t.sasl.account}: the server didn't confirm a login (no SASL support, or wrong account)` });
      if (!t.channel) {
        Object.assign(step("channel"), { ok: null, detail: "no channel set" });
        return afterChannel();
      }
      client.on("join", (e: { nick: string; channel: string }) => {
        if (e.nick !== client.user.nick || e.channel.toLowerCase() !== t.channel!.toLowerCase()) return;
        Object.assign(step("channel"), { ok: true, detail: `joined ${e.channel}` });
        client.part(e.channel, "roundtable connection test");
        afterChannel();
      });
      client.join(t.channel);
    });

    client.connect({
      host: t.host,
      port: t.port,
      tls: t.tls,
      password: t.password,
      nick: `rtprobe${Math.floor(Math.random() * 9000 + 1000)}`,
      username: "rtprobe",
      gecos: "roundtable connection test",
      auto_reconnect: false,
      ...(t.sasl && { account: t.sasl }),
    });
  });
}
