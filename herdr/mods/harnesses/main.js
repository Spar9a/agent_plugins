// Harnesses: virtual harnesses — a base harness (Claude Code, Codex) pointed at a custom API endpoint
// and models, saved as ~/.herdr/harnesses/<name>.toml by the `herdr-harness` CLI. This tab lists
// built-in and virtual harnesses, edits one, fetches its models, tests the connection, shows where
// it is linked (swarm roles, templates, running swarms, agent panes) and opens an agent with it.
// Every write goes through the CLI; the mod never sees an API key. Opened with
// tab.new {name: "Harnesses", mod: "harnesses"}; props: { harness?: name } preselects one;
// { view: "button" } is the sidebar footer button that opens (or focuses) the tab; { view: "key", item }
// is the Store key dialog (writes the keychain item with the platform's keychain tool).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { run, theme, props, home, exec, watchFolder, notify, setShared, shared, checking, panes, openOverlay, closeOverlay } from "herdr";
import { BASES, varsFor, listRows, linkLines, draftFromHarness, draftToJson, emptyDraft, hostOf } from "./logic.js";

const LEFT = 300; // px: the list column, as in the design's artboard D
const KEY_SOURCES = [["env", "env variable"], ["keychain", "keychain item"], ["none", "none"]];

export default class Harnesses extends View {
  init(_props, cx) {
    this.root = `${home()}/.herdr/harnesses`;
    this.rows = { builtin: [], virtual: [] };
    this.loaded = false;
    this.error = null;
    this.selected = props()?.harness ?? null; // name, "__new__" or null
    this.draft = null;
    this.dirty = false;
    this.models = { list: [], busy: false, error: null };
    this.preview = { text: "", error: null, token: 0 };
    this.test = { busy: false, result: null };
    this.links = { data: null, busy: false };
    this.confirm = null;
    this.blocked = null; // { lines, options } while a linked harness is being deleted
    this.busy = false;
    this.keyStatus = { item: null, found: null, checking: false, howto: "" };
    this.scroll = ScrollHandle.new();
    if (props()?.view === "key") { this.initKeyDialog(cx); return; }
    if (checking() || props()?.view === "button") return;
    cx.spawn(async (cx) => { await this.load(); if (this.selected && this.selected !== "__new__") this.select(cx, this.selected); cx.notify(); });
    cx.spawn(async (cx) => {
      for (;;) {
        try { await watchFolder(this.root); } catch { await new Promise((r) => cx.timer.after(5000, r)); }
        await this.load();
        cx.notify();
      }
    });
  }

  // ---------------------------------------------------------------- data

  async cli(args, timeout = 30000) {
    for (const p of [`${home()}/.local/bin/herdr-harness`, "herdr-harness"]) {
      try { const r = await exec(p, args, { timeout }); this.cliPath = p; return r; } catch (e) { this.lastErr = e; }
    }
    throw new Error(`herdr-harness not found (${this.lastErr?.message ?? "install.sh puts it in ~/.local/bin"})`);
  }

  async swarmCli(args) {
    for (const p of [`${home()}/.local/bin/swarm`, "swarm"]) { try { return await exec(p, args, { timeout: 120000 }); } catch { /* next */ } }
    throw new Error("swarm CLI not found");
  }

  async load() {
    try {
      const r = await this.cli(["list", "--json"]);
      if (r.code !== 0) { this.error = (r.stderr || r.stdout).trim() || "herdr-harness list failed"; this.loaded = false; return; }
      this.rows = listRows(JSON.parse(r.stdout));
      this.loaded = true; this.error = null;
      if (this.selected && this.selected !== "__new__" && !this.rows.virtual.some((r) => r.name === this.selected)) { this.selected = null; this.releaseDraft(); }
    } catch (e) { this.error = String(e.message ?? e); this.loaded = false; }
  }

  rowOf(name) { return this.rows.virtual.find((r) => r.name === name) ?? null; }

  /** The editor's values as the JSON the CLI takes. */
  draftJson() {
    const d = this.draft;
    return draftToJson({ name: d.name.value(), base: d.base, base_url: d.base_url.value(), keyFrom: d.keyFrom, keyName: d.keyName.value(), keyItem: d.keyItem.value(), main: d.main.value(), fast: d.fast.value(), env: d.env.map((e) => ({ key: e.key.value(), value: e.value.value() })) });
  }

