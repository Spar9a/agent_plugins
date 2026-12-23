import { exec } from "herdr";
import { gitRoot, openInZed } from "./open.js";

// Images, PDFs and folders are "binary" to file(1); those and web pages keep their usual app.
async function isSource(path) {
  const { stdout } = await exec("file", ["-b", "--mime-encoding", path]);
  return !/^(binary|cannot open)/.test(stdout);
}

export async function handleLink({ link }) {
  const { path, line, column } = link;
  if (!path || (!line && /\.(html?|svg)$/i.test(path)) || !(await isSource(path))) return "pass";
  const root = await gitRoot(path.slice(0, path.lastIndexOf("/")) || "/");
  const file = [path, line, column].filter(Boolean).join(":");
  await openInZed(...(root ? [root, file] : [file]));
  return "handled";
}
