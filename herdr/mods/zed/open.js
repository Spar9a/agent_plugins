import { exec } from "herdr";

const ZED = "/Applications/Zed.app/Contents/MacOS/cli";

export async function gitRoot(folder) {
  const git = await exec("git", ["-C", folder, "rev-parse", "--show-toplevel"]);
  return git.code === 0 ? git.stdout.trim() : null;
}

export async function openInZed(...paths) {
  const zed = await exec(ZED, paths);
  if (zed.code !== 0) throw new Error(zed.stderr.trim() || `Zed exited with code ${zed.code}`);
}