  mk(cx, placeholder, value) {
    const st = InputState.new({ placeholder, value: value ?? "" });
    st.on("change", (_e, cx) => { this.dirty = true; this.schedulePreview(cx); cx.notify(); });
    return st;
  }

  releaseDraft() {
    if (!this.draft) return;
    for (const k of ["name", "base_url", "keyName", "keyItem", "main", "fast"]) { try { this.draft[k].release(); } catch { /* released */ } }
    for (const e of this.draft.env) { try { e.key.release(); e.value.release(); } catch { /* released */ } }
    this.draft = null;
  }

  openDraft(cx, values, saved) {
    this.releaseDraft();
    this.draft = {
      saved, base: values.base, keyFrom: values.keyFrom,
      name: this.mk(cx, "name (a-z, 0-9, -)", values.name),
      base_url: this.mk(cx, "http://localhost:4000", values.base_url),
      keyName: this.mk(cx, "LITELLM_KEY", values.keyName),
      keyItem: this.mk(cx, "herdr/claude-qwen", values.keyItem),
      main: this.mk(cx, "model id, or fetch", values.main),
      fast: this.mk(cx, "same as main", values.fast),
      env: values.env.map((e) => ({ key: this.mk(cx, "VARIABLE", e.key), value: this.mk(cx, "value", e.value) })),
    };
    this.dirty = false;
    this.models = { list: [], busy: false, error: null };
    this.test = { busy: false, result: null };
    this.links = { data: null, busy: false };
    this.confirm = null; this.blocked = null;
    this.schedulePreview(cx, 0);
  }

  select(cx, name) {
    const r = this.rowOf(name);
    if (!r || r.error) { this.selected = name; this.releaseDraft(); return; }
    this.selected = name;
    this.openDraft(cx, draftFromHarness(r), name);
    this.loadLinks(cx);
  }

  openNew(cx) {
    this.selected = "__new__";
    this.openDraft(cx, emptyDraft(), null);
    cx.timer.after(50, () => this.draft?.name.focus());
  }

  /** The command preview comes from the CLI (the same code `exec` runs), debounced while typing. */
  schedulePreview(cx, delay = 300) {
    if (!this.draft) return;
    const token = ++this.preview.token;
    cx.timer.after(delay, (cx) => {
      if (token !== this.preview.token || !this.draft) return;
      this.checkKey(cx);
      cx.spawn(async (cx) => {
        try {
          const r = await this.cli(["preview", "--json", JSON.stringify(this.draftJson())]);
          if (token !== this.preview.token) return;
          if (r.code === 0) this.preview = { ...this.preview, text: r.stdout.trim(), error: null };
          else this.preview = { ...this.preview, text: "", error: r.stderr.replace(/^herdr-harness: /, "").trim() };
        } catch (e) { this.preview = { ...this.preview, text: "", error: String(e.message ?? e) }; }
        cx.notify();
      });
    });
  }

