import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

function readJson(path: string): any {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

/** True when Claude Code has an MCP server named `avanzel` for this folder (user, local or project scope). */
export function avanzelConfigured(cwd: string): boolean {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  const config = readJson(dir ? join(dir, ".claude.json") : join(homedir(), ".claude.json"));
  if (config?.mcpServers?.avanzel) return true;
  for (let folder = resolve(cwd); ; folder = dirname(folder)) {
    if (config?.projects?.[folder]?.mcpServers?.avanzel) return true;
    if (readJson(join(folder, ".mcp.json"))?.mcpServers?.avanzel) return true;
    if (folder === dirname(folder)) return false;
  }
}
