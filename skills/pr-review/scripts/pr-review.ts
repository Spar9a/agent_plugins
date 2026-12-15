#!/usr/bin/env bun
import { $ } from "bun";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

type Category = { name: string; lens: string; heat: number; means: string };
type Line = { kind: "ctx" | "add" | "del"; n: number | null; text: string };
type Hunk = { header: string; lines: Line[] };
type FileDiff = { path: string; skipped: string | null; hunks: Hunk[] };
type Finding = {
  file: string;
  line: number;
  end_line: number;
  category: string;
  quote: string;
  claim: string;
  evidence: string;
  comment: string;
};
type Candidate = Finding & { id: string; heat: number };
type Rejected = { source: string; index: number; reason: string; finding: unknown };
type Verdict = { id: string; verdict: "confirmed" | "refuted"; reason: string };

const CATEGORIES: Category[] = readJson(join(import.meta.dir, "..", "categories.json"));
const NOT_REVIEWED = [/\.lock$/, /-lock\.[^/]+$/, /(^|\/)go\.sum$/, /\.min\.[^/]+$/, /\.svg$/];

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function fail(message: string): never {
  console.error(`pr-review: ${message}`);
  process.exit(1);
}

function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | undefined;
  let hunk: Hunk | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  let n = 0;
  for (const raw of text.split("\n")) {
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const mark = raw[0];
      const body = raw.slice(1);
      if (mark === "+") {
        hunk.lines.push({ kind: "add", n: n++, text: body });
        newLeft--;
      } else if (mark === "-") {
        hunk.lines.push({ kind: "del", n: null, text: body });
        oldLeft--;
      } else if (mark !== "\\") {
        hunk.lines.push({ kind: "ctx", n: n++, text: body });
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const start = raw.match(/^diff --git a\/.* b\/(.*)$/);
    if (start) {
      const path = start[1];
      const generated = NOT_REVIEWED.some((pattern) => pattern.test(path));
      file = { path, skipped: generated ? "lock or generated file" : null, hunks: [] };
      files.push(file);
      hunk = undefined;
      continue;
    }
    if (!file) continue;
    if (raw === "+++ /dev/null") file.skipped = "deleted";
    else if (raw.startsWith("Binary files ") || raw === "GIT binary patch") file.skipped = "binary";
    const head = raw.match(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (head) {
      oldLeft = Number(head[1] ?? 1);
      n = Number(head[2]);
      newLeft = Number(head[3] ?? 1);
      hunk = { header: raw, lines: [] };
      file.hunks.push(hunk);
    }
  }
  return files;
}

function annotate(files: FileDiff[]): string {
  const out: string[] = [];
  for (const file of files) {
    if (file.skipped) continue;
    out.push(`=== ${file.path}`);
    for (const hunk of file.hunks) {
      out.push(hunk.header);
      for (const line of hunk.lines) {
        const mark = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
        out.push(`${mark}${String(line.n ?? "").padStart(6)}  ${line.text}`);
      }
    }
  }
  return out.join("\n") + "\n";
}

async function fetchPr(ref: string) {
  const match = ref.match(/^(?:https:\/\/github\.com\/)?([^/\s]+)\/([^/#\s]+)(?:\/pull\/|#)(\d+)/);
  if (!match) fail(`cannot read "${ref}". Give a PR URL or owner/repo#number.`);
  const [, owner, repo, number] = match;
  const slug = `${owner}/${repo}`;
  const pr = await $`gh pr view ${number} -R ${slug} --json number,title,url,author,baseRefName,headRefOid,body`.json();
  const run = join(homedir(), ".local", "state", "pr-review", owner, repo, number, pr.headRefOid.slice(0, 12));
  const tree = join(run, "tree");
  mkdirSync(join(run, "findings"), { recursive: true });
  writeFileSync(join(run, "pr.json"), JSON.stringify(pr, null, 2));
  if (!existsSync(join(tree, ".git"))) {
    await $`gh repo clone ${slug} ${tree} -- --filter=blob:none --no-checkout --quiet`;
  }
  await $`git -C ${tree} fetch --quiet origin ${pr.baseRefName} ${`pull/${number}/head`}`;
  await $`git -C ${tree} checkout --quiet --detach ${pr.headRefOid}`;
  const diff = await $`git -C ${tree} diff --no-color --no-ext-diff ${`origin/${pr.baseRefName}...${pr.headRefOid}`}`.text();
  writeFileSync(join(run, "pr.diff"), diff);
  const files = parseDiff(diff);
  writeFileSync(join(run, "diff.txt"), annotate(files));
  const reviewed = files.filter((file) => !file.skipped);
  const added = reviewed.flatMap((file) => file.hunks.flatMap((hunk) => hunk.lines)).filter((line) => line.kind === "add");
  console.log(run);
  console.log(`${reviewed.length} files to review, ${added.length} added lines, ${files.length - reviewed.length} files not reviewed`);
}

function loadDiff(run: string): FileDiff[] {
  return parseDiff(readFileSync(join(run, "pr.diff"), "utf8"));
}

function squash(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function anchorProblem(finding: any, files: FileDiff[], lens: string): string | null {
  for (const key of ["file", "category", "quote", "claim", "evidence", "comment"]) {
    if (typeof finding?.[key] !== "string" || !finding[key].trim()) return `"${key}" is missing or empty`;
  }
  if (!Number.isInteger(finding.line)) return `"line" is not an integer`;
  const end = finding.end_line ?? finding.line;
  if (!Number.isInteger(end) || end < finding.line) return `"end_line" is before "line"`;
  const category = CATEGORIES.find((entry) => entry.name === finding.category);
  if (!category) return `unknown category "${finding.category}"`;
  if (category.lens !== lens) return `category "${category.name}" belongs to the ${category.lens} lens, not ${lens}`;
  const file = files.find((entry) => entry.path === finding.file);
  if (!file) return `"${finding.file}" is not in the diff`;
  if (file.skipped) return `"${finding.file}" is not reviewed (${file.skipped})`;
  const hunk = file.hunks.find((entry) => entry.lines.some((line) => line.kind === "add" && line.n === finding.line));
  if (!hunk) return `line ${finding.line} is not an added line`;
  const line = hunk.lines.find((entry) => entry.kind === "add" && entry.n === finding.line)!;
  if (squash(line.text) !== squash(finding.quote)) return `quote does not match line ${finding.line}: ${JSON.stringify(line.text.trim())}`;
  if (!hunk.lines.some((entry) => entry.n === end)) return `end_line ${end} is outside the hunk of line ${finding.line}`;
  return null;
}

function check(run: string) {
  const files = loadDiff(run);
  const candidates: Candidate[] = [];
  const rejected: Rejected[] = [];
  for (const name of readdirSync(join(run, "findings")).filter((entry) => entry.endsWith(".json")).sort()) {
    const source = basename(name, ".json");
    const lens = source.split("-")[0];
    const findings = readJson(join(run, "findings", name));
    if (!Array.isArray(findings)) fail(`findings/${name} is not a JSON array`);
    findings.forEach((finding: any, index: number) => {
      const reason = anchorProblem(finding, files, lens);
      if (reason) {
        rejected.push({ source, index, reason, finding });
        return;
      }
      const heat = CATEGORIES.find((entry) => entry.name === finding.category)!.heat;
      candidates.push({ ...finding, end_line: finding.end_line ?? finding.line, id: `${source}-${index + 1}`, heat });
    });
  }
  writeFileSync(join(run, "candidates.json"), JSON.stringify(candidates, null, 2));
  writeFileSync(join(run, "rejected.json"), JSON.stringify(rejected, null, 2));
  console.log(`${candidates.length} candidates, ${rejected.length} rejected`);
  for (const entry of rejected) console.log(`rejected findings/${entry.source}.json[${entry.index}]: ${entry.reason}`);
  if (rejected.length) process.exit(1);
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const STYLE = `
:root { color-scheme: light dark; --bg:#fff; --fg:#1f2328; --muted:#656d76; --line:#d8dee4; --add:#f3f5f7; --card:#fff;
  --h1:#fde6cf; --h2:#f8bd84; --h3:#ee8443; --bar:#b4480c; }
@media (prefers-color-scheme: dark) { :root { --bg:#0d1117; --fg:#e6edf3; --muted:#8b949e; --line:#30363d; --add:#161b22; --card:#161b22;
  --h1:#3d2410; --h2:#6e3a12; --h3:#a8500f; --bar:#f0883e; } }
body { margin:0 auto; max-width:1200px; padding:24px; background:var(--bg); color:var(--fg); font:14px/1.5 -apple-system, "Segoe UI", sans-serif; }
a { color:inherit; } h1 { font-size:20px; margin:0 0 4px; } h2 { font:600 13px ui-monospace, Menlo, monospace; margin:32px 0 8px; }
.muted { color:var(--muted); } .stats { margin:12px 0; }
.legend span, .chip { display:inline-block; white-space:nowrap; padding:1px 8px; margin-right:8px; border-radius:4px; }
table { border-collapse:collapse; width:100%; } .files td { padding:4px 8px; border-top:1px solid var(--line); vertical-align:top; }
.files td.path { font:12px ui-monospace, Menlo, monospace; white-space:nowrap; }
.strip { display:flex; flex-wrap:wrap; gap:1px; } .strip a { width:5px; height:14px; background:var(--line); }
.diff { border:1px solid var(--line); font:12px/1.45 ui-monospace, Menlo, monospace; }
.diff td { padding:0 8px; vertical-align:top; } .diff td.n { width:1%; text-align:right; color:var(--muted); user-select:none; white-space:nowrap; border-left:0 solid var(--bar); }
.diff td.c { white-space:pre-wrap; word-break:break-word; } .diff tr.hunk td { color:var(--muted); padding:4px 8px; border-top:1px solid var(--line); }
.diff tr.del td.c { color:var(--muted); text-decoration:line-through; } .diff tr.add { background:var(--add); }
.h1 { background:var(--h1) !important; } .h2 { background:var(--h2) !important; } .h3 { background:var(--h3) !important; }
tr.h1 td.n { border-left-width:2px; } tr.h2 td.n { border-left-width:4px; } tr.h3 td.n { border-left-width:6px; }
tr.h1 td, tr.h2 td, tr.h3 td { color:var(--fg); }
.card { margin:6px 0 10px; padding:10px 12px; border:1px solid var(--line); border-left:6px solid var(--bar); border-radius:6px; background:var(--card);
  font:13px/1.5 -apple-system, "Segoe UI", sans-serif; white-space:normal; }
.card p { margin:4px 0; } .card blockquote { margin:6px 0 0; padding:6px 10px; border-left:3px solid var(--line); white-space:pre-wrap; }
button { font:inherit; font-size:12px; margin-left:8px; } details { margin-top:24px; } details li { margin:6px 0; }
`;

function render(run: string) {
  const pr = readJson(join(run, "pr.json"));
  const files = loadDiff(run);
  const candidates: Candidate[] = readJson(join(run, "candidates.json"));
  const rejected: Rejected[] = readJson(join(run, "rejected.json"));
  const verdicts: Verdict[] = readJson(join(run, "verdicts.json"));
  const verdictOf = new Map(verdicts.map((verdict) => [verdict.id, verdict]));
  for (const verdict of verdicts) {
    if (!candidates.some((candidate) => candidate.id === verdict.id)) fail(`verdicts.json names unknown id "${verdict.id}"`);
    if (verdict.verdict !== "confirmed" && verdict.verdict !== "refuted") fail(`verdict of ${verdict.id} must be confirmed or refuted`);
  }
  const missing = candidates.filter((candidate) => !verdictOf.has(candidate.id));
  if (missing.length) fail(`no verdict for ${missing.map((candidate) => candidate.id).join(", ")}`);

  const byPlace = (a: Candidate, b: Candidate) => a.file.localeCompare(b.file) || a.line - b.line;
  const confirmed = candidates.filter((candidate) => verdictOf.get(candidate.id)!.verdict === "confirmed").sort(byPlace);
  const refuted = candidates.filter((candidate) => verdictOf.get(candidate.id)!.verdict === "refuted").sort(byPlace);
  const heatAt = (path: string, n: number | null) =>
    Math.max(0, ...confirmed.filter((c) => c.file === path && n !== null && c.line <= n && n <= c.end_line).map((c) => c.heat));

  const reviewed = files.filter((file) => !file.skipped);
  const skipped = files.filter((file) => file.skipped);
  let addedTotal = 0;
  let addedHot = 0;
  const index: string[] = [];
  const sections: string[] = [];
  reviewed.forEach((file, fileNumber) => {
    const mine = confirmed.filter((candidate) => candidate.file === file.path);
    const strip: string[] = [];
    const rows: string[] = [];
    for (const hunk of file.hunks) {
      rows.push(`<tr class="hunk"><td colspan="3">${esc(hunk.header)}</td></tr>`);
      for (const line of hunk.lines) {
        const heat = line.kind === "add" ? heatAt(file.path, line.n) : 0;
        const anchor = `f${fileNumber}-L${line.n}`;
        if (line.kind === "add") {
          addedTotal++;
          if (heat) addedHot++;
          strip.push(`<a class="${heat ? `h${heat}` : ""}" href="#${anchor}" title="line ${line.n}${heat ? `, heat ${heat}` : ""}"></a>`);
        }
        const mark = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
        rows.push(
          `<tr class="${line.kind}${heat ? ` h${heat}` : ""}"${line.n === null ? "" : ` id="${anchor}"`}>` +
            `<td class="n">${line.n ?? ""}</td><td class="n">${mark}</td><td class="c">${esc(line.text)}</td></tr>`,
        );
        for (const finding of mine.filter((candidate) => line.kind !== "del" && candidate.end_line === line.n)) {
          rows.push(
            `<tr><td colspan="3"><div class="card"><p><span class="chip h${finding.heat}">heat ${finding.heat}</span>` +
              `<b>${esc(finding.category)}</b> <span class="muted">${esc(finding.id)}, line ${finding.line}${finding.end_line > finding.line ? `-${finding.end_line}` : ""}</span></p>` +
              `<p>${esc(finding.claim)}</p><p class="muted">Finder checked: ${esc(finding.evidence)}</p>` +
              `<p class="muted">Verifier: ${esc(verdictOf.get(finding.id)!.reason)}</p>` +
              `<p><b>Draft comment</b><button data-copy="${esc(finding.comment)}">Copy</button></p><blockquote>${esc(finding.comment)}</blockquote></div></td></tr>`,
          );
        }
      }
    }
    const chips = [3, 2, 1]
      .map((heat) => [heat, mine.filter((candidate) => candidate.heat === heat).length])
      .filter(([, count]) => count)
      .map(([heat, count]) => `<span class="chip h${heat}">${count} at heat ${heat}</span>`)
      .join("");
    index.push(`<tr><td class="path"><a href="#f${fileNumber}">${esc(file.path)}</a></td><td>${chips}</td><td><div class="strip">${strip.join("")}</div></td></tr>`);
    sections.push(`<h2 id="f${fileNumber}">${esc(file.path)}</h2><table class="diff">${rows.join("\n")}</table>`);
  });

  const list = (items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>PR review: ${esc(pr.title)}</title><style>${STYLE}</style></head><body>
<h1>${esc(pr.title)}</h1>
<div class="muted"><a href="${esc(pr.url)}">${esc(pr.url)}</a> by ${esc(pr.author?.login ?? "unknown")}, head ${esc(pr.headRefOid.slice(0, 12))}</div>
<p class="stats"><b>${confirmed.length}</b> confirmed findings on <b>${addedHot}</b> of <b>${addedTotal}</b> added lines.
${refuted.length} refuted by the verifier, ${rejected.length} rejected for a bad anchor, ${skipped.length} files not reviewed.</p>
<p class="legend">Heat: <span class="h1">1 delete on sight</span><span class="h2">2 worth a comment</span><span class="h3">3 read closely before approving</span>
<span class="muted">One cell per added line. Grey cells have no finding.</span></p>
<table class="files">${index.join("\n")}</table>
${sections.join("\n")}
<details><summary>Refuted by the verifier (${refuted.length})</summary>${list(
    refuted.map((c) => `<code>${esc(c.file)}:${c.line}</code> <b>${esc(c.category)}</b> ${esc(c.claim)}<br><span class="muted">Verifier: ${esc(verdictOf.get(c.id)!.reason)}</span>`),
  )}</details>
<details><summary>Rejected: the anchor did not match the diff (${rejected.length})</summary>${list(
    rejected.map((r) => `${esc(r.reason)}<br><span class="muted">${esc(JSON.stringify(r.finding))}</span>`),
  )}</details>
<details><summary>Files not reviewed (${skipped.length})</summary>${list(skipped.map((file) => `<code>${esc(file.path)}</code> ${esc(file.skipped!)}`))}</details>
<script>document.addEventListener("click", (event) => { const text = event.target.dataset?.copy; if (text) navigator.clipboard.writeText(text); });</script>
</body></html>
`;
  writeFileSync(join(run, "report.html"), html);
  const comments = confirmed.map((c) => `### ${c.file}:${c.line} (${c.category}, heat ${c.heat})\n\n${c.comment}\n`).join("\n");
  writeFileSync(join(run, "comments.md"), `# Draft review comments for ${pr.url}\n\n${comments}`);
  console.log(`${confirmed.length} confirmed on ${addedHot} of ${addedTotal} added lines, ${refuted.length} refuted, ${rejected.length} rejected, ${skipped.length} files not reviewed`);
  console.log(join(run, "report.html"));
  console.log(join(run, "comments.md"));
}

const [command, argument] = process.argv.slice(2);
if (command === "fetch" && argument) await fetchPr(argument);
else if (command === "check" && argument) check(argument);
else if (command === "render" && argument) render(argument);
else fail("usage: pr-review.ts fetch <PR URL or owner/repo#number> | check <run folder> | render <run folder>");