  /** Is the keychain item there? Asked of the CLI (never the value), when the key source is the keychain. */
  checkKey(cx) {
    const d = this.draft;
    if (!d || d.keyFrom !== "keychain") return;
    const item = d.keyItem.value().trim();
    if (!item) { this.keyStatus = { item: null, found: null, checking: false, howto: "" }; return; }
    if (this.keyStatus.item === item && this.keyStatus.found !== null && !this.keyStatus.stale) return;
    this.keyStatus = { item, found: null, checking: true, howto: "", stale: false };
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(["key", "status", item, "--json"]);
        const st = r.code === 0 ? JSON.parse(r.stdout) : { found: false, howto: "" };
        if (this.draft && this.draft.keyItem.value().trim() === item) this.keyStatus = { item, found: Boolean(st.found), checking: false, howto: st.howto ?? "" };
      } catch { this.keyStatus = { item, found: false, checking: false, howto: "" }; }
      cx.notify();
    });
  }

  removeKey(cx) {
    const item = this.draft?.keyItem.value().trim();
    if (!item || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try { const r = await this.cli(["key", "rm", item]); notify({ title: r.code === 0 ? "Key removed" : "Key not removed", body: (r.stdout || r.stderr).replace(/^herdr-harness: /, "").trim(), level: r.code === 0 ? "success" : "error" }); }
      catch (e) { notify({ title: "Key not removed", body: String(e.message ?? e), level: "error" }); }
      this.busy = false; this.keyStatus.stale = true; this.checkKey(cx); cx.notify();
    });
  }

  // ---------------------------------------------------------------- Store key dialog (its own mod copy)

  initKeyDialog(cx) {
    this.key = { item: props()?.item ?? "", value: InputState.new({ placeholder: "paste the API key" }), busy: false, error: null };
    this.key.value.set_masked(true);
    this.key.value.on("change", (_e, cx) => cx.notify());
    this.key.value.on("submit", (_e, cx) => this.storeKey(cx));
    cx.timer.after(50, () => this.key?.value.focus());
  }

  /** Writes the item with the platform's keychain tool: the value goes to that one process and nowhere else. */
  storeKey(cx) {
    const k = this.key;
    const value = k.value.value();
    if (!value.trim() || k.busy) return;
    if (/[\r\n]/.test(value)) { k.error = "the key must be a single line"; cx.notify(); return; }
    k.busy = true; k.error = null;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("security", ["add-generic-password", "-a", "herdr", "-s", k.item, "-w", value, "-U"]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || `security exited ${r.code}`);
        k.value.set_value("");
        notify({ title: "Key stored", body: `${k.item} is in your login keychain`, level: "success" });
        setShared("harnesses.key", Date.now());
        closeOverlay(props().overlay);
      } catch (e) { k.error = String(e.message ?? e); }
      k.busy = false; cx.notify();
    });
  }

  keyDialog(t) {
    const k = this.key;
    const cmd = `security add-generic-password -a "$USER" -s ${k.item} -w`;
    return v_flex().size_full().bg(t.surface).text_color(t.foreground).px(18).py(16).gap(12)
      .child(div().text_size(15).font_semibold().child(`Store key for ${k.item}`))
      .child(div().text_size(12).text_color(t.muted).child("Saved in your login keychain under this service name. The harness reads it at launch; it is never written to a config file, a preview or a log."))
      .child(this.field(t, "API key", this.textInput(t, k.value)))
      .when(Boolean(k.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(k.error)))
      .child(div().text_size(10.5).text_color(t.dim).child(`Prefer the terminal? Run this and type the key when asked: ${cmd}`))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center().child(div().flex_1())
        .child(this.button(t, "key-cancel", "Cancel", "plain", () => closeOverlay(props().overlay)))
        .child(this.button(t, "key-store", k.busy ? "…" : "Store", k.value.value().trim() ? "primary" : "plain", (_e, cx) => this.storeKey(cx))));
  }

  async afterWrite(cx) {
    setShared("harnesses.rev", Date.now());
    await this.load();
    cx.notify();
  }

  save(cx) {
    if (!this.draft || this.busy) return;
    const json = this.draftJson();
    const name = json.name;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        let r = null;
        if (this.draft.saved && this.draft.saved !== name) {
          r = await this.cli(["rename", this.draft.saved, name]);
          if (r.code !== 0) throw new Error(r.stderr.trim());
        }
        r = await this.cli(["set", name, "--json", JSON.stringify(json)]);
        if (r.code !== 0) throw new Error(r.stderr.trim());
        notify({ title: "Harness saved", body: r.stdout.trim(), level: "success" });
        this.draft.saved = name; this.selected = name; this.dirty = false;
        await this.afterWrite(cx);
        this.loadLinks(cx);
      } catch (e) { notify({ title: "Harness not saved", body: String(e.message ?? e).replace(/^herdr-harness: /, ""), level: "error" }); }
      this.busy = false;
      cx.notify();
    });
  }

  fetchModels(cx) {
    if (!this.draft || this.models.busy) return;
    this.models = { list: [], busy: true, error: null };
    cx.spawn(async (cx) => {
      try {
        const r = await this.cli(["models", "--json", JSON.stringify(this.draftJson())], 15000);
        this.models = r.code === 0 ? { list: JSON.parse(r.stdout), busy: false, error: null } : { list: [], busy: false, error: r.stderr.replace(/^herdr-harness: /, "").trim() };
      } catch (e) { this.models = { list: [], busy: false, error: String(e.message ?? e) }; }
      cx.notify();
    });
  }

  testConnection(cx) {
    if (!this.draft || this.test.busy) return;
    this.test = { busy: true, result: null };
    cx.spawn(async (cx) => {
      try {
        // A saved, unchanged harness is tested by name so the result is recorded in its file.
        const args = this.draft.saved && !this.dirty ? ["test", this.draft.saved, "--json"] : ["test", "--json", JSON.stringify(this.draftJson())];
        const r = await this.cli(args, 20000);
        let result = null;
        try { result = JSON.parse(r.stdout); } catch { result = { ok: false, error: (r.stderr || r.stdout).replace(/^herdr-harness: /, "").trim() }; }
        this.test = { busy: false, result };
        if (this.draft.saved && !this.dirty) await this.load();
      } catch (e) { this.test = { busy: false, result: { ok: false, error: String(e.message ?? e) } }; }
      cx.notify();
    });
  }

  loadLinks(cx) {
    if (!this.draft?.saved) return;
    const name = this.draft.saved;
    this.links = { data: null, busy: true };
    cx.spawn(async (cx) => {
      try { const r = await this.cli(["links", name, "--json"]); this.links = { data: r.code === 0 ? JSON.parse(r.stdout) : null, busy: false }; }
      catch { this.links = { data: null, busy: false }; }
      cx.notify();
    });
  }

  openPane() {
    if (!this.draft?.saved) return;
    run("terminal.open", { argv: [this.cliPath ?? "herdr-harness", "exec", this.draft.saved], place: "tab", name: this.draft.saved });
  }

  duplicate(cx) {
    if (!this.draft?.saved || this.busy) return;
    const from = this.draft.saved;
    let to = `${from}-copy`; for (let i = 2; this.rowOf(to); i++) to = `${from}-copy${i}`;
    this.busy = true;
    cx.spawn(async (cx) => {
      try { const r = await this.cli(["duplicate", from, to]); if (r.code !== 0) throw new Error(r.stderr.trim()); await this.afterWrite(cx); this.select(cx, to); }
      catch (e) { notify({ title: "Harness not duplicated", body: String(e.message ?? e), level: "error" }); }
      this.busy = false; cx.notify();
    });
  }

  /** Delete: refused by the CLI while linked; then the box offers to switch every link first. */
  remove(cx, switchTo = null) {
    if (!this.draft?.saved || this.busy) return;
    const name = this.draft.saved;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        if (switchTo) { const rl = await this.cli(["relink", name, switchTo]); if (rl.code !== 0) throw new Error(rl.stderr.trim()); }
        const r = await this.cli(["rm", name]);
        if (r.code !== 0) {
          if (/is linked by/.test(r.stderr)) {
            const l = await this.cli(["links", name, "--json"]);
            const lines = l.code === 0 ? linkLines(JSON.parse(l.stdout)) : [];
            this.blocked = { lines, options: ["claude", ...this.rows.virtual.filter((v) => v.name !== name && !v.error).map((v) => v.name)] };
          } else notify({ title: "Harness not deleted", body: r.stderr.replace(/^herdr-harness: /, "").trim(), level: "error" });
        } else {
          notify({ title: "Harness deleted", body: r.stdout.trim() || name, level: "success" });
          this.selected = null; this.releaseDraft();
          await this.afterWrite(cx);
        }
      } catch (e) { notify({ title: "Harness not deleted", body: String(e.message ?? e), level: "error" }); }
      this.busy = false; this.confirm = null; cx.notify();
    });
  }

  restartMembers(cx) {
    const targets = linkLines(this.links.data).filter((l) => l.restart).map((l) => l.restart);
    if (!targets.length || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      let n = 0;
      for (const t of targets) {
        try { const r = await this.swarmCli(["restart", t.member, "--swarm", t.swarm]); if (r.code === 0) n++; else notify({ title: `Restart @${t.member}`, body: (r.stderr || r.stdout).trim(), level: "error" }); }
        catch (e) { notify({ title: `Restart @${t.member}`, body: String(e.message ?? e), level: "error" }); }
      }
      notify({ title: "Members restarted", body: `${n} of ${targets.length} restarted on the current settings`, level: n === targets.length ? "success" : "warning" });
      this.busy = false; this.loadLinks(cx); cx.notify();
    });
  }

  // ---------------------------------------------------------------- small pieces

  pill(t, text, color) { return div().flex_none().px(5).h(16).rounded(4).bg(color + "26").text_size(10).font_semibold().text_color(color).flex().items_center().child(text); }
  chip(t, id, text, on, onClick, tooltip, disabled = false) {
    const el = h_flex().id(id).flex_none().h(22).px(8).rounded(11).items_center().text_size(11).cursor_pointer()
      .bg(on ? t.accent + "26" : t.raised).text_color(disabled ? t.dim : on ? t.accent : t.muted)
      .when(!disabled, (e) => e.hover((s) => s.bg(on ? t.accent + "33" : t.hover).text_color(on ? t.accent : t.foreground)).on_click(onClick))
      .child(text);
    return tooltip ? el.tooltip(tooltip) : el;
  }
  button(t, id, text, kind, action, small = false) {
    const h = small ? 24 : 30;
    const colors = kind === "primary" ? [t.solid, t.solid, t.solid_foreground] : kind === "danger" ? [t.input, t.raised, t.blocked] : [t.input, t.raised, t.foreground];
    return h_flex().id(id).h(h).px(small ? 8 : 12).flex_none().items_center().rounded(small ? 6 : 8).text_size(small ? 11.5 : 12.5).font_medium().cursor_pointer()
      .border_1().border_color(colors[0]).bg(colors[1]).text_color(colors[2]).hover((s) => s.opacity(0.88)).on_click(action).child(text);
  }
  textInput(t, st) { return Input.new(st).h(30).px(9).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground); }
  field(t, label, el, hint = null) {
    return v_flex().gap(4).child(div().text_size(11).text_color(t.dim).child(label)).child(el).when(Boolean(hint), (e) => e.child(div().text_size(10.5).text_color(t.dim).child(hint)));
  }
  mono(t, text, color) { return div().text_size(11).text_color(color ?? t.muted).child(text); }
  link(t, id, text, onClick) { return div().id(id).text_size(11).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click(onClick).child(text); }

  // ---------------------------------------------------------------- left column

  listView(t) {
    const row = (id, main, sub, right, on, onClick) => h_flex().id(id).px(10).h(sub ? 44 : 30).gap(8).items_center().rounded(8).cursor_pointer()
      .bg(on ? t.raised : t.surface + "00").hover((s) => s.bg(on ? t.raised : t.hover)).on_click(onClick)
      .child(v_flex().flex_1().min_w(0).gap(1).child(div().text_size(12.5).font_medium().truncate().text_color(t.foreground).child(main)).when(Boolean(sub), (e) => e.child(div().text_size(10.5).truncate().text_color(t.dim).child(sub))))
      .when(Boolean(right), (e) => e.child(right));
    const section = (label) => div().px(12).pt(10).pb(3).text_size(11).font_medium().text_color(t.dim).child(label);
    const warnColor = { "never tested": t.working, failing: t.blocked, error: t.blocked };
    return v_flex().w(LEFT).flex_none().h_full().min_h(0).border_r(1).border_color(t.border)
      .child(v_flex().px(12).pt(14).pb(6).gap(2).child(div().text_size(16).font_semibold().child("Harnesses")).child(div().text_size(11.5).text_color(t.muted).child("Shared by Swarm and any agent you start")))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(8)
        .when(!this.loaded, (el) => el.child(div().px(12).py(8).text_size(12).text_color(this.error ? t.blocked : t.dim).child(this.error ?? "loading…")))
        .child(section("Built-in"))
        .children(this.rows.builtin.map((b) => row(`b-${b.name}`, b.name, null, this.pill(t, b.installed ? "installed" : "not found", b.installed ? t.done : t.dim), false, () => {})))
        .child(section("Virtual"))
        .children(this.rows.virtual.map((v) => row(`v-${v.name}`, v.name, v.sub, h_flex().gap(4).items_center().when(Boolean(v.linksText), (e) => e.child(div().text_size(10.5).text_color(t.dim).child(v.linksText))).when(Boolean(v.warn), (e) => e.child(this.pill(t, v.warn, warnColor[v.warn] ?? t.dim))), this.selected === v.name, (_e, cx) => { this.select(cx, v.name); cx.notify(); })))
        .when(this.loaded && this.rows.virtual.length === 0, (el) => el.child(div().px(12).py(6).text_size(11.5).text_color(t.dim).child("No virtual harnesses yet.")))
        .child(h_flex().id("new").mx(6).mt(10).h(32).items_center().justify_center().rounded(8).border_1().border_color(t.input).cursor_pointer().text_size(12).text_color(t.accent).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.openNew(cx); cx.notify(); }).child("+ New virtual harness")));
  }

  // ---------------------------------------------------------------- editor

  editor(t) {
    const d = this.draft;
    const sel = this.rowOf(this.selected);
    if (!d) {
      if (sel?.error) return v_flex().flex_1().p(24).gap(8).child(div().text_size(16).font_semibold().child(sel.name)).child(this.pill(t, "invalid TOML", t.blocked)).child(div().text_size(12.5).text_color(t.blocked).child(sel.error)).child(div().text_size(11.5).text_color(t.dim).child(`Fix ${this.root}/${sel.name}.toml by hand; it is not usable until it parses.`));
      return v_flex().flex_1().items_center().justify_center().gap(8).child(div().text_size(13).text_color(t.muted).child("Pick a virtual harness, or create one.")).child(div().text_size(11.5).text_color(t.dim).child("A virtual harness runs Claude Code or Codex on models served by LiteLLM, OpenRouter or your own gateway."));
    }
    const vars = varsFor(d.base);
    const name = d.name.value().trim();
    const title = d.saved ?? (name || "New virtual harness");
    const setBase = (b) => (_e, cx) => { d.base = b; this.dirty = true; this.schedulePreview(cx); cx.notify(); };
    const setKey = (k) => (_e, cx) => { d.keyFrom = k; this.dirty = true; this.schedulePreview(cx); cx.notify(); };
    const pickModel = (which, id) => (_e, cx) => { d[which].set_value(id); this.dirty = true; this.schedulePreview(cx); cx.notify(); };
    const modelChips = (which) => this.models.list.length
      ? h_flex().flex_wrap().gap(4).pt(4).children(this.models.list.map((id) => this.chip(t, `${which}-${id}`, id, d[which].value().trim() === id, pickModel(which, id))))
      : null;
    const envRow = (e, i) => h_flex().gap(6).items_center()
      .child(this.textInput(t, e.key).w(240))
      .child(this.textInput(t, e.value).flex_1())
      .child(this.button(t, `env-rm-${i}`, "×", "plain", (_ev, cx) => { try { e.key.release(); e.value.release(); } catch { /* released */ } d.env.splice(i, 1); this.dirty = true; this.schedulePreview(cx); cx.notify(); }, true));
    const linksBox = this.linksBox(t);
    const result = this.test.result;
    return v_flex().id("editor").flex_1().min_w(0).h_full().min_h(0).overflow_y_scrollbar().px(20).pt(14).pb(18).gap(14)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(16).font_semibold().child(title))
        .child(this.pill(t, "virtual", t.accent))
        .when(Boolean(d.saved), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`${this.root}/${d.saved}.toml`)))
        .child(div().flex_1())
        .when(Boolean(d.saved), (el) => el.child(this.button(t, "dup", "Duplicate", "plain", (_e, cx) => this.duplicate(cx), true)))
        .when(Boolean(d.saved), (el) => el.child(this.button(t, "del", this.confirm === "del" ? "Confirm delete" : "Delete", "danger", (_e, cx) => { if (this.confirm !== "del") { this.confirm = "del"; cx.notify(); return; } this.remove(cx); }, true))))
      .when(Boolean(this.blocked), (el) => el.child(this.blockedBox(t)))
      .child(this.field(t, "Name", this.textInput(t, d.name), d.saved && name !== d.saved && name ? `Save renames ${d.saved} → ${name} and rewrites its links` : "a-z, 0-9 and -; the link id used by roles, templates and swarms"))
      .child(this.field(t, "Based on harness", h_flex().gap(3).p(3).rounded(8).bg(t.background).border_1().border_color(t.input).flex_none()
        .children(BASES.map((b) => this.chip(t, `base-${b.name}`, b.label, d.base === b.name, setBase(b.name), b.ready ? null : `${b.name}: endpoint settings not confirmed yet`, !b.ready)))))
      .child(this.field(t, "Base API URL", this.textInput(t, d.base_url), vars.base_url))
      .child(this.field(t, "API key", v_flex().gap(6)
        .child(h_flex().gap(4).children(KEY_SOURCES.map(([k, label]) => this.chip(t, `key-${k}`, label, d.keyFrom === k, setKey(k)))))
        .when(d.keyFrom === "env", (el) => el.child(this.textInput(t, d.keyName)))
        .when(d.keyFrom === "keychain", (el) => el.child(this.textInput(t, d.keyItem)).child(this.keychainRow(t))), d.keyFrom === "keychain" ? `${vars.api_key} · read at launch with security find-generic-password` : d.keyFrom === "none" && d.base === "claude" ? "no key of its own: Claude Code's own login (or an inherited ANTHROPIC_API_KEY) is sent to this endpoint" : vars.api_key))
      .child(this.field(t, "Main model", v_flex().gap(2).child(h_flex().gap(8).items_center().child(this.textInput(t, d.main).flex_1())
        .child(this.button(t, "fetch", this.models.busy ? "fetching…" : this.models.list.length ? `↻ fetch · ${this.models.list.length} found` : "↻ fetch models", "plain", (_e, cx) => this.fetchModels(cx), true)))
        .when(Boolean(this.models.error), (el) => el.child(div().text_size(10.5).text_color(t.blocked).child(this.models.error)))
        .when(Boolean(modelChips("main")), (el) => el.child(modelChips("main"))), vars.main))
      .child(this.field(t, "Fast model", v_flex().gap(2).child(this.textInput(t, d.fast)).when(Boolean(modelChips("fast")), (el) => el.child(modelChips("fast"))), vars.fast))
      .child(this.field(t, "Extra environment", v_flex().gap(6)
        .when(d.env.length > 0, (el) => el.child(h_flex().gap(6).child(div().w(240).text_size(10.5).text_color(t.dim).child("Variable")).child(div().flex_1().text_size(10.5).text_color(t.dim).child("Value"))))
        .children(d.env.map(envRow))
        .child(this.link(t, "env-add", "+ Add variable", (_e, cx) => { d.env.push({ key: this.mk(cx, "VARIABLE", ""), value: this.mk(cx, "value", "") }); cx.notify(); }))))
      .child(this.field(t, "Command", div().p(9).rounded(8).bg(t.background).border_1().border_color(t.border).text_size(11.5).text_color(this.preview.error ? t.blocked : t.muted).child(this.preview.error ?? this.preview.text ?? ""), "what an agent started with this harness runs; keys shown as $NAME, never their value"))
      .when(Boolean(d.saved), (el) => el.child(linksBox))
      .child(h_flex().gap(10).items_center().pt(4)
        .child(this.button(t, "test", this.test.busy ? "testing…" : "Test connection", "plain", (_e, cx) => this.testConnection(cx)))
        .when(Boolean(result), (el) => el.child(div().text_size(11.5).text_color(result.ok ? t.done : t.blocked).child(result.ok ? `✓ ${result.status} OK · ${result.ms} ms · ${result.model ?? "model not reported"}` : `✗ ${result.error ?? "failed"}`)))
        .child(div().flex_1())
        .when(Boolean(d.saved), (el) => el.child(this.button(t, "open", "Open agent pane with it", "plain", () => this.openPane())))
        .child(this.button(t, "save", this.busy ? "…" : "Save", name && d.base_url.value().trim() && d.main.value().trim() ? "primary" : "plain", (_e, cx) => this.save(cx))));
  }

  /** Under the keychain item: is it there, store/replace it, remove it, and the terminal command. */
  keychainRow(t) {
    const item = this.draft.keyItem.value().trim();
    const ks = this.keyStatus;
    const known = item && ks.item === item && !ks.checking && ks.found !== null;
    const status = !item ? "name the keychain service to use" : ks.checking || !known ? "checking the keychain…" : ks.found ? "found in your login keychain" : "not in the keychain yet";
    const color = !item || !known ? t.dim : ks.found ? t.done : t.working;
    return v_flex().gap(6)
      .child(h_flex().gap(8).items_center().flex_wrap()
        .child(this.pill(t, status, color))
        .when(Boolean(item), (el) => el.child(this.button(t, "key-store", known && ks.found ? "Replace key…" : "Store key…", "plain", () => openOverlay({ mod: "harnesses", kind: "dialog", width: 520, height: 300, props: { view: "key", item } }), true)))
        .when(Boolean(item) && known && ks.found, (el) => el.child(this.button(t, "key-rm", this.confirm === "key-rm" ? "Confirm remove" : "Remove key", "danger", (_e, cx) => { if (this.confirm !== "key-rm") { this.confirm = "key-rm"; cx.notify(); return; } this.confirm = null; this.removeKey(cx); }, true))))
      .when(Boolean(item), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`By hand: security add-generic-password -a "$USER" -s ${item} -w   (prompts for the key; -U replaces an existing one)`)));
  }

  linksBox(t) {
    const lines = this.links.data ? linkLines(this.links.data) : [];
    const outdated = lines.some((l) => l.outdated);
    const restartable = lines.filter((l) => l.restart).length;
    return this.field(t, "Linked to", v_flex().rounded(8).border_1().border_color(t.border).bg(t.background)
      .when(this.links.busy, (el) => el.child(div().px(10).py(8).text_size(11.5).text_color(t.dim).child("looking…")))
      .when(!this.links.busy && lines.length === 0, (el) => el.child(div().px(10).py(8).text_size(11.5).text_color(t.dim).child("Nothing links here yet. Pick it in a Swarm role, a template's default harness, a new swarm, or open an agent pane with it.")))
      .children(lines.map((l, i) => h_flex().px(10).h(30).gap(8).items_center().border_b(i < lines.length - 1 ? 1 : 0).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(l.label))
        .when(l.outdated, (el) => el.child(this.pill(t, "outdated", t.working)))
        .when(Boolean(l.open), (el) => el.child(this.link(t, `open-${i}`, "Open ↗", () => run(l.open.command, l.open.args))))))
      .when(outdated || restartable > 0, (el) => el.child(h_flex().px(10).h(34).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().text_size(11).text_color(t.dim).child(outdated ? "Running agents keep their old environment until restarted." : "Swarm members can be restarted on the current settings."))
        .when(restartable > 0, (e) => e.child(this.button(t, "restart", `Restart ${restartable} member${restartable === 1 ? "" : "s"}`, "plain", (_e, cx) => this.restartMembers(cx), true))))),
      "anything that picks this harness gets these settings when it starts");
  }

  blockedBox(t) {
    const b = this.blocked;
    return v_flex().p(10).gap(8).rounded(8).border_1().border_color(t.blocked).bg(t.blocked + "14")
      .child(div().text_size(12.5).font_medium().text_color(t.blocked).child(`Delete is blocked: ${b.lines.length} link${b.lines.length === 1 ? "" : "s"} still use this harness`))
      .children(b.lines.map((l) => div().text_size(11.5).text_color(t.foreground).child(`· ${l.label}`)))
      .child(h_flex().flex_wrap().gap(6).items_center().child(div().text_size(11.5).text_color(t.muted).child("Switch them to:"))
        .children(b.options.map((o) => this.chip(t, `switch-${o}`, o, false, (_e, cx) => this.remove(cx, o))))
        .child(div().flex_1())
        .child(this.link(t, "blocked-cancel", "Cancel", (_e, cx) => { this.blocked = null; this.confirm = null; cx.notify(); })));
  }

  /** A footer-sized button: focuses the open Harnesses tab, or opens one. */
  launcher(t) {
    return h_flex().size_full().items_center().justify_center().border_t(1).border_color(t.border)
      .child(div().id("harnesses-open").size(28).rounded(7).flex().items_center().justify_center().cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip("Harnesses")
        .on_click(() => {
          const open = panes().find((p) => p.mod === "harnesses");
          if (open) run("pane.focus", { pane: open.pane });
          else run("tab.new", { name: "Harnesses", mod: "harnesses" });
        })
        .child(svg("mods/harnesses/icon.svg").size(15).text_color(t.muted)));
  }

  render(_cx) {
    const t = theme();
    if (props()?.view === "button") return this.launcher(t);
    if (props()?.view === "key") return this.keyDialog(t);
    const keyRev = shared("harnesses.key");
    if (keyRev && keyRev !== this.keyRev) { this.keyRev = keyRev; this.keyStatus.stale = true; this.checkKey(_cx); }
    return h_flex().id("root").size_full().min_h(0).items_start().bg(t.surface).text_color(t.foreground)
      .child(this.listView(t))
      .child(this.editor(t));
  }
}
