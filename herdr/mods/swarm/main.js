// Swarm: the console for swarms run by the `swarm` CLI. Reads ~/.herdr/swarms/<id>/{swarm.json,
// board.jsonl}, the swarm.* labels on herdr-core terminals and `swarm config/templates/harnesses
// --json`; every action goes through the CLI. Props: { swarm?: id, tab?: "board"|"members"|
// "config"|"swarms" } for a pane or tab; { view: "add", swarm } for the Add member dialog;
// { view: "switch", swarm } for the swarm picker popup; { view: "sidebar" } for the sidebar row.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { terminals, panes, focused, run, theme, props, home, exec, readTextFile, watchFolder, notify, openOverlay, closeOverlay, shared, setShared, checking } from "herdr";
import * as fs from "fs/promises";
import { parseBoard, groupMembers, filterPosts, colorFor, duration, splitMentions, firstNew, roleRows, swarmStatus, approvalCards, blockedTransitions, rosterFromTemplate, rosterArg, nextCurrent, harnessChips, branchLine, mergeable, branchColor, graphLayout, elbow, NODE_W, NODE_H, nextName, withNode, withoutNode, setReports, toggleEdge, setMember, planFromRosterLite, planToGraph, edgeStyle, connector } from "./logic.js";

const WIDE = 800; // px: a tab's width, where the board and the members column sit side by side
const SIDE = 380; // px: the members column
const KIND_COLOR = { done: "done", blocked: "blocked", question: "blocked", contract: "working", need: "working" };
const WORDS = { working: "working", blocked: "blocked", error: "error", idle: "idle", done: "finished" };
const STATUS_COLOR = { working: "working", blocked: "blocked", error: "blocked" };
const ACTIVE = new Set(["live", "paused"]);
const FIELD_VARS = "{name} {objective} {coordinator} {swarm} {title}";
const fmtTime = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, "0"); return `${p(d.getHours())}:${p(d.getMinutes())}`; };
const base = (p) => (p ?? "").split("/").filter(Boolean).pop() ?? "";
/** The logical (unpanned, unzoomed) position of a card drawn at screen point p. */
const p0 = (view, _name, p, g) => ({ x: (p.x - g.pan.x) / g.zoom, y: (p.y - g.pan.y) / g.zoom });

