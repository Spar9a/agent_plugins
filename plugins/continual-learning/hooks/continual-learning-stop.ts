// Claude Code port of cursor/plugins continual-learning/hooks/continual-learning-stop.ts.
// Same cadence and env overrides. Differences forced by Claude Code's Stop hook:
// input has stop_hook_active instead of status/loop_count/generation_id, and the hook
// continues the session with {"decision":"block","reason"} instead of followup_message.
// State and the transcript index live in the plugin's data folder per project, so repos only see
// the memory file change. The hook keeps the index itself (upstream: the subagent did) because
// Claude Code asks before an agent writes under ~/.claude; the subagent gets the delta list.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const DEFAULT_MIN_TURNS = 10;
const DEFAULT_MIN_MINUTES = 120;
const TRIAL_DEFAULT_MIN_TURNS = 3;
const TRIAL_DEFAULT_MIN_MINUTES = 15;
const TRIAL_DEFAULT_DURATION_MINUTES = 24 * 60;

interface StopHookInput {
  session_id?: string;
  transcript_path?: string | null;
  cwd?: string;
  stop_hook_active?: boolean;
}

interface ContinuousLearningState {
  version: 1;
  lastRunAtMs: number;
  turnsSinceLastRun: number;
  lastTranscriptMtimeMs: number | null;
  trialStartedAtMs: number | null;
}

const projectSlug = (cwd: string) => cwd.replace(/[/.]/g, "-");

function stateDir(cwd: string): string {
  const base = process.env.CLAUDE_PLUGIN_DATA || join(homedir(), ".claude", "continual-learning");
  return join(base, projectSlug(cwd));
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBoolean(value: string | undefined): boolean {
  if (!value) return false;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

const env = (primary: string, legacy: string) => process.env[primary] ?? process.env[legacy];

function loadState(path: string): ContinuousLearningState {
  const fallback: ContinuousLearningState = {
    version: 1,
    lastRunAtMs: 0,
    turnsSinceLastRun: 0,
    lastTranscriptMtimeMs: null,
    trialStartedAtMs: null,
  };
  if (!existsSync(path)) return fallback;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<ContinuousLearningState>;
    if (parsed.version !== 1) return fallback;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return {
      version: 1,
      lastRunAtMs: num(parsed.lastRunAtMs) ?? 0,
      turnsSinceLastRun: Math.max(0, num(parsed.turnsSinceLastRun) ?? 0),
      lastTranscriptMtimeMs: num(parsed.lastTranscriptMtimeMs),
      trialStartedAtMs: num(parsed.trialStartedAtMs),
    };
  } catch {
    return fallback;
  }
}

function saveState(path: string, state: ContinuousLearningState): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, "utf-8");
}

