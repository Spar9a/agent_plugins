// Watch: rules that poll GitHub and GitLab and start an agent for each new match, kept in
// ~/.herdr/watch by the `herdr-watch` CLI. This tab shows the loop, the connections, the rules and
// the runs; it answers a run's questions and submits its review. Every read and write goes through
// the CLI, which calls gh and glab with the person's own sign-in: the mod never sees a token.
// Opened with tab.new {name: "Watch", mod: "watch"}; props: { rule?: name } preselects a rule;
// { part: "nav" } is a sidebar row that opens (or goes to) the tab.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { run, theme, props, home, exec, watchFolder, notify, checking, panes, window as appWindow } from "herdr";
import { POST_MODES, PROMPT_VARS, runBadge, sortRuns, runActions, duration, ruleSub, rulePill, newlyNeeding, emptyDraft } from "./logic.js";

const LEFT = 320;
const RELOAD_MS = 10000;
const NEW = "__new__";

export default class Watch extends View {
  init(_props, cx) {
    this.root = `${home()}/.herdr/watch`;
    this.data = { loop: null, error: null, connections: [], rules: [], runs: [], harnesses: ["claude"] };
    this.loaded = false;
    this.error = null;
    this.now = Date.now();
    this.selected = props()?.rule ?? null; // a rule name, NEW, or null for the runs
    this.draft = null;
    this.confirm = null;
    this.busy = false;
    this.expanded = new Set();
    this.answers = new Map();
    this.host = InputState.new({ placeholder: "host (empty: github.com or gitlab.com)" });
    if (checking() || props()?.part === "nav") return;
    cx.spawn(async (cx) => { await this.load(); if (this.selected) this.select(cx, this.selected); cx.notify(); });
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(this.root); } catch { await new Promise((r) => cx.timer.after(5000, r)); }
        await this.load();
        cx.notify();
      }
    });
    // Agent statuses come from herdr-core, not from the watched folder.
    cx.timer.every(RELOAD_MS, (cx) => { if (appWindow()?.visible) cx.spawn(async (cx) => { await this.load(); cx.notify(); }); });
  }

  // ---------------------------------------------------------------- data

  async cli(args, timeout = 120000) {
    let last = null;
    for (const p of [`${home()}/.local/bin/herdr-watch`, "herdr-watch"]) {
      try { return await exec(p, args, { timeout }); } catch (e) { last = e; }
    }
    throw new Error(`herdr-watch not found (${last?.message ?? "install.sh puts it in ~/.local/bin"})`);
  }

  async load() {
    try {
      const r = await this.cli(["status", "--json"]);
      if (r.code !== 0) { this.error = (r.stderr || r.stdout).trim() || "herdr-watch status failed"; return; }
      const next = JSON.parse(r.stdout);
      if (this.loaded) for (const n of newlyNeeding(this.data.runs, next.runs)) notify({ title: "A review needs you", body: `${n.item.title || n.item.url}: ${n.outcome.questions[0]}`, level: "warning" });
      this.data = next;
      this.now = Date.now();
      this.loaded = true;
      this.error = null;
      for (const [id, st] of this.answers) if (!next.runs.some((x) => x.id === id && x.status === "needs-you")) { try { st.release(); } catch { /* released */ } this.answers.delete(id); }
    } catch (e) { this.error = String(e.message ?? e); }
  }

  /** Runs a CLI action, toasts its answer, reloads, redraws. */
  act(cx, args, { title = "Watch", then = null, quiet = false } = {}) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(args);
        const text = (r.code === 0 ? r.stdout : r.stderr || r.stdout).replace(/^herdr-watch: /, "").trim();
        if (r.code !== 0) notify({ title, body: text, level: "error" });
        else if (!quiet && text) notify({ title, body: text.split("\n").slice(0, 3).join("\n"), level: "success" });
        if (r.code === 0 && then) then(cx);
      } catch (e) { notify({ title, body: String(e.message ?? e), level: "error" }); }
      this.busy = false;
      this.confirm = null;
      await this.load();
      cx.notify();
    });
  }

  ruleOf(name) { return this.data.rules.find((r) => r.name === name) ?? null; }

  releaseDraft() {
    if (!this.draft) return;
    for (const k of ["name", "query", "every", "model", "args", "parallel", "prompt"]) { try { this.draft[k].release(); } catch { /* released */ } }
    this.draft = null;
  }

  openDraft(cx, r, saved) {
    this.releaseDraft();
    const mk = (placeholder, value) => { const st = InputState.new({ placeholder, value: value ?? "" }); st.on("change", (_e, cx) => cx.notify()); return st; };
    this.draft = {
      saved, connection: r.connection, harness: r.harness, post: r.post, enabled: r.enabled,
      name: mk("name (a-z, 0-9, -)", r.name),
      query: mk("empty: reviews requested from you", r.query),
      every: mk("5m", r.every),
      model: mk("model (empty: the harness default)", r.model),
      args: mk("extra launch args, for example more --allowedTools", r.args),
      parallel: mk("2", String(r.max_parallel)),
      prompt: TextareaState.new({ placeholder: "What the agent does with a match, for example: /pr-review {url}", value: r.prompt ?? "", rows: 6 }),
    };
    this.draft.prompt.on("change", (_e, cx) => cx.notify());
    this.confirm = null;
  }

  select(cx, name) {
    if (name === null) { this.selected = null; this.releaseDraft(); return; }
    if (name === NEW) { this.selected = NEW; this.openDraft(cx, emptyDraft(this.data.connections[0]?.name), null); cx.timer.after(50, () => this.draft?.name.focus()); return; }
    const r = this.ruleOf(name);
    if (!r) { this.selected = null; this.releaseDraft(); return; }
    this.selected = name;
    this.openDraft(cx, r, name);
  }

  save(cx) {
    const d = this.draft;
    const name = d.saved ?? d.name.value().trim();
    const json = { connection: d.connection, query: d.query.value().trim(), every: d.every.value().trim() || "5m", harness: d.harness, model: d.model.value().trim(), args: d.args.value().trim(), post: d.post, max_parallel: Number(d.parallel.value().trim() || 2), enabled: d.enabled, prompt: d.prompt.value() };
    this.act(cx, ["rule", "set", name, "--json", JSON.stringify(json)], { title: "Rule", then: (cx) => { this.selected = name; d.saved = name; cx.timer.after(300, (cx) => { this.select(cx, name); cx.notify(); }); } });
  }

  answerState(id) {
    if (!this.answers.has(id)) {
      const st = TextareaState.new({ placeholder: "Your answer; the agent continues with it", value: "", rows: 2 });
      st.on("change", (_e, cx) => cx.notify());
      this.answers.set(id, st);
    }
    return this.answers.get(id);
  }

  runAction(cx, r, id) {
    if (id === "open") { if (panes().some((p) => p.terminal === r.terminal)) run("pane.focus", { terminal: r.terminal }); else run("terminal.peek", { terminal: r.terminal }); }
    else if (id === "link") exec("open", [r.item.url]).catch(() => notify({ title: "Watch", body: r.item.url, level: "info" }));
    else if (id === "post") this.act(cx, ["post", r.id], { title: "Review" });
    else if (id === "pending") this.act(cx, ["post", r.id, "--pending"], { title: "Review" });
    else if (id === "dismiss") { if (this.confirm !== `dismiss-${r.id}`) { this.confirm = `dismiss-${r.id}`; cx.notify(); return; } this.act(cx, ["dismiss", r.id], { title: "Run" }); }
  }

  // ---------------------------------------------------------------- small pieces

  pill(t, text, color) { return div().flex_none().px(5).h(16).rounded(4).bg(color + "26").text_size(10).font_semibold().text_color(color).flex().items_center().child(text); }
  chip(t, id, text, on, onClick, tooltip) {
    const el = h_flex().id(id).flex_none().h(22).px(8).rounded(11).items_center().text_size(11).cursor_pointer()
      .bg(on ? t.accent + "26" : t.raised).text_color(on ? t.accent : t.muted)
      .hover((s) => s.bg(on ? t.accent + "33" : t.hover).text_color(on ? t.accent : t.foreground)).on_click(onClick).child(text);
    return tooltip ? el.tooltip(tooltip) : el;
  }
  button(t, id, text, kind, action, small = false) {
    const h = small ? 24 : 30;
    const colors = kind === "primary" ? [t.solid, t.solid, t.solid_foreground] : kind === "danger" ? [t.input, t.raised, t.blocked] : [t.input, t.raised, t.foreground];
    return h_flex().id(id).h(h).px(small ? 8 : 12).flex_none().items_center().rounded(small ? 6 : 8).text_size(small ? 11.5 : 12.5).font_medium().cursor_pointer()
      .border_1().border_color(colors[0]).bg(colors[1]).text_color(colors[2]).hover((s) => s.opacity(0.88)).on_click(action).child(text);
  }
  textInput(t, st) { return Input.new(st).h(30).px(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground); }
  textArea(t, st, min) { return Textarea.new(st).w_full().min_h(min).p(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground); }
  field(t, label, el, hint = null) {
    return v_flex().gap(4).child(div().text_size(11).text_color(t.dim).child(label)).child(el).when(Boolean(hint), (e) => e.child(div().text_size(10.5).text_color(t.dim).child(hint)));
  }

  /** A sidebar row ({ part: "nav" }): goes to the open Watch tab, or opens one. */
  nav(t) {
    const open = () => { const pane = panes().find((p) => p.mod === "watch"); if (pane) run("pane.focus", { pane: pane.pane }); else run("tab.new", { name: "Watch", mod: "watch" }); };
    return h_flex().size_full().px(8).items_center()
      .child(h_flex().id("watch-nav").flex_1().h(28).gap(8).px(8).items_center().rounded(7).text_size(13).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip("Rules that poll GitHub and GitLab and start agents").on_click(open)
        .child(svg("mods/watch/icon.svg").size(15).flex_none())
        .child(div().flex_1().child("Watch")));
  }

  // ---------------------------------------------------------------- left column

  listView(t) {
    const d = this.data;
    const row = (id, main, sub, right, on, onClick) => h_flex().id(id).px(10).h(sub ? 44 : 30).gap(8).items_center().rounded(8).cursor_pointer()
      .bg(on ? t.raised : t.surface + "00").hover((s) => s.bg(on ? t.raised : t.hover)).on_click(onClick)
      .child(v_flex().flex_1().min_w(0).gap(1).child(div().text_size(12.5).font_medium().truncate().text_color(t.foreground).child(main)).when(Boolean(sub), (e) => e.child(div().text_size(10.5).truncate().text_color(t.dim).child(sub))))
      .when(Boolean(right), (e) => e.child(right));
    const section = (label) => div().px(12).pt(12).pb(3).text_size(11).font_medium().text_color(t.dim).child(label);
    const needs = d.runs.filter((r) => r.status === "needs-you" || r.status === "pending" || r.status === "failed").length;
    const host = this.host.value().trim();
    const connect = (kind) => (_e, cx) => this.act(cx, ["connect", kind, ...(host ? ["--host", host, "--name", `${kind}-${host.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`.slice(0, 32)] : [])], { title: "Connection", then: () => this.host.set_value("") });
    return v_flex().w(LEFT).flex_none().h_full().min_h(0).border_r(1).border_color(t.border)
      .child(v_flex().px(12).pt(14).pb(8).gap(8)
        .child(v_flex().gap(2).child(div().text_size(16).font_semibold().child("Watch")).child(div().text_size(11.5).text_color(t.muted).child("Poll GitHub and GitLab; start an agent for each new match")))
        .child(h_flex().gap(8).items_center()
          .child(this.pill(t, d.error ? "herdr-core unreachable" : d.loop ? "loop running" : "loop stopped", d.error ? t.blocked : d.loop ? t.done : t.dim))
          .child(div().flex_1())
          .child(this.button(t, "tick", "Check now", "plain", (_e, cx) => this.act(cx, ["tick", "--force"], { title: "Checked" }), true))
          .child(d.loop
            ? this.button(t, "stop", "Stop", "plain", (_e, cx) => this.act(cx, ["stop"], { title: "Loop" }), true)
            : this.button(t, "start", "Start", "primary", (_e, cx) => this.act(cx, ["start"], { title: "Loop" }), true))))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(8)
        .when(!this.loaded, (el) => el.child(div().px(12).py(8).text_size(12).text_color(this.error ? t.blocked : t.dim).child(this.error ?? "loading…")))
        .child(row("runs", "Runs", `${d.runs.length} run${d.runs.length === 1 ? "" : "s"}`, needs ? this.pill(t, `${needs} for you`, t.blocked) : null, this.selected === null, (_e, cx) => { this.select(cx, null); cx.notify(); }))
        .child(section("Rules"))
        .children(d.rules.map((r) => { const [text, color] = rulePill(r); return row(`rule-${r.name}`, r.name, ruleSub(r, this.now), this.pill(t, text, t[color]), this.selected === r.name, (_e, cx) => { this.select(cx, r.name); cx.notify(); }); }))
        .when(this.loaded && d.rules.length === 0, (el) => el.child(div().px(12).py(6).text_size(11.5).text_color(t.dim).child(d.connections.length ? "No rules yet." : "Add a connection first, then a rule.")))
        .when(d.connections.length > 0, (el) => el.child(h_flex().id("new-rule").mx(6).mt(6).h(32).items_center().justify_center().rounded(8).border_1().border_color(t.input).cursor_pointer().text_size(12).text_color(t.accent).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.select(cx, NEW); cx.notify(); }).child("+ New rule")))
        .child(section("Connections"))
        .children(d.connections.map((c) => row(`conn-${c.name}`, c.name, `${c.host} as ${c.user}`,
          this.button(t, `conn-rm-${c.name}`, this.confirm === `conn-${c.name}` ? "Confirm" : "×", "plain", (_e, cx) => { if (this.confirm !== `conn-${c.name}`) { this.confirm = `conn-${c.name}`; cx.notify(); return; } this.act(cx, ["disconnect", c.name], { title: "Connection" }); }, true), false, () => {})))
        .child(v_flex().px(8).pt(6).gap(6)
          .child(this.textInput(t, this.host))
          .child(h_flex().gap(6).child(this.button(t, "add-gh", "+ GitHub", "plain", connect("github"), true)).child(this.button(t, "add-gl", "+ GitLab", "plain", connect("gitlab"), true)))
          .child(div().text_size(10.5).text_color(t.dim).child("Uses your gh and glab sign-in for that host. No token is stored."))));
  }

  // ---------------------------------------------------------------- runs

  runCard(t, r) {
    const badge = runBadge(r);
    const o = r.outcome;
    const open = this.expanded.has(r.id);
    const answer = r.status === "needs-you" ? this.answerState(r.id) : null;
    const send = (_e, cx) => { const text = answer.value().trim(); if (text) this.act(cx, ["answer", r.id, "--", text], { title: "Answer" }); };
    return v_flex().p(12).gap(8).rounded(10).border_1().border_color(r.status === "needs-you" ? t.blocked : t.border).bg(t.background)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(r.item.title || r.item.url))
        .child(this.pill(t, badge.text, t[badge.color]))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(`${duration(this.now - r.started_at)} ago`)))
      .child(div().text_size(11).text_color(t.dim).truncate().child(`${r.item.repo} #${r.item.number} · rule ${r.rule}${r.item.author ? ` · by ${r.item.author}` : ""}`))
      .when(r.status === "needs-you", (el) => el
        .children(o.questions.map((q) => div().text_size(12.5).text_color(t.foreground).child(`? ${q}`)))
        .child(this.textArea(t, answer, 52))
        .child(h_flex().child(this.button(t, `answer-${r.id}`, "Send answer", answer.value().trim() ? "primary" : "plain", send, true))))
      .when(Boolean(r.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(r.error)))
      .when(Boolean(o?.summary), (el) => el
        .child(div().text_size(12).text_color(t.muted).child(o.summary))
        .when(o.comments.length > 0, (e) => e.child(div().id(`more-${r.id}`).text_size(11).text_color(t.accent).cursor_pointer().on_click((_e, cx) => { if (open) this.expanded.delete(r.id); else this.expanded.add(r.id); cx.notify(); }).child(`${open ? "Hide" : "Show"} ${o.comments.length} comment${o.comments.length === 1 ? "" : "s"}`)))
        .when(open, (e) => e.children(o.comments.map((c) => v_flex().gap(1).child(div().text_size(10.5).text_color(t.dim).child(`${c.path}:${c.line}`)).child(div().text_size(12).text_color(t.foreground).child(c.body))))))
      .when(Boolean(r.filtered?.length), (el) => el.child(div().text_size(10.5).text_color(t.blocked).child(`Changed before posting: ${r.filtered.join("; ")}.`)))
      .when(Boolean(r.posted?.folded), (el) => el.child(div().text_size(10.5).text_color(t.dim).child("Some lines were outside the diff, so those findings are in the review text.")))
      .child(h_flex().gap(6).flex_wrap().children(runActions(r).map(([id, label, kind]) => this.button(t, `${id}-${r.id}`, id === "dismiss" && this.confirm === `dismiss-${r.id}` ? "Confirm dismiss" : label, kind, (_e, cx) => this.runAction(cx, r, id), true))));
  }

  runsView(t) {
    const runs = sortRuns(this.data.runs);
    return v_flex().id("runs").flex_1().min_w(0).h_full().min_h(0).overflow_y_scrollbar().px(20).pt(14).pb(18).gap(10)
      .child(div().text_size(16).font_semibold().child("Runs"))
      .when(runs.length === 0, (el) => el.child(v_flex().pt(40).items_center().gap(6)
        .child(div().text_size(13).text_color(t.muted).child("No runs yet."))
        .child(div().text_size(11.5).text_color(t.dim).child("A rule starts an agent when its query returns something new. What was open before the rule started is listed in the rule, with a Run button."))))
      .children(runs.map((r) => this.runCard(t, r)));
  }

  // ---------------------------------------------------------------- rule editor

  editor(t) {
    const d = this.draft;
    const saved = d.saved ? this.ruleOf(d.saved) : null;
    const name = d.saved ?? d.name.value().trim();
    const conn = this.data.connections.find((c) => c.name === d.connection);
    const set = (k, v) => (_e, cx) => { d[k] = v; cx.notify(); };
    const waiting = saved ? [...saved.queued.map((i) => [i, "queued"]), ...saved.skipped.map((i) => [i, "open before the rule started"])] : [];
    return v_flex().id("editor").flex_1().min_w(0).h_full().min_h(0).overflow_y_scrollbar().px(20).pt(14).pb(18).gap(14)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(16).font_semibold().child(d.saved ?? "New rule"))
        .when(Boolean(saved), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(saved.file)))
        .when(!saved, (el) => el.child(div().flex_1()))
        .when(Boolean(saved), (el) => el.child(this.button(t, "poll", "Check now", "plain", (_e, cx) => this.act(cx, ["tick", d.saved], { title: d.saved }), true)))
        .when(Boolean(saved), (el) => el.child(this.button(t, "del", this.confirm === "del" ? "Confirm delete" : "Delete", "danger", (_e, cx) => { if (this.confirm !== "del") { this.confirm = "del"; cx.notify(); return; } this.act(cx, ["rule", "rm", d.saved], { title: "Rule", then: (cx) => this.select(cx, null) }); }, true))))
      .when(Boolean(saved?.error || saved?.last_error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(saved.error ?? `last poll failed: ${saved.last_error}`)))
      .when(!d.saved, (el) => el.child(this.field(t, "Name", this.textInput(t, d.name), "a-z, 0-9 and -; the rule's file name")))
      .child(this.field(t, "Connection", h_flex().flex_wrap().gap(6).children(this.data.connections.map((c) => this.chip(t, `c-${c.name}`, c.name, d.connection === c.name, set("connection", c.name), `${c.host} as ${c.user}`)))))
      .child(this.field(t, "When this returns something new", this.textInput(t, d.query), conn?.kind === "gitlab"
        ? "A GitLab API list path, for example merge_requests?scope=all&state=opened&reviewer_username={me}. Empty: merge requests waiting for your review."
        : "GitHub search syntax, for example is:open is:pr review-requested:@me. Empty: pull requests waiting for your review."))
      .child(h_flex().gap(10)
        .child(div().w(110).child(this.field(t, "Poll every", this.textInput(t, d.every))))
        .child(div().w(110).child(this.field(t, "Agents at once", this.textInput(t, d.parallel)))))
      .child(this.field(t, "Do this", this.textArea(t, d.prompt, 96), PROMPT_VARS))
      .child(this.field(t, "Harness", h_flex().flex_wrap().gap(6).children(this.data.harnesses.map((h) => this.chip(t, `h-${h}`, h, d.harness === h, set("harness", h))))))
      .child(h_flex().gap(10).child(div().flex_1().child(this.field(t, "Model", this.textInput(t, d.model)))).child(div().flex_1().child(this.field(t, "Args", this.textInput(t, d.args)))))
      .child(this.field(t, "When the agent has no questions for you", h_flex().gap(6).children(POST_MODES.map(([k, label]) => this.chip(t, `post-${k}`, label, d.post === k, set("post", k)))), POST_MODES.find(([k]) => k === d.post)?.[2]))
      .child(h_flex().gap(10).items_center().pt(4)
        .child(this.chip(t, "enabled", d.enabled ? "on" : "off", d.enabled, set("enabled", !d.enabled), "an off rule is not polled"))
        .child(div().flex_1())
        .child(this.button(t, "cancel", "Close", "plain", (_e, cx) => { this.select(cx, null); cx.notify(); }))
        .child(this.button(t, "save", this.busy ? "…" : "Save", name && d.connection ? "primary" : "plain", (_e, cx) => this.save(cx))))
      .when(waiting.length > 0, (el) => el.child(this.field(t, "Matches without a run", v_flex().rounded(8).border_1().border_color(t.border).bg(t.background)
        .children(waiting.map(([i, why], n) => h_flex().px(10).h(34).gap(8).items_center().border_b(n < waiting.length - 1 ? 1 : 0).border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().text_size(12).child(`${i.repo} #${i.number} · ${i.title}`))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(why))
          .child(this.button(t, `run-${n}`, "Run", "plain", (_e, cx) => this.act(cx, ["run", d.saved, i.url], { title: d.saved }), true)))),
        "The first poll of a query starts nothing, so a new rule does not review everything that is already open.")));
  }

  render(_cx) {
    const t = theme();
    if (props()?.part === "nav") return this.nav(t);
    return h_flex().id("root").size_full().min_h(0).items_start().bg(t.surface).text_color(t.foreground)
      .child(this.listView(t))
      .child(this.draft ? this.editor(t) : this.runsView(t));
  }
}