export default class Swarm extends View {
  init(_props, cx) {
    this.root = `${home()}/.herdr/swarms`;
    this.configHome = `${home()}/.herdr/swarm`;
    this.swarms = [];
    this.current = props()?.swarm ?? null;
    this.board = { posts: [], bad: 0 };
    const firstTab = props()?.tab ?? localStorage.getItem("swarm.tab") ?? "board";
    this.mainView = firstTab === "new" ? "new" : firstTab === "graph" ? "graph" : "board";
    this.tab = firstTab === "new" ? "board" : firstTab;
    this.side = this.tab === "config" || this.tab === "swarms" ? this.tab : "members";
    this.filter = null;
    this.follow = true;
    this.posting = false;
    this.selected = null;
    this.confirm = null;
    this.expanded = null;
    this.editor = null;
    this.newTemplate = null;
    this.now = Date.now();
    this.seenAtOpen = null;
    this.prevStatus = {};
    this.config = { roles: [], harnesses: [], templates: [], loaded: false, error: null };
    this.graph = { pan: { x: 0, y: 0 }, zoom: 1, pos: {}, drag: null, panning: null, selected: null, size: { width: 0, height: 0 } };
    this.handle = cx.focus_handle();
    const view = props()?.view;
    if (view === "switch") return;
    if (view === "sidebar") {
      // The sidebar row keeps its own list: no pane or tab needs to be open for it to count.
      if (checking()) return;
      cx.spawn(async (cx) => { await this.loadSwarms(); cx.notify(); });
      cx.spawn(async (cx) => {
        for (;;) {
          try { await watchFolder(this.root); } catch { await new Promise((r) => cx.timer.after(5000, r)); }
          await this.loadSwarms();
          cx.notify();
        }
      });
      return;
    }
    if (view === "add") { this.initAdd(cx); return; }
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Message the swarm… (@name to address, @all for everyone)" });
    this.input.on("submit", (_e, cx) => this.send(cx));
    this.input.on("change", (_e, cx) => cx.notify());
    this.form = {
      task: TextareaState.new({ placeholder: "What should the swarm achieve, and how do we verify it?", rows: 4 }),
      folder: InputState.new({ placeholder: "folder the swarm works in" }),
      template: "feature-team",
      roster: null,
      harnessAll: null,
      worktrees: true,
      ownTab: true,
      starting: false,
      plan: null,
    };
    this.pe = { pos: {}, pan: { x: 0, y: 0 }, zoom: 1, selected: null, drag: null, panning: null, inputs: null, tplName: null };
    this.livePlan = null;
    this.form.task.on("change", (_e, cx) => cx.notify());
    this.form.folder.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    cx.spawn(async (cx) => { await this.reload(); cx.notify(); });
    cx.spawn(async (cx) => { await this.loadConfig(); cx.notify(); });
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(this.root); } catch { await new Promise((r) => cx.timer.after(5000, r)); }
        await this.reload();
        cx.notify();
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(this.configHome); } catch { await new Promise((r) => cx.timer.after(10000, r)); }
        await this.loadConfig();
        cx.notify();
      }
    });
    cx.timer.every(30000, (cx) => { this.now = Date.now(); cx.notify(); });
  }

  // ---------------------------------------------------------------- data

  async loadSwarms() {
    let dirs = [];
    try { dirs = await fs.readdir(this.root); } catch { dirs = []; }
    const metas = [];
    for (const d of dirs) {
      const txt = await readTextFile(`${this.root}/${d}/swarm.json`);
      if (!txt) continue;
      try { metas.push(JSON.parse(txt)); } catch { /* half-written */ }
    }
    metas.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
    this.swarms = metas.filter((m) => !m.archived);
  }

  async reload() {
    await this.loadSwarms();
    const next = nextCurrent({ current: this.current, lastStatus: this.lastStatus ?? null, pinned: props()?.swarm ?? null, swarms: this.swarms });
    if (next !== this.current) { this.current = next; this.filter = null; this.selected = null; this.seenAtOpen = this.seen(); }
    this.lastStatus = this.meta()?.status ?? null;
    const before = this.board.posts.length;
    const txt = this.current ? await readTextFile(`${this.root}/${this.current}/board.jsonl`) : null;
    this.board = parseBoard(txt ?? "");
    await this.loadBranches();
    await this.loadPlan();
    if (this.seenAtOpen === null) this.seenAtOpen = this.seen();
    if (this.board.posts.length !== before && this.follow) this.toEnd();
  }

  /** Branch state per member (and the integration branch) for swarms with worktrees. */
  async loadBranches() {
    const meta = this.meta();
    if (!meta?.git?.worktrees) { this.branches = null; return; }
    try {
      const r = await this.cli(["branches", "--swarm", meta.id, "--json"]);
      this.branches = r.code === 0 ? JSON.parse(r.stdout) : null;
    } catch { this.branches = null; }
  }

  async loadPlan() {
    const meta = this.meta();
    if (!meta) { this.livePlan = null; return; }
    try { const r = await this.cli(["plan", "--swarm", meta.id, "--json"]); this.livePlan = r.code === 0 ? JSON.parse(r.stdout) : null; } catch { this.livePlan = null; }
  }

  branchOf(name) { return this.branches?.members?.find((b) => b.name === name) ?? null; }

  async loadConfig() {
    try {
      const [r, h, t] = await Promise.all([this.cli(["config", "--json"]), this.cli(["harnesses", "--json"]), this.cli(["templates", "--json"])]);
      if (r.code !== 0 || h.code !== 0 || t.code !== 0) { this.config.error = (r.stderr || h.stderr || t.stderr || "swarm config failed").trim(); this.config.loaded = false; return; }
      this.config = { roles: JSON.parse(r.stdout), harnesses: JSON.parse(h.stdout), templates: JSON.parse(t.stdout), loaded: true, error: null };
    } catch (e) {
      this.config.error = String(e.message ?? e);
      this.config.loaded = false;
    }
  }

  async cli(args) {
    const paths = [`${home()}/.local/bin/swarm`, "swarm"];
    let last = null;
    for (const p of paths) {
      try { return await exec(p, args, { timeout: 120000 }); } catch (e) { last = e; }
    }
    throw new Error(`swarm CLI not found (${last?.message ?? "install.sh puts it in ~/.local/bin"})`);
  }

  /** Runs a CLI action, toasts a failure, reloads, redraws. */
  act(cx, args, { title = "Swarm", done = null, then = null } = {}) {
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(args);
        if (r.code !== 0) notify({ title, body: (r.stderr || r.stdout).trim(), level: "error" });
        else if (done) notify({ title, body: done, level: "success" });
        if (r.code === 0 && then) then(r);
      } catch (e) {
        notify({ title, body: String(e.message ?? e), level: "error" });
      }
      await this.reload();
      await this.loadConfig();
      cx.notify();
    });
  }

  seen() { return Number(localStorage.getItem(`swarm.seen.${this.current}`) ?? 0); }
  markSeen(seq) { if (seq > this.seen()) localStorage.setItem(`swarm.seen.${this.current}`, String(seq)); }
  toEnd() { const n = this.visiblePosts().length; if (n) this.scroll.scroll_to_item(n - 1); }
  visiblePosts() { return filterPosts(this.board.posts, this.filter); }
  meta() { return this.swarms.find((m) => m.id === this.current) ?? null; }

  pick(id) {
    this.current = id;
    this.lastStatus = this.swarms.find((m) => m.id === id)?.status ?? null;
    this.filter = null;
    this.selected = null;
    this.confirm = null;
    this.mainView = "board";
    this.seenAtOpen = this.seen();
    this.board = { posts: [], bad: 0 };
  }

  send(cx) {
    let text = this.input.value().trim();
    if (!text || this.posting || !this.current) return;
    if (!/(^|[\s(\["'])@[a-z]/i.test(text)) text = `@all ${text}`;
    this.posting = true;
    this.input.set_value("");
    const id = this.current;
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(["post", "--swarm", id, "--as", "you", text]);
        if (r.code !== 0) { notify({ title: "Swarm: post failed", body: (r.stderr || r.stdout).trim(), level: "error" }); this.input.set_value(text); }
      } catch (e) {
        notify({ title: "Swarm: post failed", body: String(e.message ?? e), level: "error" });
        this.input.set_value(text);
      }
      this.posting = false;
      this.follow = true;
      await this.reload();
      cx.notify();
    });
  }

  open(m) {
    if (!m?.live || !m.address) return;
    if (panes().some((p) => p.terminal === m.address)) run("pane.focus", { terminal: m.address });
    else run("terminal.peek", { terminal: m.address });
  }

  startSwarm(cx) {
    const task = this.form.task.value().trim();
    if (!task || this.form.starting) return;
    const folder = this.form.folder.value().trim() || this.lastCwd || home();
    const plan = this.currentPlan();
    // The canvas is the roster: an empty plan means the coordinator works alone.
    const shape = plan.members.length ? [...(this.form.template ? ["--template", this.form.template] : []), "--plan", JSON.stringify(plan)] : ["--template", "solo"];
    const args = ["start", task, "--cwd", folder, ...shape, ...(this.form.harnessAll ? ["--harness-all", this.form.harnessAll] : []), ...(this.form.worktrees ? [] : ["--no-worktrees"]), ...(this.form.ownTab ? [] : ["--no-tab"])];
    this.form.starting = true;
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(args);
        if (r.code !== 0) notify({ title: "Swarm: could not start", body: (r.stderr || r.stdout).trim(), level: "error" });
        else { this.form.task.set_value(""); this.form.roster = null; this.form.plan = null; this.pe.selected = null; this.current = null; this.mainView = "board"; this.side = "members"; this.tab = "board"; notify({ title: "Swarm started", body: r.stdout.split("\n")[1] ?? "", level: "success" }); }
      } catch (e) {
        notify({ title: "Swarm: could not start", body: String(e.message ?? e), level: "error" });
      }
      this.form.starting = false;
      await this.reload();
      cx.notify();
    });
  }

  rosterRows() {
    if (this.form.roster) return this.form.roster;
    const t = this.config.templates.find((x) => x.name === this.form.template);
    return t ? rosterFromTemplate(t, this.config.roles) : null;
  }

  // Toasts once per member that turns blocked, for the shown swarm.
  watchBlocked(meta, groups) {
    const next = {};
    for (const key of ["active", "needs_you", "standing_by"]) for (const m of groups[key]) next[m.name] = m.status;
    const names = blockedTransitions(this.prevStatus[meta.id], next);
    this.prevStatus[meta.id] = next;
    for (const name of names) {
      const m = groups.needs_you.find((x) => x.name === name);
      notify({ title: `@${name} needs approval`, body: `${meta.title}${m?.task ? ` · ${m.task}` : ""}`, level: "warning", action: m?.address ? { name: panes().some((p) => p.terminal === m.address) ? "pane.focus" : "terminal.peek", args: { terminal: m.address } } : undefined });
    }
  }

  // ---------------------------------------------------------------- pieces

  pill(t, text, color) {
    return div().flex_none().px(5).h(16).rounded(4).bg(color + "26").text_size(10).font_semibold().text_color(color).flex().items_center().child(text);
  }

  tag(t, text) {
    return div().flex_none().px(5).h(16).rounded(4).bg(t.raised).text_size(10).text_color(t.muted).flex().items_center().child(text);
  }

  dot(t, name, size = 8) {
    return div().size(size).flex_none().rounded(size / 2).bg(colorFor(name, [t.ansi1, t.ansi2, t.ansi3, t.ansi4, t.ansi5, t.ansi6, t.ansi9, t.ansi10, t.ansi11, t.ansi12, t.ansi13, t.ansi14]));
  }

  chip(t, id, text, on, onClick, tooltip) {
    const el = h_flex().id(id).flex_none().h(20).px(7).rounded(10).items_center().text_size(10.5).cursor_pointer()
      .bg(on ? t.accent + "26" : t.raised).text_color(on ? t.accent : t.muted)
      .hover((s) => s.bg(on ? t.accent + "33" : t.hover).text_color(on ? t.accent : t.foreground))
      .on_click(onClick).child(text);
    return tooltip ? el.tooltip(tooltip) : el;
  }

  button(t, id, text, kind, action, small = false) {
    const h = small ? 24 : 30;
    const colors = kind === "primary" ? [t.solid, t.solid, t.solid_foreground] : kind === "danger" ? [t.input, t.raised, t.blocked] : kind === "accent" ? [t.accent, t.accent, t.accent_foreground] : [t.input, t.raised, t.foreground];
    return h_flex().id(id).h(h).px(small ? 8 : 12).flex_none().items_center().rounded(small ? 6 : 8).text_size(small ? 11.5 : 12.5).font_medium().cursor_pointer()
      .border_1().border_color(colors[0]).bg(colors[1]).text_color(colors[2]).hover((s) => s.opacity(0.88)).on_click(action).child(text);
  }

  textInput(t, st) {
    return Input.new(st).h(30).px(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground);
  }

  field(t, label, el, right = null) {
    return v_flex().gap(4).child(h_flex().items_center().child(div().text_size(11).text_color(t.dim).child(label)).child(div().flex_1()).when(Boolean(right), (e) => e.child(right))).child(el);
  }

  /** Opens the Harnesses tab (its own mod). */
  manageLink(t, id) {
    return div().id(id).text_size(10.5).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click(() => run("tab.new", { name: "Harnesses", mod: "harnesses" })).child("Manage harnesses ↗");
  }

  check(t, id, on, label, onClick) {
    return h_flex().id(id).gap(6).items_center().cursor_pointer().on_click(onClick)
      .child(div().size(14).rounded(3).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background).flex().items_center().justify_center()
        .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(10).text_color(t.accent_foreground))))
      .child(div().text_size(12).text_color(t.foreground).child(label));
  }

  words(t, text) {
    const parts = splitMentions(text).flatMap((seg) => seg.mention ? [seg] : seg.text.split(/\s+/).filter(Boolean).map((w) => ({ text: w, mention: false })));
    return h_flex().flex_wrap().gap_x(4).gap_y(2).children(parts.map((p) => div().text_color(p.mention ? t.accent : t.foreground).when(p.mention, (el) => el.font_medium()).child(p.text)));
  }

  // ---------------------------------------------------------------- header

  header(t, meta, groups, wide) {
    const st = swarmStatus(meta, this.now);
    const members = groups.active.length + groups.needs_you.length + groups.standing_by.length;
    const idx = this.swarms.findIndex((m) => m.id === meta.id);
    const active = ACTIVE.has(meta.status);
    const arrow = (id, glyph, delta) => div().id(id).px(3).rounded(4).text_size(13).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { const n = this.swarms.length; this.pick(this.swarms[(idx + delta + n) % n].id); cx.spawn(async (cx) => { await this.reload(); cx.notify(); }); })
      .child(glyph);
    const tab = (id, label) => div().id(`tab-${id}`).px(9).h(22).rounded(6).flex().items_center().text_size(11.5).cursor_pointer()
      .bg(this.tab === id && this.mainView === "board" ? t.raised : t.chrome + "00").text_color(this.tab === id && this.mainView === "board" ? t.foreground : t.muted)
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.tab = id; this.mainView = "board"; localStorage.setItem("swarm.tab", id); if (id === "board") { this.seenAtOpen = this.seen(); this.toEnd(); } if (id === "config") cx.spawn(async (cx) => { await this.loadConfig(); cx.notify(); }); cx.notify(); })
      .child(label);
    const title = h_flex().id("title").gap(4).items_center().min_w(0).cursor_pointer().hover((s) => s.opacity(0.85))
      .on_click(() => openOverlay({ mod: "swarm", kind: "popup", width: 360, height: Math.min(400, 60 + this.swarms.length * 44), props: { view: "switch", swarm: meta.id } }))
      .child(div().min_w(0).truncate().text_size(14).font_semibold().text_color(t.foreground).child(meta.title || meta.id))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(t.dim));
    return v_flex().flex_none().px(12).pt(10).pb(8).gap(5).border_b(1).border_color(t.border)
      .child(h_flex().gap(10).items_center()
        .child(title)
        .child(h_flex().flex_none().h(20).px(7).gap(5).rounded(10).items_center().bg(t[st.color] + "22")
          .child(div().size(7).rounded(4).bg(t[st.color]).when(meta.status === "live" && groups.active.length > 0, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 })))
          .child(div().text_size(10.5).font_medium().text_color(t[st.color]).child(`${st.word} · ${duration(st.since)}`)))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`${members} member${members === 1 ? "" : "s"} · —`))
        .when(wide, (el) => el.child(h_flex().gap(2).p(2).rounded(7).bg(t.raised).flex_none()
          .children([["board", "Board"], ["graph", "Graph"]].map(([v, label]) => div().id(`view-${v}`).px(8).h(20).rounded(5).flex().items_center().text_size(11).cursor_pointer()
            .bg(this.mainView === v ? t.surface : t.raised + "00").text_color(this.mainView === v ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.mainView = v; if (v === "graph") this.loadGraph(meta.id); cx.notify(); }).child(label)))))
        .child(div().flex_1())
        .when(this.swarms.length > 1, (el) => el.child(h_flex().gap(2).items_center().child(arrow("prev", "‹", -1)).child(div().text_size(10.5).text_color(t.dim).child(`${idx + 1}/${this.swarms.length}`)).child(arrow("next", "›", 1))))
        .when(active, (el) => el.child(this.button(t, "pause", meta.status === "paused" ? "Resume" : "Pause", "plain", (_e, cx) => this.act(cx, [meta.status === "paused" ? "resume" : "pause", "--swarm", meta.id], { title: meta.status === "paused" ? "Swarm resumed" : "Swarm paused" }), true)))
        .when(active, (el) => el.child(this.button(t, "stop", this.confirm === "stop" ? (meta.coordinator_launched ? "Confirm: end all members" : "Confirm: end members, keep your session") : "Stop swarm", "danger", (_e, cx) => {
          if (this.confirm !== "stop") { this.confirm = "stop"; cx.notify(); return; }
          this.confirm = null;
          this.act(cx, ["stop", "--swarm", meta.id], { title: "Swarm stopped" });
        }, true)))
        .when(wide, (el) => el.child(this.button(t, "new", "+ New", "plain", (_e, cx) => { this.mainView = "new"; this.form.folder.set_value(this.lastCwd ?? home()); cx.notify(); }, true))))
      .when(Boolean(meta.objective) && meta.objective !== meta.title, (el) => el.child(div().text_size(12).text_color(t.muted).truncate().child(meta.objective)))
      .when(!wide, (el) => el.child(h_flex().pt(2).gap(2).items_center()
        .child(tab("board", "Board")).child(tab("graph", "Graph")).child(tab("members", `Members ${members}`)).child(tab("config", "Config")).child(tab("swarms", "Swarms"))
        .child(div().flex_1())
        .child(div().id("new-narrow").text_size(11).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => { this.mainView = "new"; this.form.folder.set_value(this.lastCwd ?? home()); cx.notify(); }).child("+ New"))));
  }

  // ---------------------------------------------------------------- board

  post(t, p, isNew) {
    const color = KIND_COLOR[p.kind];
    const dim = p.kind === "system" || p.kind === "assign";
    const row = v_flex().id(`post-${p.seq}`).px(10).py(6).gap(3).rounded(8).flex_none()
      .hover((s) => s.bg(t.hover))
      .child(h_flex().gap(6).items_center()
        .child(this.dot(t, p.from))
        .child(div().text_size(12).font_medium().text_color(t.foreground).child(`@${p.from}`))
        .when(p.kind !== "note", (el) => el.child(this.pill(t, p.kind.toUpperCase(), color ? t[color] : t.dim)))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(t.dim).child(`#${p.seq} · ${fmtTime(p.at)}`)))
      .child(div().pl(14).text_size(12.5).text_color(dim ? t.muted : t.foreground).child(this.words(t, p.text)))
      .when(p.undelivered.length > 0, (el) => el.child(div().pl(14).text_size(11).text_color(t.blocked).child(`not delivered to ${p.undelivered.map((n) => "@" + n).join(" ")}: swarm redeliver`)));
    if (!isNew) return row;
    return v_flex().flex_none().child(h_flex().px(10).h(18).gap(6).items_center()
      .child(div().flex_1().h(1).bg(t.accent)).child(div().text_size(10).font_semibold().text_color(t.accent).child("New")).child(div().flex_1().h(1).bg(t.accent))).child(row);
  }

  approval(t, meta, card, member) {
    const amber = t.blocked;
    return v_flex().id(`approve-${card.name}`).mx(6).my(4).px(10).py(8).gap(5).rounded(8).flex_none().border_1().border_color(amber + "88").bg(amber + "10")
      .child(h_flex().gap(6).items_center()
        .child(this.dot(t, card.name))
        .child(div().text_size(12).font_medium().text_color(t.foreground).child(`@${card.name}`))
        .child(this.pill(t, card.kind === "error" ? "ERROR" : "NEEDS APPROVAL", amber))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(t.dim).child("now")))
      .child(div().pl(14).text_size(12.5).text_color(t.foreground).child(card.text))
      .child(h_flex().pl(14).pt(2).gap(6).items_center()
        .when(card.kind === "blocked", (el) => el
          .child(this.button(t, `ok-${card.name}`, "Approve", "accent", (_e, cx) => this.act(cx, ["approve", "--swarm", meta.id, "--as", "you", card.name], { title: `@${card.name}` }), true))
          .child(this.button(t, `no-${card.name}`, "Deny", "plain", (_e, cx) => this.act(cx, ["deny", "--swarm", meta.id, "--as", "you", card.name], { title: `@${card.name}` }), true)))
        .child(div().id(`pane-${card.name}`).text_size(11.5).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click(() => this.open(member)).child("Open pane")));
  }

  boardView(t, meta, groups) {
    const posts = this.visiblePosts();
    const newAt = firstNew(posts, this.seenAtOpen ?? 0);
    if (posts.length) this.markSeen(posts[posts.length - 1].seq);
    const live = [...groups.active, ...groups.needs_you, ...groups.standing_by];
    const cards = this.filter ? [] : approvalCards(groups);
    const chips = h_flex().px(10).py(6).gap(4).flex_none().flex_wrap().items_center()
      .children(live.map((m) => this.chip(t, `f-${m.name}`, `@${m.name}`, this.filter === m.name, (_e, cx) => { this.filter = this.filter === m.name ? null : m.name; this.toEnd(); cx.notify(); }, `Posts from or to @${m.name}`)))
      .child(div().flex_1())
      .child(this.chip(t, "follow", this.follow ? "Following" : "Follow", this.follow, (_e, cx) => { this.follow = !this.follow; if (this.follow) this.toEnd(); cx.notify(); }, "Keep the newest post in view"));
    const list = v_flex().id("board").flex_1().min_h(0).px(4).overflow_y_scrollbar().track_scroll(this.scroll)
      .on_scroll_wheel((_e, cx) => {
        cx.timer.after(60, (cx) => {
          const s = this.scroll;
          const atEnd = s.offset().y + s.viewport_size().height >= s.content_size().height - 2;
          if (this.follow !== atEnd) { this.follow = atEnd; cx.notify(); }
        });
      })
      .when(posts.length === 0, (el) => el.child(div().p(16).text_size(12).text_color(t.dim).child(this.filter ? `No posts from or to @${this.filter} yet.` : "No posts yet.")))
      .children(posts.map((p, i) => this.post(t, p, i === newAt)))
      .children(cards.map((c) => this.approval(t, meta, c, live.find((m) => m.name === c.name))))
      .when(this.board.bad > 0, (el) => el.child(div().px(10).py(4).text_size(10.5).text_color(t.dim).child(`${this.board.bad} unreadable post${this.board.bad === 1 ? "" : "s"}`)));
    const canPost = ACTIVE.has(meta.status);
    const compose = h_flex().flex_none().h(46).px(8).gap(6).items_center().border_t(1).border_color(t.border)
      .child(this.textInput(t, this.input).flex_1())
      .child(this.posting
        ? svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.working).spin(900)
        : this.button(t, "send", "Post", this.input.value().trim() && canPost ? "primary" : "plain", (_e, cx) => this.send(cx)));
    return v_flex().flex_1().min_h(0).child(chips).child(list).child(compose);
  }

  // ---------------------------------------------------------------- members

  memberCard(t, m, meta) {
    const on = this.selected === m.name;
    const word = m.live ? WORDS[m.status] ?? m.status ?? "starting" : "retired";
    const color = m.live ? t[STATUS_COLOR[m.status]] ?? t.dim : t.dim;
    const active = ACTIVE.has(meta.status);
    const actions = h_flex().pt(6).gap(6).flex_wrap()
      .child(this.button(t, `open-${m.name}`, "Open pane", "plain", (_e, cx) => { this.open(m); cx.notify(); }, true))
      .child(this.button(t, `msg-${m.name}`, "Message", "plain", (_e, cx) => { this.input.set_value(`@${m.name} `); this.mainView = "board"; this.tab = "board"; cx.timer.after(50, () => this.input.focus()); cx.notify(); }, true))
      .when(active && mergeable(this.branchOf(m.name)), (el) => el.child(this.button(t, `merge-${m.name}`, "Merge", "accent", (_e, cx) => this.act(cx, ["merge", "--swarm", meta.id, m.name, "--as", "you"], { title: `Merge @${m.name}` }), true)))
      .when(active && m.live && m.role !== "coordinator", (el) => el.child(this.button(t, `restart-${m.name}`, "Restart", "plain", (_e, cx) => this.act(cx, ["restart", "--swarm", meta.id, m.name], { title: `@${m.name}` }), true)))
      .when(active && m.live && m.role !== "coordinator", (el) => el.child(this.button(t, `rm-${m.name}`, this.confirm === `rm-${m.name}` ? "Confirm remove" : "Remove", "danger", (_e, cx) => {
        if (this.confirm !== `rm-${m.name}`) { this.confirm = `rm-${m.name}`; cx.notify(); return; }
        this.confirm = null;
        this.act(cx, ["remove", "--swarm", meta.id, m.name, "--reason", "removed from the Swarm panel"], { title: `@${m.name} removed` });
      }, true)));
    return v_flex().id(`m-${m.name}`).mx(6).my(2).px(10).py(7).gap(3).rounded(8).flex_none().cursor_pointer()
      .bg(on ? t.raised : t.surface + "00").hover((s) => s.bg(on ? t.raised : t.hover))
      .on_click((_e, cx) => { this.selected = on ? null : m.name; this.confirm = null; cx.notify(); })
      .child(h_flex().gap(6).items_center()
        .child(this.dot(t, m.name))
        .child(div().text_size(12.5).font_medium().text_color(m.live ? t.foreground : t.dim).child(`@${m.name}`))
        .when(m.role !== "worker", (el) => el.child(this.pill(t, m.role, m.role === "coordinator" ? t.accent : t.muted)))
        .when(Boolean(m.harness), (el) => el.child(this.tag(t, m.harness)))
        .when(Boolean(m.model), (el) => el.child(this.tag(t, m.model)))
        .child(div().flex_1())
        .when(m.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)))
        .child(div().text_size(11).text_color(color).child(word)))
      .child(div().pl(14).text_size(11.5).text_color(t.dim).truncate().child([m.task || (m.live ? null : `retired${m.reason ? `: ${m.reason}` : ""}`), "—"].filter(Boolean).join(" · ")))
      .when(Boolean(branchLine(this.branchOf(m.name))), (el) => el.child(div().pl(14).text_size(11).text_color(t[branchColor(this.branchOf(m.name))]).truncate().child(branchLine(this.branchOf(m.name)))))
      .when(on, (el) => el.child(actions));
  }

  membersView(t, meta, groups) {
    const rows = [];
    const liveGroups = [["active", "Active"], ["needs_you", "Needs you"], ["standing_by", "Standing by"]];
    const liveMembers = liveGroups.flatMap(([k]) => groups[k]);
    for (const [key, label] of liveGroups) {
      const ms = groups[key];
      if (!ms.length) continue;
      rows.push(div().px(12).pt(8).pb(2).flex_none().text_size(11).font_medium().text_color(key === "needs_you" ? t.blocked : key === "active" ? t.working : t.dim).child(`${label} ${ms.length}`));
      rows.push(...ms.map((m) => this.memberCard(t, m, meta)));
    }
    if (groups.retired.length) {
      const folded = this.foldRetired ?? true;
      rows.push(h_flex().id("g-retired").px(12).pt(10).pb(2).gap(6).items_center().flex_none().text_size(11).font_medium().cursor_pointer()
        .on_click((_e, cx) => { this.foldRetired = !folded; cx.notify(); })
        .child(div().text_color(t.dim).child(`Retired ${groups.retired.length}`))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).text_color(t.dim)));
      if (!folded) rows.push(...groups.retired.map((m) => this.memberCard(t, m, meta)));
    }
    return v_flex().id("members").flex_1().min_h(0).pb(6).overflow_y_scrollbar()
      .when(liveMembers.length === 0 && !groups.retired.length, (el) => el.child(div().p(16).text_size(12).text_color(t.dim).child("No members yet. The coordinator adds them, or use + Add member.")))
      .children(rows)
      .when(Boolean(this.branches?.integration), (el) => el.child(this.integrationBox(t, meta)));
  }

  /** The integration branch: how far ahead of the base, the PR once opened, Open all panes, Finish → PR. */
  integrationBox(t, meta) {
    const i = this.branches.integration;
    const active = ACTIVE.has(meta.status);
    const unmerged = (this.branches.members ?? []).filter(mergeable).length;
    return v_flex().mx(6).mt(10).px(10).py(8).gap(6).rounded(8).border_1().border_color(t.border).flex_none()
      .child(h_flex().gap(6).items_center()
        .child(div().text_size(11).font_medium().text_color(t.dim).child("Integration"))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(`${i.branch.split("/").pop()} · ${i.ahead_of_base} commit${i.ahead_of_base === 1 ? "" : "s"} ahead of ${i.base ?? "base"}${i.dirty ? " · uncommitted" : ""}`)))
      .when(Boolean(i.pr), (el) => el.child(div().id("pr-link").text_size(11.5).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click(() => { exec("open", [i.pr]).catch(() => {}); }).child(`PR ${i.pr}`)))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(this.button(t, "open-all", "Open all panes", "plain", (_e, cx) => this.act(cx, ["open-all", "--swarm", meta.id], { title: "Open all panes" }), true))
        .when(active, (el) => el.child(this.button(t, "finish", this.confirm === "finish" ? (unmerged ? `Confirm: PR without ${unmerged} unmerged` : "Confirm: push and open PR") : "Finish → PR", unmerged ? "plain" : "accent", (_e, cx) => {
          if (this.confirm !== "finish") { this.confirm = "finish"; cx.notify(); return; }
          this.confirm = null;
          this.act(cx, ["finish", "--swarm", meta.id, "--as", "you", ...(unmerged ? ["--force"] : [])], { title: "Swarm finished" });
        }, true)))
        .when(unmerged > 0, (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`${unmerged} branch${unmerged === 1 ? "" : "es"} not merged`))));
  }

  // ---------------------------------------------------------------- plan editor (New swarm canvas)

  currentPlan() {
    if (this.form.plan) return this.form.plan;
    const tp = this.config.templates.find((x) => x.name === this.form.template);
    return tp ? (tp.plan ?? planFromRosterLite(tp.roster)) : { members: [], edges: [] };
  }

  setPlan(cx, plan) {
    this.form.plan = plan;
    if (this.pe.selected && !plan.members.some((m) => m.name === this.pe.selected)) this.selectNode(cx, null);
    cx.notify();
  }

  selectNode(cx, name) {
    const pe = this.pe;
    if (pe.inputs) { for (const k of ["name", "goal", "model"]) { try { pe.inputs[k].release(); } catch { /* released */ } } pe.inputs = null; }
    pe.selected = name;
    if (!name) return;
    const m = this.currentPlan().members.find((x) => x.name === name);
    if (!m) { pe.selected = null; return; }
    const mk = (placeholder, value) => { const st = InputState.new({ placeholder, value: value ?? "" }); return st; };
    pe.inputs = { name: mk("name", m.name), goal: mk("one line: what this member is for (the coordinator writes the brief)", m.goal), model: mk("model (empty: the harness default)", m.model) };
    pe.inputs.name.on("submit", (_e, cx) => { const next = pe.inputs.name.value().trim(); const plan = setMember(this.currentPlan(), pe.selected, { name: next }); const renamed = plan.members.find((x) => x.name === next); this.form.plan = plan; if (renamed) { pe.pos[next] = pe.pos[pe.selected]; pe.selected = next; } cx.notify(); });
    pe.inputs.goal.on("change", (_e, cx) => { this.form.plan = setMember(this.currentPlan(), pe.selected, { goal: pe.inputs.goal.value() }); cx.notify(); });
    pe.inputs.model.on("change", (_e, cx) => { this.form.plan = setMember(this.currentPlan(), pe.selected, { model: pe.inputs.model.value().trim() }); cx.notify(); });
  }

  planEditor(t) {
    const plan = this.currentPlan();
    const pe = this.pe;
    const z = pe.zoom;
    const roles = this.config.roles.filter((r) => r.name !== "coordinator");
    const { nodes, links } = planToGraph(plan, []);
    const { pos, edges } = graphLayout(nodes, pe.pos, { x0: 24, y0: 20, indent: 48, gapY: 14 });
    const at = (p) => ({ x: pe.pan.x + p.x * z, y: pe.pan.y + p.y * z });
    const W = NODE_W * z, H = 70 * z;
    const edgeEls = edges.map(({ from, to }) => { const e = elbow(at(pos[from]), at(pos[to]), W, H); return div().absolute().left(e.left).top(e.top).w(e.width).h(e.height).border_l(1).border_b(1).border_color(t.accent + "66").rounded_bl(10 * z); });
    const linkEls = links.flatMap((l) => this.linkEls(t, l, at(pos[l.from]), at(pos[l.to]), W, H, z));
    const cards = nodes.map((n) => this.planCard(t, n, at(pos[n.name]), W, H, z));
    const canvas = div().id("plan-canvas").relative().w_full().h(480).overflow_hidden().rounded(8).border_1().border_color(t.border).bg(t.background)
      .on_mouse_down("left", (e, cx) => { pe.panning = { start: e.position, orig: { ...pe.pan } }; this.selectNode(cx, null); cx.notify(); })
      .on_window_mouse_move((e, cx) => {
        if (pe.drag) { const d = pe.drag; const dx = (e.position.x - d.start.x) / z, dy = (e.position.y - d.start.y) / z; if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true; pe.pos[d.name] = { x: d.orig.x + dx, y: d.orig.y + dy }; cx.notify(); }
        else if (pe.panning) { const p = pe.panning; pe.pan = { x: p.orig.x + (e.position.x - p.start.x), y: p.orig.y + (e.position.y - p.start.y) }; cx.notify(); }
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (pe.drag) { if (!pe.drag.moved && pe.drag.name !== "coordinator") this.selectNode(cx, pe.selected === pe.drag.name ? null : pe.drag.name); pe.drag = null; cx.notify(); }
        if (pe.panning) { pe.panning = null; cx.notify(); }
      })
      .on_scroll_wheel((e, cx) => { pe.pan = { x: pe.pan.x + e.delta.x, y: pe.pan.y + e.delta.y }; cx.notify(); })
      .on_pinch((e, cx) => { pe.zoom = Math.min(1.5, Math.max(0.6, pe.zoom * (1 + e.delta))); cx.notify(); })
      .children(edgeEls).children(linkEls).children(cards)
      .when(plan.members.length === 0, (el) => el.child(div().absolute().left(24).top(20 + H + 18).text_size(11.5).text_color(t.dim).child("Add members with the role chips above; connect them in the panel below. Empty: the coordinator works alone.")))
      .child(h_flex().absolute().right(10).bottom(8).gap(4).items_center()
        .child(div().text_size(10.5).text_color(t.dim).child(`${Math.round(z * 100)}%`))
        .child(this.button(t, "pe-fit", "⤢", "plain", (_e, cx) => { pe.pan = { x: 0, y: 0 }; pe.zoom = 1; pe.pos = {}; cx.notify(); }, true)));
    return v_flex().gap(8)
      .child(h_flex().flex_wrap().gap(6).items_center()
        .child(div().text_size(11).text_color(t.dim).child("add:"))
        .children(roles.map((r) => this.chip(t, `pe-add-${r.name}`, `+ ${r.name}`, false, (_e, cx) => { const next = withNode(plan, r.name, { harness: "" }); this.setPlan(cx, next); this.selectNode(cx, next.members[next.members.length - 1].name); }, r.description)))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(t.dim).child("lines: reports to · verifies · merges")))
      .child(canvas)
      .when(Boolean(pe.selected) && Boolean(pe.inputs), (el) => el.child(this.planNodePanel(t, plan)))
      .child(this.templateSaveRow(t, plan));
  }

  linkEls(t, l, a, b, W, H, z) {
    const st = edgeStyle(l.kind);
    const color = t[st.color] + "99";
    const c = connector(a, b, W, H);
    const right = c.side === "right";
    let line = div().absolute().left(c.left).top(c.top).w(c.width).h(c.height).border_color(color);
    line = right ? (c.down ? line.border_t(1).border_r(1).rounded_tr(10 * z) : line.border_b(1).border_r(1).rounded_br(10 * z)) : (c.down ? line.border_t(1).border_l(1).rounded_tl(10 * z) : line.border_b(1).border_l(1).rounded_bl(10 * z));
    const stub = div().absolute().left(c.stubLeft).top(c.stubTop).w(c.stubWidth).h(1).bg(color);
    const label = div().absolute().left(right ? c.left + c.width - 28 * z : c.left - 6).top(c.top + c.height / 2 - 8).px(4).h(14).rounded(4).bg(t.surface).border_1().border_color(color).text_size(8.5 * z).text_color(t[st.color]).flex().items_center().child(st.label);
    return [line, stub, label];
  }

  planCard(t, n, p, W, H, z) {
    const pe = this.pe;
    const on = pe.selected === n.name;
    const fs = (v) => v * z;
    const isC = n.name === "coordinator";
    return v_flex().id(`pc-${n.name}`).absolute().left(p.x).top(p.y).w(W).h(H).px(fs(10)).py(fs(7)).gap(fs(2)).rounded(fs(10)).cursor_pointer()
      .bg(t.surface).border_1().border_color(on ? t.accent : isC ? t.accent + "66" : t.border)
      .on_mouse_down("left", (e, cx) => { pe.drag = { name: n.name, start: e.position, orig: { ...(pe.pos[n.name] ?? { x: (p.x - pe.pan.x) / pe.zoom, y: (p.y - pe.pan.y) / pe.zoom }) }, moved: false }; cx.stop_propagation(); })
      .child(h_flex().gap(fs(6)).items_center()
        .child(this.dot(t, n.name, fs(7)))
        .child(div().text_size(fs(12.5)).font_semibold().truncate().child(`@${n.name}`))
        .child(div().flex_1())
        .child(this.pill(t, n.role, isC ? t.accent : t.muted))
        .when(!isC, (el) => el.child(div().id(`pc-rm-${n.name}`).text_size(fs(12)).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.blocked)).on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.setPlan(cx, withoutNode(this.currentPlan(), n.name)); }).child("×"))))
      .child(div().text_size(fs(10.5)).text_color(t.dim).truncate().child(isC ? "starts first, briefs the members" : [n.harness || "role harness", n.model].filter(Boolean).join(" · ")))
      .when(Boolean(n.goal), (el) => el.child(div().text_size(fs(10.5)).text_color(t.muted).truncate().child(n.goal)));
  }

  planNodePanel(t, plan) {
    const pe = this.pe;
    const name = pe.selected;
    const m = plan.members.find((x) => x.name === name);
    if (!m) return div();
    const others = ["coordinator", ...plan.members.filter((x) => x.name !== name).map((x) => x.name)];
    const reportsTo = plan.edges.find((e) => e.from === name && e.kind === "reports")?.to ?? "coordinator";
    const has = (to, kind) => plan.edges.some((e) => e.from === name && e.to === to && e.kind === kind);
    const row = (label, el) => h_flex().gap(8).items_center().child(div().w(84).text_size(11).text_color(t.dim).child(label)).child(el);
    return v_flex().px(10).py(8).gap(7).rounded(8).bg(t.raised).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(this.textInput(t, pe.inputs.name).w(200))
        .child(div().text_size(10.5).text_color(t.dim).child("Enter renames"))
        .child(div().flex_1())
        .child(this.button(t, "pe-remove", "Remove", "danger", (_e, cx) => this.setPlan(cx, withoutNode(plan, name)), true)))
      .child(row("Role", h_flex().flex_wrap().gap(4).children(this.config.roles.filter((r) => r.name !== "coordinator").map((r) => this.chip(t, `pe-role-${r.name}`, r.name, m.role === r.name, (_e, cx) => this.setPlan(cx, setMember(plan, name, { role: r.name })))))))
      .child(row("Harness", h_flex().flex_wrap().gap(4)
        .child(this.chip(t, "pe-h-default", "role default", !m.harness, (_e, cx) => this.setPlan(cx, setMember(plan, name, { harness: "" }))))
        .children(this.config.harnesses.map((h) => this.chip(t, `pe-h-${h.name}`, h.name, m.harness === h.name, (_e, cx) => this.setPlan(cx, setMember(plan, name, { harness: h.name })), h.virtual ? `${h.base} → ${h.host}` : h.command)))))
      .child(row("Model", this.textInput(t, pe.inputs.model).flex_1()))
      .child(row("Goal", this.textInput(t, pe.inputs.goal).flex_1()))
      .child(row("Reports to", h_flex().flex_wrap().gap(4).children(others.map((o) => this.chip(t, `pe-rep-${o}`, o, reportsTo === o, (_e, cx) => this.setPlan(cx, setReports(plan, name, o)))))))
      .child(row("Verified by", h_flex().flex_wrap().gap(4).children(others.filter((o) => o !== "coordinator").map((o) => this.chip(t, `pe-ver-${o}`, o, has(o, "verifies"), (_e, cx) => this.setPlan(cx, toggleEdge(plan, name, o, "verifies")))))
        .when(others.length <= 1, (el) => el.child(div().text_size(10.5).text_color(t.dim).child("add another member first")))))
      .child(row("Merged by", h_flex().flex_wrap().gap(4).children(others.filter((o) => o !== "coordinator").map((o) => this.chip(t, `pe-mrg-${o}`, o, has(o, "merges"), (_e, cx) => this.setPlan(cx, toggleEdge(plan, name, o, "merges")))))));
  }

  templateSaveRow(t, plan) {
    const pe = this.pe;
    if (!pe.tplName) return h_flex().child(div().id("pe-save").text_size(10.5).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => { pe.tplName = InputState.new({ placeholder: "template name", value: this.form.template && this.config.templates.find((x) => x.name === this.form.template)?.source === "custom" ? this.form.template : "" }); pe.tplName.on("change", (_e, cx) => cx.notify()); cx.timer.after(50, () => pe.tplName?.focus()); cx.notify(); }).child("Save as template"));
    return h_flex().gap(6).items_center()
      .child(this.textInput(t, pe.tplName).w(220))
      .child(this.button(t, "pe-save-go", "Save", "primary", (_e, cx) => { const n = pe.tplName.value().trim(); if (!n) return; this.act(cx, ["templates", "set", n, "--json", JSON.stringify({ description: `${plan.members.length} members, designed on the canvas`, plan })], { title: `Template ${n}`, done: `${n} saved`, then: () => { this.form.template = n; this.form.plan = null; pe.tplName = null; } }); }, true))
      .child(this.button(t, "pe-save-cancel", "Cancel", "plain", (_e, cx) => { pe.tplName = null; cx.notify(); }, true));
  }

  // ---------------------------------------------------------------- graph (spike: a Fleet-style canvas of one swarm)

  loadGraph(id) {
    if (this.graph.id === id) return;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(`swarm.graph.${id}`) ?? "{}"); } catch { saved = {}; }
    this.graph = { ...this.graph, id, pos: saved.pos ?? {}, pan: saved.pan ?? { x: 0, y: 0 }, zoom: saved.zoom ?? 1, drag: null, panning: null, selected: null };
  }

  saveGraph() {
    if (!this.graph.id) return;
    localStorage.setItem(`swarm.graph.${this.graph.id}`, JSON.stringify({ pos: this.graph.pos, pan: this.graph.pan, zoom: this.graph.zoom }));
  }

  /** Nodes: the coordinator and every member known to the registry or the terminals, live or retired. */
  graphNodes(meta, groups) {
    const live = [...groups.active, ...groups.needs_you, ...groups.standing_by];
    const byName = new Map();
    for (const m of live) byName.set(m.name, { ...m, reports_to: meta.members?.[m.name]?.reports_to ?? "coordinator" });
    for (const m of groups.retired) if (!byName.has(m.name)) byName.set(m.name, { ...m, live: false, reports_to: meta.members?.[m.name]?.reports_to ?? "coordinator" });
    for (const [name, rec] of Object.entries(meta.members ?? {})) if (!byName.has(name)) byName.set(name, { name, role: rec.role, harness: rec.harness, model: rec.model, live: false, status: null, task: null, reports_to: rec.reports_to ?? "coordinator" });
    if (!byName.has("coordinator")) byName.set("coordinator", { name: "coordinator", role: "coordinator", live: false, status: null, task: null, reports_to: null });
    return [...byName.values()];
  }

  graphView(t, meta, groups) {
    this.loadGraph(meta.id);
    const g = this.graph;
    const z = g.zoom;
    const liveNodes = this.graphNodes(meta, groups);
    const { nodes, links } = this.livePlan ? planToGraph(this.livePlan, liveNodes) : { nodes: liveNodes, links: [] };
    const { pos, edges } = graphLayout(nodes, g.pos);
    const at = (p) => ({ x: g.pan.x + p.x * z, y: g.pan.y + p.y * z });
    const W = NODE_W * z, H = NODE_H * z;
    const needs = groups.needs_you.length, running = groups.active.length, standing = groups.standing_by.length;
    const fit = (_e, cx) => { g.pan = { x: 0, y: 0 }; g.zoom = 1; this.saveGraph(); cx.notify(); };
    const setZoom = (dz) => (_e, cx) => { g.zoom = Math.min(1.6, Math.max(0.5, Math.round((g.zoom + dz) * 20) / 20)); this.saveGraph(); cx.notify(); };
    const edgeEls = edges.map(({ from, to }) => {
      const e = elbow(at(pos[from]), at(pos[to]), W, H);
      return div().absolute().left(e.left).top(e.top).w(e.width).h(e.height).border_l(1).border_b(1).border_color(t.accent + "66").rounded_bl(10 * z);
    });
    const linkEls = links.flatMap((l) => pos[l.from] && pos[l.to] ? this.linkEls(t, l, at(pos[l.from]), at(pos[l.to]), W, H, z) : []);
    const cards = nodes.map((m) => this.graphCard(t, m, meta, at(pos[m.name]), W, H, z));
    return div().id("graph").relative().flex_1().min_h(0).overflow_hidden().bg(t.background)
      .on_size_change((size, _cx) => { g.size = size; })
      .on_mouse_down("left", (e, cx) => { g.panning = { start: e.position, orig: { ...g.pan } }; g.selected = null; cx.notify(); })
      .on_window_mouse_move((e, cx) => {
        if (g.drag) { const d = g.drag; const dx = (e.position.x - d.start.x) / z, dy = (e.position.y - d.start.y) / z; if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true; g.pos[d.name] = { x: d.orig.x + dx, y: d.orig.y + dy }; cx.notify(); }
        else if (g.panning) { const p = g.panning; g.pan = { x: p.orig.x + (e.position.x - p.start.x), y: p.orig.y + (e.position.y - p.start.y) }; cx.notify(); }
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (g.drag) { if (!g.drag.moved) { g.selected = g.selected === g.drag.name ? null : g.drag.name; } else this.saveGraph(); g.drag = null; cx.notify(); }
        if (g.panning) { g.panning = null; this.saveGraph(); cx.notify(); }
      })
      .on_scroll_wheel((e, cx) => { g.pan = { x: g.pan.x + e.delta.x, y: g.pan.y + e.delta.y }; cx.notify(); })
      .on_pinch((e, cx) => { g.zoom = Math.min(1.6, Math.max(0.5, g.zoom * (1 + e.delta))); cx.notify(); })
      .children(edgeEls)
      .children(linkEls)
      .children(cards)
      .child(h_flex().absolute().left(14).bottom(12).h(30).px(10).gap(10).items_center().rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(11.5)
        .child(div().text_color(t.working).child(`${running} running`))
        .when(needs > 0, (el) => el.child(div().text_color(t.blocked).font_medium().child(`${needs} need${needs === 1 ? "s" : ""} input`)))
        .child(div().text_color(t.dim).child(`${standing} standing by · ${nodes.filter((n) => !n.live).length} retired`)))
      .child(h_flex().absolute().right(14).bottom(12).h(30).px(4).gap(2).items_center().rounded(8).bg(t.surface).border_1().border_color(t.border)
        .child(this.button(t, "zoom-out", "−", "plain", setZoom(-0.1), true))
        .child(div().w(42).text_center().text_size(11).text_color(t.muted).child(`${Math.round(z * 100)}%`))
        .child(this.button(t, "zoom-in", "+", "plain", setZoom(0.1), true))
        .child(this.button(t, "zoom-fit", "⤢", "plain", fit, true)))
      .when(nodes.length <= 1, (el) => el.child(div().absolute().left(32).top(32 + NODE_H + 24).text_size(12).text_color(t.dim).child("Members appear here as the coordinator adds them. Drag cards to arrange, scroll to pan, pinch or ± to zoom.")));
  }

  graphCard(t, m, meta, p, W, H, z) {
    const g = this.graph;
    const on = g.selected === m.name;
    const word = m.planned ? "planned" : m.live ? WORDS[m.status] ?? m.status ?? "starting" : "retired";
    const color = m.planned ? t.dim : m.live ? t[STATUS_COLOR[m.status]] ?? t.dim : t.dim;
    const b = this.branchOf(m.name);
    const active = ACTIVE.has(meta.status);
    const fs = (n) => n * z;
    const actions = h_flex().gap(4).items_center().pt(fs(4))
      .when(m.live, (el) => el.child(this.button(t, `g-open-${m.name}`, "Open", "plain", (_e, cx) => { this.open(m); cx.notify(); }, true)))
      .child(this.button(t, `g-msg-${m.name}`, "Message", "plain", (_e, cx) => { this.input.set_value(`@${m.name} `); this.mainView = "board"; this.tab = "board"; cx.timer.after(50, () => this.input.focus()); cx.notify(); }, true))
      .when(active && mergeable(b), (el) => el.child(this.button(t, `g-merge-${m.name}`, "Merge", "accent", (_e, cx) => this.act(cx, ["merge", "--swarm", meta.id, m.name, "--as", "you"], { title: `Merge @${m.name}` }), true)))
      .when(active && m.live && m.status === "blocked", (el) => el.child(this.button(t, `g-approve-${m.name}`, "Approve", "accent", (_e, cx) => this.act(cx, ["approve", "--swarm", meta.id, m.name], { title: `@${m.name}` }), true)));
    return v_flex().id(`g-${m.name}`).absolute().left(p.x).top(p.y).w(W).min_h(H).px(fs(12)).py(fs(10)).gap(fs(3)).rounded(fs(12)).cursor_pointer()
      .bg(t.surface).border_1().border_color(on ? t.accent : m.status === "blocked" ? t.blocked + "99" : m.status === "working" ? t.working + "66" : t.border)
      .when(Boolean(m.planned), (el) => el.opacity(0.55))
      .shadow_md()
      .on_mouse_down("left", (e, cx) => { g.drag = { name: m.name, start: e.position, orig: { ...(g.pos[m.name] ?? p0(this, m.name, p, g)) }, moved: false }; cx.stop_propagation(); })
      .child(h_flex().gap(fs(6)).items_center()
        .child(div().size(fs(7)).rounded(fs(4)).bg(color).when(m.status === "working", (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 })))
        .child(div().text_size(fs(11)).font_medium().text_color(color).child(word))
        .child(div().flex_1())
        .when(m.role !== "worker", (el) => el.child(this.pill(t, m.role, m.role === "coordinator" ? t.accent : t.muted)))
        .child(div().id(`g-peek-${m.name}`).text_size(fs(12)).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.open(m); }).child("↗")))
      .child(div().text_size(fs(13.5)).font_semibold().truncate().text_color(m.live ? t.foreground : t.dim).child(`@${m.name}`))
      .child(div().text_size(fs(11.5)).text_color(t.muted).truncate().child(m.planned ? (m.goal || "not started yet") : m.task || (m.live ? "—" : `retired${m.reason ? `: ${m.reason}` : ""}`)))
      .child(h_flex().pt(fs(4)).gap(fs(6)).items_center().border_t(1).border_color(t.border)
        .child(div().text_size(fs(10.5)).text_color(t.dim).truncate().child([m.harness, m.model].filter(Boolean).join(" · ") || "—"))
        .child(div().flex_1())
        .when(Boolean(branchLine(b)), (el) => el.child(div().text_size(fs(10.5)).text_color(t[branchColor(b)]).child(branchLine(b)))))
      .when(on, (el) => el.child(actions));
  }

  // ---------------------------------------------------------------- swarms

  swarmsView(t) {
    const all = terminals();
    const row = (m) => {
      const g = groupMembers(all, m.retired ?? [], m.id);
      const st = swarmStatus(m, this.now);
      const n = g.active.length + g.needs_you.length + g.standing_by.length;
      const active = ACTIVE.has(m.status);
      const on = m.id === this.current;
      return v_flex().id(`sw-${m.id}`).mx(6).my(2).px(10).py(7).gap(3).rounded(8).flex_none().cursor_pointer()
        .bg(on ? t.raised : t.surface + "00").hover((s) => s.bg(on ? t.raised : t.hover))
        .on_click((_e, cx) => { this.pick(m.id); cx.spawn(async (cx) => { await this.reload(); cx.notify(); }); })
        .child(h_flex().gap(6).items_center()
          .child(active ? div().size(8).rounded(4).bg(t[st.color]) : div().text_size(11).text_color(t[st.color]).child(m.status === "done" ? "✓" : "■"))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(m.title || m.id))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(`${st.word} · ${duration(st.since)}${active ? "" : " ago"}`)))
        .child(div().pl(14).text_size(11).text_color(t.dim).truncate().child(`${base(m.cwd) || "~"} · ${n} member${n === 1 ? "" : "s"}${g.needs_you.length ? ` · ${g.needs_you.length} blocked` : ""}`))
        .when(on && active, (el) => el.child(h_flex().pl(14).pt(5).gap(6)
          .child(this.button(t, `sw-open-${m.id}`, "Open board", "plain", (_e, cx) => { this.mainView = "board"; this.tab = "board"; cx.notify(); }, true))
          .child(this.button(t, `sw-pause-${m.id}`, m.status === "paused" ? "Resume" : "Pause", "plain", (_e, cx) => this.act(cx, [m.status === "paused" ? "resume" : "pause", "--swarm", m.id], { title: m.title }), true))
          .child(this.button(t, `sw-stop-${m.id}`, this.confirm === `stop-${m.id}` ? "Confirm stop" : "Stop", "danger", (_e, cx) => {
            if (this.confirm !== `stop-${m.id}`) { this.confirm = `stop-${m.id}`; cx.notify(); return; }
            this.confirm = null;
            this.act(cx, ["stop", "--swarm", m.id], { title: `${m.title} stopped` });
          }, true))));
    };
    const live = this.swarms.filter((m) => ACTIVE.has(m.status));
    const done = this.swarms.filter((m) => !ACTIVE.has(m.status));
    return v_flex().id("swarms").flex_1().min_h(0).pb(6).overflow_y_scrollbar()
      .child(h_flex().px(12).pt(8).pb(2).items_center().child(div().text_size(11).font_medium().text_color(t.working).child(`Active ${live.length}`)).child(div().flex_1())
        .child(div().id("sw-new").text_size(11).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => { this.mainView = "new"; this.form.folder.set_value(this.lastCwd ?? home()); cx.notify(); }).child("+ New")))
      .when(live.length === 0, (el) => el.child(div().px(16).py(6).text_size(12).text_color(t.dim).child("No running swarm.")))
      .children(live.map(row))
      .when(done.length > 0, (el) => el.child(h_flex().px(12).pt(12).pb(2).items_center().child(div().text_size(11).font_medium().text_color(t.dim).child(`Finished ${done.length}`)).child(div().flex_1())
        .child(div().id("sw-clear").text_size(11).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => this.act(cx, ["archive", "--finished"], { title: "Finished swarms cleared" })).child("Clear finished"))))
      .children(done.map(row))
      .child(div().px(12).pt(10).text_size(10.5).text_color(t.dim).child("Board history in ~/.herdr/swarms/"));
  }

  // ---------------------------------------------------------------- new swarm

  newSwarmView(t) {
    const rows = this.rosterRows() ?? [];
    const templates = this.config.templates;
    const setCount = (role, delta) => (_e, cx) => {
      const next = (this.form.roster ?? rows).map((r) => (r.role === role ? { ...r, count: Math.max(0, Math.min(20, r.count + delta)) } : r));
      this.form.roster = next;
      cx.notify();
    };
    const rosterRow = (r) => h_flex().px(10).h(34).gap(8).items_center().border_b(1).border_color(t.border)
      .child(this.dot(t, r.role))
      .child(div().w(90).text_size(12.5).font_medium().text_color(r.count ? t.foreground : t.dim).child(r.role))
      .child(this.tag(t, r.harness))
      .when(Boolean(r.model), (el) => el.child(this.tag(t, r.model)))
      .child(div().flex_1())
      .child(this.button(t, `minus-${r.role}`, "−", "plain", setCount(r.role, -1), true))
      .child(div().w(22).text_center().text_size(12.5).child(String(r.count)))
      .child(this.button(t, `plus-${r.role}`, "+", "plain", setCount(r.role, 1), true));
    const total = this.currentPlan().members.length + 1;
    return v_flex().id("new").flex_1().min_h(0).overflow_y_scrollbar().px(18).pt(14).pb(16).gap(12)
      .child(h_flex().items_center().child(div().flex_1().text_size(16).font_semibold().child("New swarm"))
        .when(Boolean(this.meta()), (el) => el.child(div().id("new-cancel").text_size(11.5).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.mainView = "board"; cx.notify(); }).child("Cancel"))))
      .child(div().text_size(12).text_color(t.muted).child("The coordinator starts first in its own tab, then adds the members from the roster."))
      .child(this.field(t, "Task", Textarea.new(this.form.task).w_full().min_h(90).p(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(this.field(t, "Folder", this.textInput(t, this.form.folder), div().text_size(10.5).text_color(t.dim).child("last focused terminal")))
      .child(this.field(t, "Template", this.config.loaded
        ? h_flex().flex_wrap().gap(6).children(templates.map((tp) => this.chip(t, `tp-${tp.name}`, tp.name, this.form.template === tp.name, (_e, cx) => { this.form.template = tp.name; this.form.roster = null; this.form.plan = null; this.pe.pos = {}; this.pe.selected = null; cx.notify(); }, tp.description)))
        : div().text_size(12).text_color(t.dim).child(this.config.error ?? "loading…")))
      .child(this.field(t, "Swarm", this.planEditor(t), div().id("roles-link").text_size(10.5).text_color(t.accent).cursor_pointer().on_click((_e, cx) => { this.side = "config"; this.tab = "config"; cx.notify(); }).child("Edit roles in Config")))
      .child(this.field(t, "Harness for this swarm", h_flex().flex_wrap().gap(6)
        .child(this.chip(t, "ha-role", "per role", this.form.harnessAll === null, (_e, cx) => { this.form.harnessAll = null; cx.notify(); }, "each role's own harness, or the template default"))
        .children(this.config.harnesses.filter((h) => h.virtual).map((h) => this.chip(t, `ha-${h.name}`, `all on ${h.name}`, this.form.harnessAll === h.name, (_e, cx) => { this.form.harnessAll = h.name; cx.notify(); }, `${h.base} → ${h.host} · this run only; roles and templates stay as they are`)))
        .when(!this.config.harnesses.some((h) => h.virtual), (el) => el.child(div().text_size(11).text_color(t.dim).child("no virtual harnesses yet"))), this.manageLink(t, "manage-new")))
      .child(h_flex().gap(16).items_center()
        .child(this.check(t, "own-tab", this.form.ownTab, "open in its own tab", (_e, cx) => { this.form.ownTab = !this.form.ownTab; cx.notify(); }))
        .child(this.check(t, "worktrees", this.form.worktrees, "git worktree per member", (_e, cx) => { this.form.worktrees = !this.form.worktrees; cx.notify(); }).tooltip("Each member works on its own branch; the swarm ends with a pull request. Ignored outside a git repository."))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(`${total} member${total === 1 ? "" : "s"}`))
        .child(this.form.starting
          ? svg("mods/workspace-chrome/spinner.svg").size(16).text_color(t.working).spin(900)
          : this.button(t, "start", "Start swarm", this.form.task.value().trim() ? "primary" : "plain", (_e, cx) => this.startSwarm(cx))));
  }

  // ---------------------------------------------------------------- config

  openEditor(cx, name) {
    this.closeEditor();
    const r = name ? this.config.roles.find((x) => x.name === name) : null;
    const mk = (placeholder, value) => { const st = InputState.new({ placeholder, value: value ?? "" }); st.on("change", (_e, cx) => cx.notify()); return st; };
    this.editor = {
      role: name,
      isNew: !name,
      name: mk("role name (a-z, 0-9, -, _)", name ?? ""),
      model: mk("model (empty: the harness default)", r?.model),
      args: mk("extra launch args", r?.args),
      desc: mk("one line: what this role does", r?.description),
      count: mk("1", String(r?.count ?? 1)),
      prompt: TextareaState.new({ placeholder: "The role prompt. The swarm protocol is appended automatically.", value: r?.prompt ?? "", rows: 7 }),
      harness: r?.harness ?? "claude",
      reportsTo: r?.reports_to ?? "coordinator",
      autoEdits: Boolean(r?.auto_approve_edits),
      autoShell: Boolean(r?.auto_approve_shell),
      source: r?.source ?? "custom",
      busy: false,
    };
    this.editor.prompt.on("change", (_e, cx) => cx.notify());
    this.expanded = name ?? "__new__";
    cx.timer.after(50, () => (this.editor.isNew ? this.editor.name : this.editor.prompt).focus());
  }

  closeEditor() {
    if (!this.editor) return;
    for (const k of ["name", "model", "args", "desc", "count", "prompt"]) { try { this.editor[k].release(); } catch { /* released */ } }
    this.editor = null;
    this.expanded = null;
  }

  roleEditor(t) {
    const e = this.editor;
    const name = e.isNew ? e.name.value().trim() : e.role;
    const others = this.config.roles.filter((r) => r.name !== name && r.name !== "coordinator").map((r) => r.name);
    const save = (_ev, cx) => {
      const json = JSON.stringify({ harness: e.harness, model: e.model.value().trim(), args: e.args.value().trim(), description: e.desc.value().trim(), prompt: e.prompt.value(), count: Number(e.count.value().trim() || 1), reports_to: e.reportsTo, auto_approve_edits: e.autoEdits, auto_approve_shell: e.autoShell });
      this.act(cx, ["config", "set", name, "--json", json], { title: "Swarm config", done: `${name} saved`, then: () => this.closeEditor() });
    };
    return v_flex().mx(6).mb(6).px(10).py(10).gap(10).rounded(8).bg(t.raised).border_1().border_color(t.border)
      .when(e.isNew, (el) => el.child(this.field(t, "Name", this.textInput(t, e.name))))
      .child(h_flex().gap(10)
        .child(div().w(70).child(this.field(t, "Members", this.textInput(t, e.count))))
        .when(name !== "coordinator", (el) => el.child(div().flex_1().child(this.field(t, "Reports to", h_flex().flex_wrap().gap(4).pt(5)
          .children(["coordinator", ...others].map((n) => this.chip(t, `rep-${n}`, n, e.reportsTo === n, (_e, cx) => { e.reportsTo = n; cx.notify(); }))))))))
      .child(this.field(t, "Harness", h_flex().flex_wrap().gap(6).children(harnessChips(this.config.harnesses).map((h) => this.chip(t, `h-${h.name}`, h.label, e.harness === h.name, (_e, cx) => { e.harness = h.name; cx.notify(); }, h.tooltip)))
        .when(!harnessChips(this.config.harnesses).some((h) => h.name === e.harness), (el) => el.child(this.pill(t, `${e.harness}: missing`, t.blocked))), this.manageLink(t, "manage-editor")))
      .child(h_flex().gap(10).child(div().flex_1().child(this.field(t, "Model", this.textInput(t, e.model)))).child(div().flex_1().child(this.field(t, "Args", this.textInput(t, e.args)))))
      .child(this.field(t, "Description", this.textInput(t, e.desc)))
      .child(this.field(t, "Role prompt", Textarea.new(e.prompt).w_full().min_h(110).p(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground), div().text_size(10.5).text_color(t.dim).child(FIELD_VARS)))
      .child(h_flex().gap(14).items_center()
        .child(this.check(t, "auto-edits", e.autoEdits, "auto-approve edits", (_e, cx) => { e.autoEdits = !e.autoEdits; cx.notify(); }))
        .child(this.check(t, "auto-shell", e.autoShell, "auto-approve shell", (_e, cx) => { e.autoShell = !e.autoShell; cx.notify(); })))
      .child(h_flex().gap(8).items_center()
        .when(!e.isNew && e.source === "custom", (el) => el.child(["coordinator", "worker", "verifier", "monitor"].includes(e.role)
          ? this.button(t, "reset", "Reset to default", "danger", (_e, cx) => this.act(cx, ["config", "reset", e.role], { title: "Swarm config", done: `${e.role} is back to the default`, then: () => this.closeEditor() }), true)
          : this.button(t, "delete", this.confirm === "delete-role" ? "Confirm delete" : "Delete role", "danger", (_e, cx) => { if (this.confirm !== "delete-role") { this.confirm = "delete-role"; cx.notify(); return; } this.confirm = null; this.act(cx, ["config", "rm", e.role], { title: "Swarm config", done: `${e.role} removed`, then: () => this.closeEditor() }); }, true)))
        .child(div().flex_1())
        .child(this.button(t, "cancel", "Cancel", "plain", (_e, cx) => { this.closeEditor(); cx.notify(); }, true))
        .child(this.button(t, "save", "Save", "primary", save, true)));
  }

  templatesSection(t) {
    const rows = this.config.templates.map((tp) => {
      const setCount = (role, delta) => (_e, cx) => {
        const roster = tp.roster.map((r) => (r.role === role ? { ...r, count: r.count + delta } : r)).filter((r) => r.count > 0);
        this.act(cx, ["templates", "set", tp.name, "--json", JSON.stringify({ description: tp.description, roster })], { title: `Template ${tp.name}` });
      };
      const addRole = (role) => (_e, cx) => this.act(cx, ["templates", "set", tp.name, "--json", JSON.stringify({ description: tp.description, roster: [...tp.roster, { role, count: 1 }] })], { title: `Template ${tp.name}` });
      const missing = this.config.roles.filter((r) => r.name !== "coordinator" && !tp.roster.some((x) => x.role === r.name)).map((r) => r.name);
      const on = this.expandedTemplate === tp.name;
      return v_flex().id(`tp-${tp.name}`).mx(6).my(2).px(10).py(6).gap(4).rounded(8).flex_none().cursor_pointer().hover((s) => s.bg(t.hover)).bg(on ? t.raised : t.surface + "00")
        .on_click((_e, cx) => { this.expandedTemplate = on ? null : tp.name; cx.notify(); })
        .child(h_flex().gap(6).items_center()
          .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(tp.name))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child((tp.roster.map((r) => `${r.role} ×${r.count}`).join(" · ") || "coordinator only") + (tp.default_harness ? ` · ${tp.default_harness}` : "")))
          .when(Boolean(tp.plan), (el) => el.child(this.pill(t, "plan", t.accent)))
          .child(div().text_size(10.5).text_color(t.dim).child(tp.source)))
        .when(on && Boolean(tp.plan), (el) => el.child(div().pt(4).text_size(11).text_color(t.dim).child(`Designed on the canvas: ${tp.plan.members.map((m) => `@${m.name}`).join(", ")}. Edit it in New swarm (pick this template, change it, Save as template); the counters below would drop its wiring.`)))
        .when(on && !tp.plan, (el) => el.child(v_flex().pt(4).gap(4)
          .children(tp.roster.map((r) => h_flex().gap(6).items_center()
            .child(div().w(90).text_size(12).child(r.role))
            .child(this.button(t, `tp-minus-${tp.name}-${r.role}`, "−", "plain", setCount(r.role, -1), true))
            .child(div().w(22).text_center().text_size(12).child(String(r.count)))
            .child(this.button(t, `tp-plus-${tp.name}-${r.role}`, "+", "plain", setCount(r.role, 1), true))))
          .when(missing.length > 0, (el) => el.child(h_flex().flex_wrap().gap(4).items_center().child(div().text_size(11).text_color(t.dim).child("add role:"))
            .children(missing.map((role) => this.chip(t, `tp-add-${tp.name}-${role}`, `+ ${role}`, false, addRole(role))))))
          .child(h_flex().flex_wrap().gap(4).items_center().child(div().text_size(11).text_color(t.dim).child("default harness:").tooltip("roles set to \"template default\" use it"))
            .child(this.chip(t, `tp-dh-${tp.name}-none`, "none (claude)", !tp.default_harness, (_e, cx) => this.act(cx, ["templates", "set", tp.name, "--json", JSON.stringify({ default_harness: "" })], { title: `Template ${tp.name}` })))
            .children(this.config.harnesses.filter((h) => h.virtual).map((h) => this.chip(t, `tp-dh-${tp.name}-${h.name}`, h.name, tp.default_harness === h.name, (_e, cx) => this.act(cx, ["templates", "set", tp.name, "--json", JSON.stringify({ default_harness: h.name })], { title: `Template ${tp.name}` }), `${h.base} → ${h.host}`)))
            .when(Boolean(tp.default_harness) && !this.config.harnesses.some((h) => h.name === tp.default_harness), (el) => el.child(this.pill(t, `${tp.default_harness}: missing`, t.blocked))))
          .when(tp.source === "custom", (el) => el.child(h_flex().child(this.button(t, `tp-rm-${tp.name}`, ["feature-team", "pair", "solo"].includes(tp.name) ? "Reset to default" : this.confirm === `tp-rm-${tp.name}` ? "Confirm delete" : "Delete template", "danger", (_e, cx) => { const builtin = ["feature-team", "pair", "solo"].includes(tp.name); if (!builtin && this.confirm !== `tp-rm-${tp.name}`) { this.confirm = `tp-rm-${tp.name}`; cx.notify(); return; } this.confirm = null; this.act(cx, ["templates", "rm", tp.name], { title: builtin ? `Template ${tp.name} reset` : `Template ${tp.name} removed` }); }, true))))));
    });
    const newRow = this.newTemplate
      ? h_flex().mx(6).my(2).px(10).h(34).gap(6).items_center()
        .child(this.textInput(t, this.newTemplate).flex_1())
        .child(this.button(t, "tp-create", "Create", "primary", (_e, cx) => { const n = this.newTemplate.value().trim(); if (!n) return; this.act(cx, ["templates", "set", n, "--json", JSON.stringify({ description: "", roster: [] })], { title: `Template ${n}`, then: () => { this.newTemplate = null; } }); }, true))
        .child(this.button(t, "tp-cancel", "Cancel", "plain", (_e, cx) => { this.newTemplate = null; cx.notify(); }, true))
      : h_flex().id("tp-new").mx(6).px(10).h(28).items_center().rounded(8).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.newTemplate = InputState.new({ placeholder: "template name" }); this.newTemplate.on("change", (_e, cx) => cx.notify()); cx.timer.after(50, () => this.newTemplate?.focus()); cx.notify(); }).child("+ New template");
    return v_flex().flex_none().child(div().px(12).pt(12).pb(2).text_size(11).font_medium().text_color(t.dim).child("Templates")).children(rows).child(newRow);
  }

  configView(t) {
    const rows = roleRows(this.config.roles, this.config.harnesses);
    const roleRow = (r) => {
      const on = this.expanded === r.name;
      return v_flex().flex_none()
        .child(h_flex().id(`role-${r.name}`).mx(6).my(1).px(10).h(32).gap(8).rounded(8).items_center().cursor_pointer()
          .bg(on ? t.raised : t.surface + "00").hover((s) => s.bg(on ? t.raised : t.hover))
          .on_click((_e, cx) => { if (on) this.closeEditor(); else this.openEditor(cx, r.name); cx.notify(); })
          .child(svg(`mods/workspace-chrome/chevron-${on ? "down" : "right"}.svg`).size(11).text_color(t.dim))
          .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(r.name))
          .child(this.pill(t, r.harness, !r.known ? t.blocked : r.installed ? t.accent : t.working))
          .when(Boolean(r.model), (el) => el.child(this.tag(t, r.model)))
          .child(div().flex_1())
          .child(div().text_size(10.5).text_color(t.dim).child(`×${r.count ?? 1} · ${r.source}`)))
        .when(on && this.editor, (el) => el.child(this.roleEditor(t)));
    };
    return v_flex().id("config").flex_1().min_h(0).pb(8).overflow_y_scrollbar()
      .child(h_flex().px(12).pt(8).pb(2).items_center().child(div().text_size(11).font_medium().text_color(t.dim).child("Roles")).child(div().flex_1())
        .child(div().id("role-add").text_size(11).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click((_e, cx) => { if (this.expanded === "__new__") this.closeEditor(); else this.openEditor(cx, null); cx.notify(); }).child("+ Add role")))
      .when(!this.config.loaded, (el) => el.child(div().px(16).text_size(12).text_color(this.config.error ? t.blocked : t.dim).child(this.config.error ?? "loading…")))
      .when(this.expanded === "__new__" && Boolean(this.editor), (el) => el.child(this.roleEditor(t)))
      .children(rows.map(roleRow))
      .when(this.config.loaded, (el) => el.child(this.templatesSection(t)))
      .child(h_flex().px(12).pt(10).gap(8).items_center().child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child("Files: ~/.herdr/swarm/roles/<role>.md · templates/<name>.json · ~/.herdr/harnesses/<name>.toml")).child(this.manageLink(t, "manage-config")));
  }

  // ---------------------------------------------------------------- right column / side tabs

  sideTabs(t, meta, groups) {
    const members = groups.active.length + groups.needs_you.length + groups.standing_by.length;
    const tab = (id, label) => div().id(`side-${id}`).px(9).h(24).rounded(6).flex().items_center().text_size(11.5).cursor_pointer()
      .bg(this.side === id ? t.raised : t.chrome + "00").text_color(this.side === id ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.side = id; if (id === "config") cx.spawn(async (cx) => { await this.loadConfig(); cx.notify(); }); cx.notify(); }).child(label);
    return h_flex().flex_none().px(8).h(40).gap(2).items_center().border_b(1).border_color(t.border)
      .child(tab("members", `Members ${members}`)).child(tab("config", "Config")).child(tab("swarms", "Swarms"))
      .child(div().flex_1())
      .when(meta && ACTIVE.has(meta.status), (el) => el.child(this.button(t, "add-member", "+ Add member", "plain", () => openOverlay({ mod: "swarm", kind: "dialog", width: 560, height: 520, props: { view: "add", swarm: meta.id } }), true)));
  }

  sideBody(t, meta, groups) {
    if (this.side === "config") return this.configView(t);
    if (this.side === "swarms") return this.swarmsView(t);
    return meta ? this.membersView(t, meta, groups) : div().p(16).text_size(12).text_color(t.dim).child("No swarm yet.");
  }

  // ---------------------------------------------------------------- dialogs and small views

  initAdd(cx) {
    this.add = {
      name: InputState.new({ placeholder: "name (a-z, 0-9, -, _)" }),
      model: InputState.new({ placeholder: "model (empty: the role's)" }),
      brief: TextareaState.new({ placeholder: "Goal, the files it owns, the files it must not touch, what done means, the verify command, the other members' names.", rows: 8 }),
      role: "worker",
      harness: null,
      busy: false,
    };
    for (const st of [this.add.name, this.add.model, this.add.brief]) st.on("change", (_e, cx) => cx.notify());
    cx.spawn(async (cx) => { await this.loadConfig(); cx.notify(); cx.timer.after(50, () => this.add.name.focus()); });
  }

  addView(t) {
    const a = this.add;
    const id = props()?.swarm;
    const roles = this.config.roles.filter((r) => r.name !== "coordinator");
    const submit = (_e, cx) => {
      const name = a.name.value().trim();
      const brief = a.brief.value().trim();
      if (!name || !brief || a.busy) return;
      a.busy = true;
      const args = ["add", "--swarm", id, name, "--role", a.role, ...(a.harness ? ["--harness", a.harness] : []), ...(a.model.value().trim() ? ["--model", a.model.value().trim()] : []), "--", brief];
      cx.spawn(async (cx) => {
        try {
          const r = await this.cli(args);
          if (r.code !== 0) notify({ title: "Swarm: could not add", body: (r.stderr || r.stdout).trim(), level: "error" });
          else { notify({ title: "Member added", body: r.stdout.trim(), level: "success" }); closeOverlay(props().overlay); }
        } catch (e) { notify({ title: "Swarm: could not add", body: String(e.message ?? e), level: "error" }); }
        a.busy = false;
        cx.notify();
      });
    };
    return v_flex().id("add").track_focus(this.handle).w_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Add member")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(h_flex().gap(10).child(div().flex_1().child(this.field(t, "Name", this.textInput(t, a.name)))).child(div().flex_1().child(this.field(t, "Model override", this.textInput(t, a.model)))))
      .child(this.field(t, "Role", this.config.loaded
        ? h_flex().flex_wrap().gap(6).children(roles.map((r) => this.chip(t, `ar-${r.name}`, `${r.name} · ${r.harness}`, a.role === r.name, (_e, cx) => { a.role = r.name; cx.notify(); }, r.description)))
        : div().text_size(12).text_color(t.dim).child(this.config.error ?? "loading…")))
      .child(this.field(t, "Harness override", h_flex().flex_wrap().gap(6)
        .child(this.chip(t, "ah-role", "role default", a.harness === null, (_e, cx) => { a.harness = null; cx.notify(); }))
        .children(this.config.harnesses.map((h) => this.chip(t, `ah-${h.name}`, h.name, a.harness === h.name, (_e, cx) => { a.harness = h.name; cx.notify(); }, h.command)))))
      .child(this.field(t, "Brief", Textarea.new(a.brief).w_full().min_h(140).p(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(h_flex().gap(8).items_center().child(div().flex_1())
        .when(a.busy, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(14).text_color(t.working).spin(900)))
        .child(this.button(t, "add-cancel", "Cancel", "plain", () => closeOverlay(props().overlay)))
        .child(this.button(t, "add-go", "Add", "primary", submit)));
  }

  switchView(t) {
    const p = props() ?? {};
    const all = terminals();
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.5)
      .child(div().px(9).pt(4).pb(5).text_size(11).text_color(t.dim).child("Swarms"))
      .children(this.swarmsFor(p).map((m) => {
        const g = groupMembers(all, m.retired ?? [], m.id);
        const st = swarmStatus(m, Date.now());
        return h_flex().id(`pick-${m.id}`).h(38).px(9).gap(8).rounded(7).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
          .when(m.id === p.swarm, (el) => el.bg(t.raised))
          .on_click(() => { setShared("swarm.pick", m.id); closeOverlay(p.overlay); })
          .child(div().size(8).rounded(4).bg(t[st.color]))
          .child(v_flex().flex_1().min_w(0).child(div().truncate().text_color(t.foreground).child(m.title || m.id)).child(div().text_size(10.5).text_color(t.dim).child(`${st.word} · ${g.active.length + g.needs_you.length + g.standing_by.length} members`)));
      }));
  }

  // The popup copy has no swarm list of its own: read swarm.json files synchronously is not possible, so the pane publishes them.
  swarmsFor() { return shared("swarm.list") ?? []; }

  sidebarView(t) {
    const all = terminals();
    const list = this.swarms.filter((m) => ACTIVE.has(m.status));
    let active = 0; let blocked = 0;
    for (const m of list) { const g = groupMembers(all, m.retired ?? [], m.id); active += g.active.length; blocked += g.needs_you.length; }
    return h_flex().id("swarm-side").size_full().px(10).gap(8).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => cx.spawn(async () => { try { await this.cli(["open", "--tab"]); } catch (e) { notify({ title: "Swarm", body: String(e.message ?? e), level: "error" }); } }))
      .child(svg("mods/swarm/icon.svg").size(14).flex_none().text_color(t.muted))
      .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Swarm"))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(list.length ? `${list.length} active` : "no swarm"))
      .when(blocked > 0, (el) => el.child(this.pill(t, `${blocked} blocked`, t.blocked)))
      .when(blocked === 0 && active > 0, (el) => el.child(div().text_size(11).text_color(t.working).child(`${active} working`)));
  }

  empty(t) {
    return v_flex().w_full().items_center().justify_center().gap(6).p(16)
      .child(svg("mods/swarm/icon.svg").size(24).text_color(t.dim))
      .child(div().text_size(13).font_semibold().child("No swarm yet"))
      .child(div().text_size(12).text_color(t.muted).text_center().child("Describe a task below, or type /swarm <task> in a Claude Code session inside Herdr."));
  }

  // ---------------------------------------------------------------- render

  render(cx) {
    const t = theme();
    const view = props()?.view;
    if (view === "add") return this.addView(t);
    if (view === "switch") return this.switchView(t);
    if (view === "sidebar") return this.sidebarView(t);
    const fc = focused()?.cwd;
    if (fc) this.lastCwd = fc;
    // Other copies (popup, sidebar) read the swarm list this copy keeps.
    const published = shared("swarm.list");
    if (!published || published.length !== this.swarms.length || published.some((m, i) => m.id !== this.swarms[i]?.id || m.status !== this.swarms[i]?.status)) setShared("swarm.list", this.swarms.map((m) => ({ id: m.id, title: m.title, status: m.status, created: m.created, finished: m.finished, retired: m.retired ?? [] })));
    const rev = shared("harnesses.rev");
    if (rev && rev !== this.harnessRev) { this.harnessRev = rev; cx.spawn(async (cx) => { await this.loadConfig(); cx.notify(); }); }
    const picked = shared("swarm.pick");
    if (picked && picked !== this.current && this.swarms.some((m) => m.id === picked)) { setShared("swarm.pick", null); this.pick(picked); cx.spawn(async (cx) => { await this.reload(); cx.notify(); }); }
    const root = v_flex().id("root").size_full().min_h(0).bg(t.surface).text_color(t.foreground)
      .on_size_change((size, cx) => { const w = Math.round(size.width); if (w !== this.width) { this.width = w; cx.notify(); } });
    const wide = (this.width ?? 0) >= WIDE;
    const meta = this.meta();
    const groups = meta ? groupMembers(terminals(), meta.retired ?? [], meta.id) : { active: [], needs_you: [], standing_by: [], retired: [] };
    if (meta) this.watchBlocked(meta, groups);
    const showNew = this.mainView === "new" || !meta;
    const main = showNew ? v_flex().flex_1().min_h(0).when(!meta, (el) => el.child(this.empty(t))).child(this.newSwarmView(t)) : this.mainView === "graph" ? this.graphView(t, meta, groups) : this.boardView(t, meta, groups);
    if (wide) {
      return root
        .when(Boolean(meta), (el) => el.child(this.header(t, meta, groups, true)))
        .child(h_flex().flex_1().min_h(0).items_start()
          .child(v_flex().flex_1().h_full().min_w(0).min_h(0).child(main))
          .child(div().w(1).h_full().flex_none().bg(t.border))
          .child(v_flex().w(SIDE).h_full().flex_none().min_h(0).child(this.sideTabs(t, meta, groups)).child(this.sideBody(t, meta, groups))));
    }
    if (showNew) return root.when(Boolean(meta), (el) => el.child(this.header(t, meta, groups, false))).child(main);
    const body = this.tab === "members" ? this.membersView(t, meta, groups) : this.tab === "config" ? this.configView(t) : this.tab === "swarms" ? this.swarmsView(t) : this.tab === "graph" ? this.graphView(t, meta, groups) : this.boardView(t, meta, groups);
    return root.child(this.header(t, meta, groups, false))
      .when(this.tab === "members" && ACTIVE.has(meta.status), (el) => el.child(h_flex().px(8).h(34).items_center().border_b(1).border_color(t.border).child(div().flex_1()).child(this.button(t, "add-member-n", "+ Add member", "plain", () => openOverlay({ mod: "swarm", kind: "dialog", width: 560, height: 520, props: { view: "add", swarm: meta.id } }), true))))
      .child(body);
  }
}
