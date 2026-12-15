// Pre hook: points Claude at the library before it works. Silent where Avanzel isn't set up.
import { avanzelConfigured } from "./connected.ts";

try {
  const input = JSON.parse(await Bun.stdin.text()) as { cwd?: string };
  if (avanzelConfigured(input.cwd || process.cwd())) {
    const additionalContext = [
      "The user's Avanzel library is their memory across projects (MCP tools `mcp__avanzel__*`; find them with ToolSearch if they are deferred).",
      "Before you start work on a project, call `library_overview`, then `project_context` for it, and follow the decisions in force. Skip this for a quick question that needs no project context.",
      "Save decisions, preferences and open questions with `remember` as they come up. If the tools are missing or fail, carry on without them.",
    ].join(" ");
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }));
  }
} catch (error) {
  console.error("[avanzel session-start] failed", error);
}
process.exit(0);
