#!/usr/bin/python3
"""Build a short context pack for an agent session from the Avanzel library.

    context-pack.py [--cwd DIR] [--extra DIR] [--max-chars N]

Reads only. Matches the working directory's git remote to pages in the library and prints:
project state, binding decisions, linked people, similar past projects, open problems, rules.
Prints nothing when there is no library folder. The library is $AVANZEL_LIBRARY, else ~/Avanzel.
--extra adds a second library root on top of it. $AVANZEL_OWNER names the owner's own page in
people/, which is then left out of the People section.

The sections come from shelves the owner may or may not have (projects, decisions, people,
problems, rules); a missing shelf leaves its section out.
"""
import argparse, glob, json, os, re, subprocess
from collections import Counter

LIB = os.path.expanduser(os.environ.get("AVANZEL_LIBRARY") or "~/Avanzel")
OWNER = os.environ.get("AVANZEL_OWNER", "")


def front_matter(path):
    try:
        text = open(path, errors="replace").read()
    except OSError:
        return None
    m = re.match(r"---\n(.*?)\n---\n?(.*)", text, re.S)
    meta, body = {}, text
    if m:
        body = m.group(2)
        for line in m.group(1).split("\n"):
            k, sep, v = line.partition(":")
            if sep and re.fullmatch(r"[a-z_]+", k):
                meta[k] = v.strip().strip('"')
    meta["tags"] = set(re.findall(r"[a-z0-9][a-z0-9/-]*", meta.get("tags", "")))
    meta["links"] = set(re.findall(r"\[\[([^\]|]+)", text))
    meta["slug"] = os.path.basename(path)[:-3]
    meta["suggested"] = meta.get("shelf", "")  # an inbox capture names the shelf it is meant for
    meta["shelf"] = os.path.basename(os.path.dirname(path))
    meta["body"] = body
    meta.setdefault("title", meta["slug"])
    return meta


def first_lines(body, limit):
    """First prose paragraph of a page, without its heading."""
    for para in re.split(r"\n\s*\n", body):
        para = " ".join(l for l in para.strip().split("\n") if not l.startswith("#")).strip()
        if para and not para.startswith(("- ", "|", "<")):
            return para if len(para) <= limit else para[:limit].rsplit(" ", 1)[0] + "…"
    return ""


