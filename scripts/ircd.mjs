#!/usr/bin/env node
// Downloads (once) and runs a local Ergo IRC server for the demo.
// Ergo is a real, modern IRCd: https://github.com/ergochat/ergo
// Any IRC client (HexChat, irssi, WeeChat, mIRC, The Lounge) can join at 127.0.0.1:6667.
import { spawnSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import YAML from "yaml";

const ERGO_VERSION = process.env.ERGO_VERSION ?? "2.19.1";
const PORT = Number(process.env.IRC_PORT ?? 6667);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = join(root, ".ergo");
const exeName = process.platform === "win32" ? "ergo.exe" : "ergo";

function assetName() {
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  if (process.platform === "win32") return `ergo-${ERGO_VERSION}-windows-x86_64.zip`;
  if (process.platform === "darwin") return `ergo-${ERGO_VERSION}-macos-${arch}.tar.gz`;
  return `ergo-${ERGO_VERSION}-linux-${arch}.tar.gz`;
}

function findFile(dir, name) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(p, name);
      if (found) return found;
    } else if (entry.name === name) return p;
  }
  return undefined;
}

async function ensureErgo() {
  mkdirSync(home, { recursive: true });
  const existing = findFile(home, exeName);
  if (existing) return existing;
  const asset = assetName();
  const url = `https://github.com/ergochat/ergo/releases/download/v${ERGO_VERSION}/${asset}`;
  console.log(`[ircd] downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${res.status} ${res.statusText}`);
  const archive = join(home, asset);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(archive));
  // tar ships with Windows 10+, macOS and Linux and handles both .zip and .tar.gz
  const r = spawnSync("tar", ["-xf", archive, "-C", home], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("failed to extract Ergo archive");
  const exe = findFile(home, exeName);
  if (!exe) throw new Error("ergo binary not found after extraction");
  return exe;
}

function writeConfig(exe) {
  const conf = join(home, "ircd.yaml");
  if (existsSync(conf)) return conf;
  const dist = dirname(exe);
  const doc = YAML.parseDocument(readFileSync(join(dist, "default.yaml"), "utf8"));
  doc.setIn(["network", "name"], "Roundtable");
  doc.setIn(["server", "name"], "roundtable.local");
  // Loopback plaintext only: no TLS certificates needed for a local demo.
  doc.setIn(["server", "listeners"], doc.createNode({ [`127.0.0.1:${PORT}`]: null, [`[::1]:${PORT}`]: null }));
  doc.setIn(["server", "motd"], join(dist, "ergo.motd"));
  // Bots post in bursts; disable flood throttling for this private server.
  doc.setIn(["fakelag", "enabled"], false);
  // Without +t any member can set the topic, so MediatorBot can show the phase even if a human created the channel.
  doc.setIn(["channels", "default-modes"], "+n");
  doc.setIn(["datastore", "path"], join(home, "ircd.db"));
  doc.setIn(["languages", "path"], join(dist, "languages"));
  writeFileSync(conf, doc.toString());
  return conf;
}

const exe = await ensureErgo();
const conf = writeConfig(exe);
if (!existsSync(join(home, "ircd.db"))) {
  spawnSync(exe, ["initdb", "--conf", conf, "--quiet"], { stdio: "inherit", cwd: home });
}
console.log(`[ircd] Ergo ${ERGO_VERSION} listening on 127.0.0.1:${PORT} (plaintext, loopback only)`);
console.log(`[ircd] join with any IRC client: /server 127.0.0.1 ${PORT}  then  /join #roundtable`);
const child = spawn(exe, ["run", "--conf", conf], { stdio: "inherit", cwd: home });
const stop = () => child.kill();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", (code) => process.exit(code ?? 0));
