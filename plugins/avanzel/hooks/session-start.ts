// Pre hook: gives Claude the project's context from the library before it works.
// Silent where Avanzel isn't set up.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { avanzelConfigured } from "./connected.ts";

/** The pack built from the library's files, or "" when there is no library folder or no Python. */
function contextPack(cwd: string): string {
  const python = existsSync("/usr/bin/python3") ? "/usr/bin/python3" : "python3";
  const run = spawnSync(python, [join(import.meta.dir, "context-pack.py"), "--cwd", cwd], {
    encoding: "utf-8",
    timeout: 8000,
  });
  return run.status === 0 ? run.stdout.trim() : "";
}

try {
  const input = JSON.parse(await Bun.stdin.text()) as { cwd?: string };
  const cwd = input.cwd || process.cwd();
  if (avanzelConfigured(cwd)) {
    const tools =
      "The user's Avanzel library is their memory across projects (MCP tools `mcp__avanzel__*`; find them with ToolSearch if they are deferred).";
    const save =
      "Save decisions, preferences and open questions with `remember` as they come up. If the tools are missing or fail, carry on without them.";
    const pack = contextPack(cwd);
    // With the pack in hand Claude needs no tool call to start; without it, Claude fetches the same itself.
    const additionalContext = pack
      ? [pack, `${tools} The pack above is what the library holds for this folder: follow the decisions in force, and use \`search\` or \`project_context\` when you need more. ${save}`].join("\n\n")
      : `${tools} Before you start work on a project, call \`library_overview\`, then \`project_context\` for it, and follow the decisions in force. Skip this for a quick question that needs no project context. ${save}`;
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }));
  }
} catch (error) {
  console.error("[avanzel session-start] failed", error);
}
process.exit(0);