def repo_of(cwd):
    try:
        url = subprocess.run(["git", "-C", cwd, "remote", "get-url", "origin"],
                             capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        url = ""
    m = re.search(r"[:/]([^/:]+)/([^/]+?)(?:\.git)?$", url)
    return (f"{m.group(1)}/{m.group(2)}", m.group(2)) if m else ("", "")


def load(roots):
    pages = []
    # Tags became a fixed vocabulary on 2026-12-11 and repo names stopped being tags. The tags a
    # page had before that are kept here, so a repo still finds the pages it used to find.
    try:
        former = json.load(open(os.path.join(LIB, ".tagtool", "legacy-tags.json")))
    except (OSError, ValueError):
        former = {}
    for root in roots:
        for shelf in ("projects", "decisions", "people", "problems", "rules", "inbox"):
            for path in sorted(glob.glob(os.path.join(root, shelf, "*.md"))):
                page = front_matter(path)
                if page and page.get("hub") != "true":  # a generated project list says nothing itself
                    page["former_tags"] = set(former.get(page["slug"], ()))
                    pages.append(page)
    return pages


def build(cwd, roots, max_chars):
    pages = load(roots)
    by = lambda shelf: [p for p in pages if p["shelf"] == shelf]
    full, name = repo_of(cwd)
    out = []

    def about_repo(p):
        repo = p.get("repo", "").lower()
        return bool(name) and (name.lower() in repo or name.lower() in p["tags"]
                               or name.lower() in p["former_tags"])

    # A decision saved by an agent waits in the inbox until the evening review files it.
    unfiled = [p for p in by("inbox") if p["suggested"] == "decisions"]
    decided = lambda p: p.get("decided") or p.get("created", "")[:10]
    replaced = {s for p in by("decisions") + unfiled
                for s in re.findall(r"[\w-]+", p.get("supersedes", "")) if s != "null"}
    mine = sorted((p for p in by("projects") + by("inbox") if about_repo(p) and p not in unfiled),
                  key=lambda p: p.get("updated", p.get("created", "")), reverse=True)
    decisions = sorted((p for p in by("decisions") + unfiled
                        if about_repo(p) and p.get("status") != "superseded"
                        and p["slug"] not in replaced),
                       key=decided, reverse=True)

    if not name:
        out.append("# Avanzel context pack\nNo git remote here, so no project matched. "
                   "Search Avanzel (`mcp__avanzel__search`) once the project is known.")
    else:
        out.append(f"# Avanzel context pack: {full}")
        if mine:
            out.append("## Project state")
            for p in mine[:4]:
                when = p.get("updated", p.get("created", ""))[:10]
                unfiled = ", unfiled" if p["shelf"] == "inbox" else ""
                out.append(f"- **{p['title']}** ({p.get('status', 'no status')}, {when}{unfiled}): "
                           f"{first_lines(p['body'], 120)}")
            if len(mine) > 4:
                out.append(f"- Older pages: {len(mine) - 4}. Search Avanzel for `{name}`.")
        else:
            out.append(f"Avanzel has no project page for `{name}`. Log one when work starts.")

    if decisions:
        out.append("## Binding decisions")
        if any(d.get("status") == "proposed" for d in decisions):
            out.append("A decision marked (proposed) is unconfirmed: check with the user before relying on it.")
        for d in decisions[:10]:
            flag = " (proposed)" if d.get("status") == "proposed" else ""
            detail = first_lines(d["body"], 150)
            out.append(f"- {decided(d)} **{d['title']}**{flag}" + (f": {detail}" if detail else ""))

    scope = mine + decisions
    people = {p["slug"]: p for p in by("people")}
    linked = Counter(l for p in scope for l in p["links"] if l in people and l != OWNER)
    if linked:
        out.append("## People")
        for slug, _ in linked.most_common(6):
            out.append(f"- **{people[slug]['title']}**: {first_lines(people[slug]['body'], 140)}")

    tags = Counter(t for p in scope for t in p["tags"])
    if tags:
        freq = Counter(t for p in by("projects") for t in p["tags"])
        seen = {p["slug"] for p in mine}

        def score(p):
            return sum(1.0 / freq[t] for t in p["tags"] & set(tags) if freq[t])

        similar = sorted((p for p in by("projects") if p["slug"] not in seen and score(p) >= 0.34),
                         key=score, reverse=True)[:3]
        if similar:
            out.append("## Similar past projects")
            for p in similar:
                shared = ", ".join(sorted(p["tags"] & set(tags))[:4])
                out.append(f"- **{p['title']}** (`projects/{p['slug']}.md`; shared: {shared})")
        problems = [p for p in by("problems") if p.get("status") == "open" and score(p) >= 0.34]
        if problems:
            out.append("## Open problems")
            out.extend(f"- **{p['title']}** (`problems/{p['slug']}.md`)" for p in problems[:4])

    pack = "\n".join(out)
    if len(pack) > max_chars:
        pack = pack[:max_chars].rsplit("\n", 1)[0] + "\n- (cut; search Avanzel for the rest)"

    # The graph adds what the sections above cannot see: calls and their open to-dos, pull
    # requests, neighbouring projects, and what changed elsewhere. Without a project it gives
    # the overview of all active projects. A failure here never costs the pack.
    # The Python tool is run directly, in its own process group, so a launcher script in the
    # library that hangs or forks cannot outlive the timeout.
    graph = ""
    try:
        ask = [name, "--extra", "--max-chars", "2500"] if name else ["--overview"]
        tool = subprocess.Popen(["/usr/bin/python3", os.path.join(LIB, ".tagtool", "avz_tags.py"),
                                 "context"] + ask, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True, start_new_session=True)
        try:
            graph = tool.communicate(timeout=5)[0].strip()
        except subprocess.TimeoutExpired:
            os.killpg(tool.pid, 9)
            tool.communicate()
    except (OSError, subprocess.SubprocessError):
        graph = ""
    if graph.startswith("## "):
        pack += "\n\n" + graph

    rules = [p for p in by("rules") if p["slug"] == "agent-rules"]
    if rules:
        pack += "\n\n" + rules[-1]["body"].strip()
        others = [p for p in by("rules") if p["slug"] != "agent-rules"]
        if others:
            pack += "\n\nMore rules, read when relevant: " + ", ".join(
                f"`rules/{p['slug']}.md` ({p['title']})" for p in others)
    return pack


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cwd", default=os.getcwd())
    ap.add_argument("--extra", action="append", default=[])
    ap.add_argument("--max-chars", type=int, default=3600)
    a = ap.parse_args()
    if os.path.isdir(LIB):
        print(build(a.cwd, [LIB] + a.extra, a.max_chars))


if __name__ == "__main__":
    main()
