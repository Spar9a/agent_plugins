// Swarm: the live board and the members of a swarm run by the `swarm` CLI.
// Reads ~/.herdr/swarms/<id>/{swarm.json,board.jsonl} and the swarm.* labels on
// herdr-core terminals. Posts as @you through the CLI, which routes @mentions.
// Props: { swarm?: id } for a pane or tab; { view: "menu", member, swarm } for the popup.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { terminals, panes, focused, run, theme, props, home, exec, readTextFile, watchFolder, notify, openOverlay, closeOverlay, shared, setShared, checking } from "herdr";
import * as fs from "fs/promises";
import { parseBoard, groupMembers, filterPosts, colorFor, duration, splitMentions, firstNew, roleRows } from "./logic.js";

const WIDE = 800; // px: a tab's width, where board and members sit side by side
const KIND_COLOR = { done: "done", blocked: "blocked", question: "blocked", contract: "working", need: "working" };
const GROUPS = [["active", "Active"], ["needs_you", "Needs you"], ["standing_by", "Standing by"], ["retired", "Retired"]];
const WORDS = { working: "working", blocked: "needs you", error: "error", idle: "idle", done: "finished" };
const fmtTime = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, "0"); return `${p(d.getHours())}:${p(d.getMinutes())}`; };

export default class Swarm extends View {
  init(_props, cx) {
    this.root = `${home()}/.herdr/swarms`;
    this.swarms = [];
    this.current = props()?.swarm ?? null;
    this.board = { posts: [], bad: 0 };
    this.tab = props()?.tab ?? localStorage.getItem("swarm.tab") ?? "board";
    this.filter = null;
    this.follow = true;
    this.posting = false;
    this.foldRetired = true;
    this.confirmRetire = false;
    this.now = Date.now();
    this.seenAtOpen = null;
    this.handle = cx.focus_handle();
    this.config = { roles: [], harnesses: [], loaded: false, error: null };
    this.configHome = `${home()}/.herdr/swarm`;
    if (props()?.view === "menu") return;
    if (props()?.view === "role") { this.initRole(cx); return; }
    this.scroll = ScrollHandle.new();
    this.startInput = InputState.new({ placeholder: "Describe the task for a new swarm…" });
    this.startInput.on("submit", (_e, cx) => this.startSwarm(cx));
    this.startInput.on("change", (_e, cx) => cx.notify());
    this.starting = false;
    this.input = InputState.new({ placeholder: "Message the swarm… (@name to address, @all for everyone)" });
    this.input.on("submit", (_e, cx) => this.send(cx));
    this.input.on("change", (_e, cx) => cx.notify());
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

  // The newest swarm.json first; the shown board.
  async reload() {
    let dirs = [];
    try { dirs = await fs.readdir(this.root); } catch { dirs = []; }
    const metas = [];
    for (const d of dirs) {
      const txt = await readTextFile(`${this.root}/${d}/swarm.json`);
      if (!txt) continue;
      try { metas.push(JSON.parse(txt)); } catch { /* half-written */ }
    }
    metas.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
    this.swarms = metas;
    const want = this.current ?? props()?.swarm ?? metas.find((m) => m.status === "live")?.id ?? metas[0]?.id ?? null;
    this.current = metas.some((m) => m.id === want) ? want : metas[0]?.id ?? null;
    const before = this.board.posts.length;
    const txt = this.current ? await readTextFile(`${this.root}/${this.current}/board.jsonl`) : null;
    this.board = parseBoard(txt ?? "");
    if (this.seenAtOpen === null) this.seenAtOpen = this.seen();
    if (this.board.posts.length !== before && this.follow) this.toEnd();
  }

  seen() { return Number(localStorage.getItem(`swarm.seen.${this.current}`) ?? 0); }
  markSeen(seq) { if (seq > this.seen()) localStorage.setItem(`swarm.seen.${this.current}`, String(seq)); }
  toEnd() { const n = this.visiblePosts().length; if (n) this.scroll.scroll_to_item(n - 1); }
  visiblePosts() { return filterPosts(this.board.posts, this.filter); }

  pick(id) {
    this.current = id;
    this.filter = null;
    this.seenAtOpen = this.seen();
    this.board = { posts: [], bad: 0 };
  }

  // The CLI, installed by install.sh; routing lives there, not here.
  async cli(args) {
    const paths = [`${home()}/.local/bin/swarm`, "swarm"];
    let last = null;
    for (const p of paths) {
      try { return await exec(p, args, { timeout: 60000 }); } catch (e) { last = e; }
    }
    throw new Error(`swarm CLI not found (${last?.message ?? "install.sh puts it in ~/.local/bin"})`);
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
        if (r.code !== 0) notify({ title: "Swarm: post failed", body: (r.stderr || r.stdout).trim(), level: "error" });
      } catch (e) {
        notify({ title: "Swarm: post failed", body: String(e.message ?? e), level: "error" });
      }
      this.posting = false;
      this.follow = true;
      await this.reload();
      cx.notify();
    });
  }

  retire(cx, id, name) {
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(["retire", "--swarm", id, name, "--reason", "retired from the Swarm panel"]);
        if (r.code !== 0) notify({ title: `Swarm: could not retire @${name}`, body: (r.stderr || r.stdout).trim(), level: "error" });
      } catch (e) {
        notify({ title: `Swarm: could not retire @${name}`, body: String(e.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  open(m) {
    if (!m.live || !m.address) return;
    if (panes().some((p) => p.terminal === m.address)) run("pane.focus", { terminal: m.address });
    else run("terminal.peek", { terminal: m.address });
  }

  // The roles and the harness table, as the CLI reports them.
  async loadConfig() {
    try {
      const [r, h] = await Promise.all([this.cli(["config", "--json"]), this.cli(["harnesses", "--json"])]);
      if (r.code !== 0 || h.code !== 0) { this.config.error = (r.stderr || h.stderr || "swarm config failed").trim(); return; }
      this.config = { roles: JSON.parse(r.stdout), harnesses: JSON.parse(h.stdout), loaded: true, error: null };
    } catch (e) {
      this.config.error = String(e.message ?? e);
    }
  }

  startSwarm(cx) {
    const text = this.startInput.value().trim();
    if (!text || this.starting) return;
    this.starting = true;
    const cwd = this.lastCwd ?? home();
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(["start", text, "--cwd", cwd]);
        if (r.code !== 0) notify({ title: "Swarm: could not start", body: (r.stderr || r.stdout).trim(), level: "error" });
        else { this.startInput.set_value(""); this.current = null; this.tab = "board"; notify({ title: "Swarm started", body: r.stdout.split("\n")[1] ?? "", level: "success" }); }
      } catch (e) {
        notify({ title: "Swarm: could not start", body: String(e.message ?? e), level: "error" });
      }
      this.starting = false;
      await this.reload();
      cx.notify();
    });
  }

  // ---------------------------------------------------------------- role editor (a dialog copy)

  initRole(cx) {
    const p = props() ?? {};
    this.isNew = !p.role;
    this.roleName = p.role ?? "";
    this.nameInput = InputState.new({ placeholder: "role name (a-z, 0-9, -, _)", value: this.roleName });
    this.modelInput = InputState.new({ placeholder: "model (empty: the harness default)" });
    this.argsInput = InputState.new({ placeholder: "extra launch args" });
    this.descInput = InputState.new({ placeholder: "one line: what this role does" });
    this.promptArea = TextareaState.new({ placeholder: "The role prompt. The swarm protocol is appended automatically.", rows: 12 });
    for (const st of [this.nameInput, this.modelInput, this.argsInput, this.descInput, this.promptArea]) st.on("change", (_e, cx) => cx.notify());
    this.harness = "claude";
    this.role = null;
    this.busy = false;
    this.confirmDelete = false;
    cx.spawn(async (cx) => {
      await this.loadConfig();
      const r = this.config.roles.find((x) => x.name === this.roleName);
      if (r) {
        this.role = r;
        this.harness = r.harness;
        this.modelInput.set_value(r.model ?? "");
        this.argsInput.set_value(r.args ?? "");
        this.descInput.set_value(r.description ?? "");
        this.promptArea.set_value(r.prompt ?? "");
      }
      cx.notify();
      cx.timer.after(50, () => (this.isNew ? this.nameInput : this.promptArea).focus());
    });
  }

  roleAction(cx, args, done) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(args);
        if (r.code !== 0) notify({ title: "Swarm config", body: (r.stderr || r.stdout).trim(), level: "error" });
        else { notify({ title: "Swarm config", body: done, level: "success" }); closeOverlay(props().overlay); }
      } catch (e) {
        notify({ title: "Swarm config", body: String(e.message ?? e), level: "error" });
      }
      this.busy = false;
      cx.notify();
    });
  }

  roleView(t) {
    const name = this.isNew ? this.nameInput.value().trim() : this.roleName;
    const field = (label, el) => v_flex().gap(4).child(div().text_size(11).text_color(t.dim).child(label)).child(el);
    const input = (st) => Input.new(st).h(30).px(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground);
    const button = (id, text, kind, action) => h_flex().id(id).h(30).px(12).items_center().rounded(8).text_size(12.5).font_medium().cursor_pointer()
      .border_1().border_color(kind === "primary" ? t.solid : t.input).bg(kind === "primary" ? t.solid : t.raised)
      .text_color(kind === "primary" ? t.solid_foreground : kind === "danger" ? t.blocked : t.foreground)
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const chips = h_flex().flex_wrap().gap(6).children(this.config.harnesses.map((h) => {
      const on = this.harness === h.name;
      return this.chip(t, `h-${h.name}`, h.installed ? h.name : `${h.name} (not installed)`, on, (_e, cx) => { this.harness = h.name; cx.notify(); }, h.command);
    }));
    const save = () => {
      const json = JSON.stringify({ harness: this.harness, model: this.modelInput.value().trim(), args: this.argsInput.value().trim(), description: this.descInput.value().trim(), prompt: this.promptArea.value() });
      return (_e, cx) => this.roleAction(cx, ["config", "set", name, "--json", json], `${name} saved`);
    };
    return v_flex().id("role").track_focus(this.handle).w_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().child(this.isNew ? "New role" : `Role: ${this.roleName}`))
        .when(Boolean(this.role), (el) => el.child(div().text_size(11).text_color(t.dim).child(this.role.source === "default" ? "built-in default" : "custom")))
        .child(div().ml(10).text_size(11).text_color(t.dim).child("Esc")))
      .when(this.isNew, (el) => el.child(field("Name", input(this.nameInput))))
      .child(field("Harness", this.config.loaded ? chips : div().text_size(12).text_color(t.dim).child(this.config.error ?? "loading…")))
      .child(h_flex().gap(10).child(div().flex_1().child(field("Model", input(this.modelInput)))).child(div().flex_1().child(field("Args", input(this.argsInput)))))
      .child(field("Description", input(this.descInput)))
      .child(field("Prompt", Textarea.new(this.promptArea).w_full().min_h(160).p(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(h_flex().pt(4).gap(8).items_center()
        .when(this.role?.source === "custom" && this.config.roles.some((r) => r.name === this.roleName) && !this.isNew, (el) => el.child(
          ["coordinator", "worker", "verifier", "monitor"].includes(this.roleName)
            ? button("reset", "Reset to default", "danger", (_e, cx) => this.roleAction(cx, ["config", "reset", this.roleName], `${this.roleName} is back to the default`))
            : button("delete", this.confirmDelete ? "Confirm delete" : "Delete role", "danger", (_e, cx) => { if (!this.confirmDelete) { this.confirmDelete = true; cx.notify(); return; } this.roleAction(cx, ["config", "rm", this.roleName], `${this.roleName} removed`); })))
        .child(div().flex_1())
        .when(this.busy, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(14).text_color(t.working).spin(900)))
        .child(button("cancel", "Cancel", "plain", () => closeOverlay(props().overlay)))
        .child(button("save", "Save", "primary", save())));
  }

  configView(t, meta) {
    const rows = roleRows(this.config.roles, this.config.harnesses);
    const openRole = (role) => openOverlay({ mod: "swarm", kind: "dialog", width: 600, height: 640, props: { view: "role", role, swarm: meta?.id ?? null } });
    const start = h_flex().flex_none().px(10).pt(10).pb(6).gap(6).items_center()
      .child(Input.new(this.startInput).flex_1().h(30).px(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(this.starting
        ? svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.working).spin(900)
        : div().id("start").flex_none().h(30).px(10).rounded(8).bg(this.startInput.value().trim() ? t.solid : t.raised).text_color(this.startInput.value().trim() ? t.solid_foreground : t.dim).text_size(12).font_medium().flex().items_center().cursor_pointer()
          .hover((s) => s.opacity(0.9)).on_click((_e, cx) => this.startSwarm(cx)).child("Start swarm"));
    const where = (this.lastCwd ?? home()).replace(home(), "~");
    const hint = div().px(10).pb(6).text_size(10.5).text_color(t.dim).child(`Starts the coordinator role in its own tab, in ${where} (the last focused terminal's folder). Roles below decide each member's harness, model and prompt.`);
    const row = (r) => h_flex().id(`role-${r.name}`).px(10).h(30).gap(8).flex_none().rounded(8).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => openRole(r.name))
      .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(r.name))
      .child(this.pill(t, r.harness, !r.known ? t.blocked : r.installed ? t.accent : t.working))
      .when(Boolean(r.model), (el) => el.child(div().text_size(10.5).text_color(t.dim).truncate().child(r.model)))
      .when(!r.installed, (el) => el.child(div().text_size(10.5).text_color(r.known ? t.working : t.blocked).child(r.known ? "not installed" : "unknown harness")))
      .child(div().flex_1())
      .child(div().text_size(10.5).text_color(t.dim).child(r.source === "default" ? "default" : "custom"));
    const add = h_flex().id("role-add").px(10).h(28).gap(8).flex_none().rounded(8).items_center().cursor_pointer().text_size(12).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => openRole(null)).child("+ Add role");
    return v_flex().flex_1().min_h(0)
      .child(start).child(hint)
      .child(div().px(10).pt(6).pb(4).text_size(11).font_medium().text_color(t.dim).child("Roles"))
      .child(v_flex().id("roles").flex_1().min_h(0).px(4).pb(6).overflow_y_scrollbar()
        .when(!this.config.loaded, (el) => el.child(div().px(10).text_size(12).text_color(this.config.error ? t.blocked : t.dim).child(this.config.error ?? "loading…")))
        .children(rows.map(row))
        .when(this.config.loaded, (el) => el.child(add)))
      .child(div().px(10).py(6).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim).child("Files: ~/.herdr/swarm/roles/<role>.md · harness table: swarm harnesses"));
  }

  // ---------------------------------------------------------------- pieces

  pill(t, text, color) {
    return div().flex_none().px(5).h(16).rounded(4).bg(color + "26").text_size(10).font_semibold().text_color(color).flex().items_center().child(text);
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

  words(t, text) {
    const parts = splitMentions(text).flatMap((seg) => seg.mention ? [seg] : seg.text.split(/\s+/).filter(Boolean).map((w) => ({ text: w, mention: false })));
    return h_flex().flex_wrap().gap_x(4).gap_y(2).children(parts.map((p) => div().text_color(p.mention ? t.accent : t.foreground).when(p.mention, (el) => el.font_medium()).child(p.text)));
  }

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
      .when(p.undelivered.length > 0, (el) => el.child(div().pl(14).text_size(11).text_color(t.blocked).child(`not delivered to ${p.undelivered.map((n) => "@" + n).join(" ")} (blocked): swarm redeliver`)));
    if (!isNew) return row;
    return v_flex().flex_none().child(h_flex().px(10).h(18).gap(6).items_center()
      .child(div().flex_1().h(1).bg(t.accent)).child(div().text_size(10).font_semibold().text_color(t.accent).child("New")).child(div().flex_1().h(1).bg(t.accent))).child(row);
  }

  boardView(t, meta, groups) {
    const posts = this.visiblePosts();
    const newAt = firstNew(posts, this.seenAtOpen ?? 0);
    if (posts.length) this.markSeen(posts[posts.length - 1].seq);
    const live = [...groups.active, ...groups.needs_you, ...groups.standing_by];
    const chips = h_flex().px(10).py(6).gap(4).flex_none().flex_wrap().items_center()
      .children(live.map((m) => this.chip(t, `f-${m.name}`, `@${m.name}`, this.filter === m.name, (_e, cx) => { this.filter = this.filter === m.name ? null : m.name; this.toEnd(); cx.notify(); }, `Posts from or to @${m.name}`)))
      .child(div().flex_1())
      .child(this.chip(t, "follow", "Follow", this.follow, (_e, cx) => { this.follow = !this.follow; if (this.follow) this.toEnd(); cx.notify(); }, "Keep the newest post in view"));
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
      .when(this.board.bad > 0, (el) => el.child(div().px(10).py(4).text_size(10.5).text_color(t.dim).child(`${this.board.bad} unreadable post${this.board.bad === 1 ? "" : "s"}`)));
    const compose = h_flex().flex_none().h(44).px(8).gap(6).items_center().border_t(1).border_color(t.border)
      .child(Input.new(this.input).flex_1().h(30).px(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(this.posting
        ? svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.working).spin(900)
        : div().id("send").flex_none().h(30).px(10).rounded(8).bg(this.input.value().trim() ? t.solid : t.raised).text_color(this.input.value().trim() ? t.solid_foreground : t.dim).text_size(12).font_medium().flex().items_center().cursor_pointer()
          .hover((s) => s.opacity(0.9)).on_click((_e, cx) => this.send(cx)).child("Post"));
    return v_flex().flex_1().min_h(0).child(chips).child(list).child(compose);
  }

  memberRow(t, m, id) {
    const since = m.since ? duration(this.now - m.since) : null;
    const word = m.live ? `${WORDS[m.status] ?? m.status ?? "starting"}${since ? ` · ${since}` : ""}` : `retired${since ? ` · ${since} ago` : ""}`;
    return h_flex().id(`m-${m.name}`).px(10).h(30).gap(8).flex_none().rounded(8).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.open(m))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "swarm", kind: "popup", width: 200, height: 124, props: { view: "menu", member: m, swarm: id } });
      })
      .child(this.dot(t, m.name))
      .child(div().text_size(12.5).font_medium().text_color(m.live ? t.foreground : t.dim).child(`@${m.name}`))
      .when(m.role !== "worker", (el) => el.child(this.pill(t, m.role, m.role === "coordinator" ? t.accent : t.muted)))
      .when(Boolean(m.harness), (el) => el.child(div().text_size(10.5).text_color(t.muted).child(m.harness)))
      .when(Boolean(m.model), (el) => el.child(div().text_size(10.5).text_color(t.dim).truncate().child(m.model)))
      .child(div().flex_1())
      .when(m.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)))
      .child(div().text_size(10.5).text_color(m.status === "blocked" || m.status === "error" ? t.blocked : t.dim).child(word));
  }

  membersView(t, meta, groups) {
    const rows = [];
    for (const [key, label] of GROUPS) {
      const ms = groups[key];
      if (!ms.length) continue;
      const folded = key === "retired" && this.foldRetired;
      rows.push(h_flex().id(`g-${key}`).px(10).pt(10).pb(4).gap(6).items_center().flex_none().text_size(11).font_medium()
        .when(key === "retired", (el) => el.cursor_pointer().on_click((_e, cx) => { this.foldRetired = !this.foldRetired; cx.notify(); }))
        .child(div().text_color(key === "needs_you" ? t.blocked : key === "active" ? t.working : t.dim).child(label))
        .child(div().text_color(t.dim).child(String(ms.length)))
        .when(key === "retired", (el) => el.child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).text_color(t.dim))));
      if (!folded) rows.push(...ms.map((m) => this.memberRow(t, m, meta.id)));
    }
    const total = GROUPS.reduce((n, [k]) => n + groups[k].length, 0);
    return v_flex().id("members").flex_1().min_h(0).px(4).pb(6).overflow_y_scrollbar()
      .when(total === 0, (el) => el.child(div().p(16).text_size(12).text_color(t.dim).child("No members yet. The coordinator adds them with: swarm add <name> -- \"<brief>\"")))
      .children(rows);
  }

  header(t, meta, groups, wide = false) {
    const active = groups.active.length;
    const waiting = groups.standing_by.length;
    const needs = groups.needs_you.length;
    const counts = [active && `${active} active`, needs && `${needs} need${needs === 1 ? "s" : ""} you`, waiting && `${waiting} waiting`].filter(Boolean).join(" · ");
    const idx = this.swarms.findIndex((m) => m.id === meta.id);
    const tab = (id, label) => div().id(`tab-${id}`).px(9).h(22).rounded(6).flex().items_center().text_size(11.5).cursor_pointer()
      .bg(this.tab === id ? t.raised : t.chrome + "00").text_color(this.tab === id ? t.foreground : t.muted)
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.tab = id; localStorage.setItem("swarm.tab", id); if (id === "board") { this.seenAtOpen = this.seen(); this.toEnd(); } if (id === "config") cx.spawn(async (cx) => { await this.loadConfig(); cx.notify(); }); cx.notify(); })
      .child(label);
    const arrow = (id, glyph, delta) => div().id(id).px(3).rounded(4).text_size(13).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { const n = this.swarms.length; this.pick(this.swarms[(idx + delta + n) % n].id); cx.spawn(async (cx) => { await this.reload(); cx.notify(); }); })
      .child(glyph);
    return v_flex().flex_none().px(10).pt(10).pb(6).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().size(8).flex_none().rounded(4).bg(active ? t.working : meta.status === "done" ? t.done : t.dim).when(active > 0, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 })))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(meta.title || meta.id).tooltip(meta.id))
        .when(this.swarms.length > 1, (el) => el.child(h_flex().gap(2).items_center().child(arrow("prev", "‹", -1)).child(div().text_size(10.5).text_color(t.dim).child(`${idx + 1}/${this.swarms.length}`)).child(arrow("next", "›", 1)))))
      .child(h_flex().gap(8).items_center()
        .when(!wide, (el) => el.child(h_flex().gap(2).child(tab("board", "Board")).child(tab("members", "Members")).child(tab("config", "Config"))))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(meta.status === "done" ? t.done : t.dim).truncate().child(meta.status === "done" ? "done" : counts || "no members")));
  }

  empty(t) {
    return v_flex().w_full().items_center().justify_center().gap(8).p(20).bg(t.surface).text_color(t.foreground)
      .child(svg("mods/swarm/icon.svg").size(28).text_color(t.dim))
      .child(div().text_size(13).font_semibold().child("No swarm yet"))
      .child(div().text_size(12).text_color(t.muted).text_center().child("In a Claude Code session inside Herdr, type /swarm <task>."))
      .child(div().text_size(11).text_color(t.dim).text_center().child("The coordinator and its workers show up here with a live board."));
  }

  menu(t) {
    const { member: m, swarm: id, overlay } = props() ?? {};
    const item = (iid, label, color, action) => h_flex().id(iid).h(30).px(9).gap(8).rounded(7).items_center().text_size(12.5).cursor_pointer()
      .text_color(color ?? t.foreground).hover((s) => s.bg(t.hover)).on_click(action).child(label);
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8).track_focus(this.handle)
      .child(div().px(9).pt(4).pb(5).text_size(11).text_color(t.dim).truncate().child(`@${m?.name ?? "?"} · ${m?.role ?? ""}${m?.address ? ` · ${m.address}` : ""}`))
      .when(Boolean(m?.live), (el) => el.child(item("mi-open", "Open terminal", null, () => { this.open(m); closeOverlay(overlay); })))
      .child(item("mi-msg", "Message", null, () => { setShared("swarm.compose", { swarm: id, text: `@${m?.name} ` }); closeOverlay(overlay); }))
      .when(Boolean(m?.live) && m?.role !== "coordinator", (el) => el.child(item("mi-retire", this.confirmRetire ? "Confirm: end its terminal" : "Retire…", t.blocked, (_e, cx) => {
        if (!this.confirmRetire) { this.confirmRetire = true; cx.notify(); return; }
        setShared("swarm.retire", { swarm: id, name: m.name });
        closeOverlay(overlay);
      })));
  }

  render(cx) {
    const t = theme();
    if (props()?.view === "menu") return this.menu(t);
    if (props()?.view === "role") return this.roleView(t);
    // A mod pane has no cwd of its own: remember the last terminal that had focus.
    const fc = focused()?.cwd;
    if (fc) this.lastCwd = fc;
    const meta = this.swarms.find((m) => m.id === this.current);
    // A "Message" pick in the popup lands in this copy's compose field.
    const compose = shared("swarm.compose");
    if (compose && meta && compose.swarm === meta.id) {
      setShared("swarm.compose", null);
      this.input.set_value(compose.text);
      this.tab = "board";
      cx.timer.after(50, () => this.input.focus());
    }
    // A "Retire" confirmed in the popup runs here: the popup's own tasks die with it.
    const retire = shared("swarm.retire");
    if (retire && meta && retire.swarm === meta.id) {
      setShared("swarm.retire", null);
      this.retire(cx, meta.id, retire.name);
    }
    const root = v_flex().id("root").size_full().min_h(0).bg(t.surface).text_color(t.foreground)
      .on_size_change((size, cx) => { const w = Math.round(size.width); if (w !== this.width) { this.width = w; cx.notify(); } });
    const wide = (this.width ?? 0) >= WIDE;
    if (!meta) return root.child(v_flex().flex_1().min_h(0).child(div().flex_none().child(this.empty(t))).child(this.configView(t, null)));
    const groups = groupMembers(terminals(), meta.retired ?? [], meta.id);
    if (wide) {
      // A tab's width: the board beside the members, config under them.
      return root
        .child(this.header(t, meta, groups, true))
        .child(h_flex().flex_1().min_h(0).items_start()
          .child(v_flex().flex_1().h_full().min_w(0).min_h(0).child(this.boardView(t, meta, groups)))
          .child(div().w(1).h_full().flex_none().bg(t.border))
          .child(v_flex().w(360).h_full().flex_none().min_h(0)
            .child(div().px(10).pt(8).text_size(11).font_medium().text_color(t.dim).child("Members"))
            .child(v_flex().flex_1().min_h(0).child(this.membersView(t, meta, groups)))
            .child(div().h(1).flex_none().bg(t.border))
            .child(div().px(10).pt(8).text_size(11).font_medium().text_color(t.dim).child("Config"))
            .child(v_flex().flex_1().min_h(0).child(this.configView(t, meta)))));
    }
    return root
      .child(this.header(t, meta, groups, false))
      .child(this.tab === "members" ? this.membersView(t, meta, groups) : this.tab === "config" ? this.configView(t, meta) : this.boardView(t, meta, groups));
  }
}