function mtimeMs(path: string | null | undefined): number | null {
  if (!path) return null;
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

type TranscriptIndex = Record<string, number>;

function loadIndex(path: string): TranscriptIndex {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Transcripts directly in the folder (not subagents/) that are new or changed since the index;
// the index is refreshed to the current mtimes, with deleted transcripts dropped.
function takeDelta(transcriptsDir: string, indexPath: string): string[] {
  const old = loadIndex(indexPath);
  const next: TranscriptIndex = {};
  const delta: string[] = [];
  for (const name of readdirSync(transcriptsDir)) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(transcriptsDir, name);
    const mtime = mtimeMs(path);
    if (mtime === null) continue;
    next[path] = mtime;
    if (old[path] === undefined || mtime > old[path]) delta.push(path);
  }
  mkdirSync(dirname(indexPath), { recursive: true });
  writeFileSync(indexPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  return delta;
}

function followupMessage(cwd: string, transcripts: string[]): string {
  return [
    "Run the continual-learning flow now: spawn the `continual-learning:agents-memory-updater` subagent with the Agent tool for the full memory update flow, and do no mining or editing yourself.",
    `Give it the project folder \`${cwd}\` and these new or changed transcripts to mine: ${transcripts.map((t) => `\`${t}\``).join(", ")}.`,
    "It updates the project's memory file only for high-signal recurring user corrections and durable workspace facts, excluding one-off/transient details and secrets.",
    "When it returns, reply with its result only. If no meaningful updates exist, respond exactly: No high-signal memory updates.",
  ].join(" ");
}

async function main(): Promise<void> {
  const input = JSON.parse(await Bun.stdin.text()) as StopHookInput;
  const cwd = resolve(input.cwd || process.cwd());
  const dir = stateDir(cwd);
  const statePath = join(dir, "state.json");
  const indexPath = join(dir, "index.json");
  const state = loadState(statePath);

  // A stop caused by this hook's own continuation is not a user turn (upstream: loop_count === 0).
  const countedTurn = input.stop_hook_active !== true;
  const turnsSinceLastRun = state.turnsSinceLastRun + (countedTurn ? 1 : 0);
  const now = Date.now();

  const trialEnabled = parseBoolean(env("CONTINUAL_LEARNING_TRIAL_MODE", "CONTINUOUS_LEARNING_TRIAL_MODE"));
  if (trialEnabled && countedTurn && state.trialStartedAtMs === null) state.trialStartedAtMs = now;
  const trialDuration = parsePositiveInt(
    env("CONTINUAL_LEARNING_TRIAL_DURATION_MINUTES", "CONTINUOUS_LEARNING_TRIAL_DURATION_MINUTES"),
    TRIAL_DEFAULT_DURATION_MINUTES,
  );
  const inTrialWindow =
    trialEnabled && state.trialStartedAtMs !== null && now - state.trialStartedAtMs < trialDuration * 60_000;

  const minTurns = inTrialWindow
    ? parsePositiveInt(env("CONTINUAL_LEARNING_TRIAL_MIN_TURNS", "CONTINUOUS_LEARNING_TRIAL_MIN_TURNS"), TRIAL_DEFAULT_MIN_TURNS)
    : parsePositiveInt(env("CONTINUAL_LEARNING_MIN_TURNS", "CONTINUOUS_LEARNING_MIN_TURNS"), DEFAULT_MIN_TURNS);
  const minMinutes = inTrialWindow
    ? parsePositiveInt(env("CONTINUAL_LEARNING_TRIAL_MIN_MINUTES", "CONTINUOUS_LEARNING_TRIAL_MIN_MINUTES"), TRIAL_DEFAULT_MIN_MINUTES)
    : parsePositiveInt(env("CONTINUAL_LEARNING_MIN_MINUTES", "CONTINUOUS_LEARNING_MIN_MINUTES"), DEFAULT_MIN_MINUTES);

  const minutesSinceLastRun =
    state.lastRunAtMs > 0 ? Math.floor((now - state.lastRunAtMs) / 60_000) : Number.POSITIVE_INFINITY;
  const transcriptMtime = mtimeMs(input.transcript_path);
  const transcriptAdvanced =
    transcriptMtime !== null && (state.lastTranscriptMtimeMs === null || transcriptMtime > state.lastTranscriptMtimeMs);

  if (countedTurn && turnsSinceLastRun >= minTurns && minutesSinceLastRun >= minMinutes && transcriptAdvanced) {
    saveState(statePath, {
      ...state,
      lastRunAtMs: now,
      turnsSinceLastRun: 0,
      lastTranscriptMtimeMs: transcriptMtime,
    });
    const delta = takeDelta(dirname(input.transcript_path as string), indexPath);
    if (delta.length > 0) {
      console.log(JSON.stringify({ decision: "block", reason: followupMessage(cwd, delta) }));
    }
    return;
  }

  saveState(statePath, { ...state, turnsSinceLastRun });
}

try {
  await main();
} catch (error) {
  // Never block a stop because the hook itself failed.
  console.error("[continual-learning-stop] failed", error);
}
process.exit(0);
