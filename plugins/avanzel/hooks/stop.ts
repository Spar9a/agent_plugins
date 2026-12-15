// Post hook: every so often, asks Claude to have a subagent save to Avanzel what the session missed.
// Cadence and transcript index follow continual-learning's Stop hook (Eric Zakariasson, MIT), but the
// state is this plugin's own, so the two plugins never affect each other.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { avanzelConfigured } from "./connected.ts";

interface StopInput {
  transcript_path?: string | null;
  cwd?: string;
  stop_hook_active?: boolean;
}

interface State {
  lastRunAtMs: number;
  turns: number;
  /** Transcript path → modified time when it was last handed over. */
  seen: Record<string, number>;
}

const positiveInt = (value: string | undefined, fallback: number) => {
  const parsed = Number.parseInt(value ?? "", 10);
  return parsed > 0 ? parsed : fallback;
};

function loadState(path: string): State {
  try {
    const s = JSON.parse(readFileSync(path, "utf-8"));
    return { lastRunAtMs: Number(s.lastRunAtMs) || 0, turns: Number(s.turns) || 0, seen: s.seen ?? {} };
  } catch {
    return { lastRunAtMs: 0, turns: 0, seen: {} };
  }
}

function transcripts(folder: string): Record<string, number> {
  const found: Record<string, number> = {};
  for (const name of readdirSync(folder)) {
    if (name.endsWith(".jsonl")) found[join(folder, name)] = statSync(join(folder, name)).mtimeMs;
  }
  return found;
}

async function main(): Promise<void> {
  const input = JSON.parse(await Bun.stdin.text()) as StopInput;
  // A stop caused by a hook's own continuation (ours or another plugin's) is not a user turn.
  if (input.stop_hook_active || !input.transcript_path) return;
  const cwd = resolve(input.cwd || process.cwd());
  if (!avanzelConfigured(cwd)) return;

  const base = process.env.CLAUDE_PLUGIN_DATA || join(homedir(), ".claude", "avanzel-plugin");
  const statePath = join(base, cwd.replace(/[/.]/g, "-"), "state.json");
  const state = loadState(statePath);
  const save = (next: State) => {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  };

  const now = Date.now();
  const turns = state.turns + 1;
  const minTurns = positiveInt(process.env.AVANZEL_PLUGIN_MIN_TURNS, 10);
  const minMinutes = positiveInt(process.env.AVANZEL_PLUGIN_MIN_MINUTES, 120);
  if (turns < minTurns || now - state.lastRunAtMs < minMinutes * 60_000) return save({ ...state, turns });

  const current = transcripts(dirname(input.transcript_path));
  // The first run takes only this session: older ones may be many, and `/avanzel:save` can mine them.
  const changed = state.lastRunAtMs
    ? Object.keys(current).filter((path) => current[path] > (state.seen[path] ?? 0))
    : [input.transcript_path];
  save({ lastRunAtMs: now, turns: 0, seen: current });
  if (changed.length === 0) return;

  const reason = [
    "Save to the user's Avanzel library what this project's recent sessions missed: spawn the `avanzel:library-updater` subagent with the Agent tool, and do no mining or saving yourself.",
    `Give it the project folder \`${cwd}\` and these transcripts: ${changed.map((path) => `\`${path}\``).join(", ")}.`,
    "When it returns, reply with its result only.",
  ].join(" ");
  console.log(JSON.stringify({ decision: "block", reason }));
}

try {
  await main();
} catch (error) {
  // Never block a stop because the hook itself failed.
  console.error("[avanzel stop] failed", error);
}
process.exit(0);
