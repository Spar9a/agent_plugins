// Usage: what the coding agents cost, after t3code's Usage page. Cost and Tokens read local
// transcripts through the `herdr-usage` CLI; Limits shows each CLI's subscription windows.
// Props: { metric?: "cost" | "tokens" | "limits", days?: 1 | 7 | 30 | 90 } for a pane or tab;
// { view: "model" | "prices" | "reset", ... } for the dialogs this mod opens over itself;
// { view: "button" } for a layout block that opens the page (the sidebar footer's button);
// { part: "nav" } for a sidebar row that does the same.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, props, home, exec, settings, checking, nextCommand, machines, panes, run, notify, openOverlay, closeOverlay, shared, setShared, window as appWindow } from "herdr";
import {
  METRICS, WINDOWS, PROVIDERS, PROVIDER_ORDER, providerLabel, formatUsd, formatTokens, formatPercent, formatCount, plural, periodLabel,
  view, rankProviders, rankModels, chartBars, costTypeSegments, tokenTypeSegments, speedSegments, inkColor, fade,
  remainingPercent, elapsedShare, paceOf, resetsIn, ago, formatDuration, mergeSummaries, modelView, priceRows, priceChange,
} from "./logic.js";

const CHART_H = 180;
const PACE = { ahead: "ahead of pace", on: "on pace", under: "under pace" };
const REFRESH_MS = 5 * 60000;
const COMMANDS = { day: 1, week: 7, month: 30, quarter: 90 };
const PRICE_FIELDS = [["mapTo", "Map to", 150, "Optional"], ["input", "Input", 78, ""], ["output", "Output", 78, ""], ["cacheRead", "Cache read", 78, "Input rate"], ["cacheWrite", "Cache write", 78, "Input rate"]];

export default class Usage extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.now = Date.now();
    this.width = 900;
    this.handle = cx.focus_handle();
    if (p.view === "prices") return this.initPrices(cx, p);
    if (p.view || p.part === "nav") return;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("usage.prefs") ?? "{}") ?? {}; } catch { saved = {}; }
    this.metric = METRICS.some(([m]) => m === (p.metric ?? saved.metric)) ? p.metric ?? saved.metric : "limits";
    this.days = WINDOWS.some(([d]) => d === (p.days ?? saved.days)) ? p.days ?? saved.days : 30;
    this.hidden = Array.isArray(saved.hidden) ? saved.hidden.filter((x) => PROVIDER_ORDER.includes(x)) : [];
    this.hiddenEnvs = Array.isArray(saved.hiddenEnvs) ? saved.hiddenEnvs.filter((x) => typeof x === "string") : [];
    this.dismissed = Array.isArray(saved.dismissed) ? saved.dismissed : [];
    this.breakdown = saved.breakdown === "time" ? "time" : "model";
    this.summaries = {};
    this.limits = {};
    this.loading = {};
    this.errors = {};
    this.changed = shared("usage.changed") ?? null;
    if (checking()) return;
    this.refresh(cx, false);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (METRICS.some(([m]) => m === c)) this.pickMetric(cx, c);
        else if (COMMANDS[c]) { this.days = COMMANDS[c]; this.save(); this.refresh(cx, false); }
        else if (c === "by-model" || c === "by-time") { this.breakdown = c === "by-time" ? "time" : "model"; this.save(); }
        else if (c === "prices") this.openPrices();
        else if (c === "model") { const top = rankModels(view(this.summary(), this.hidden).models, this.metric)[0]; if (top) this.openModel(`${top.provider}:${top.model}`); }
        else if (c === "refresh") this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.timer.every(REFRESH_MS, (cx) => { if (appWindow()?.visible) this.refresh(cx, true); });
  }

  save() {
    localStorage.setItem("usage.prefs", JSON.stringify({ metric: this.metric, days: this.days, hidden: this.hidden, hiddenEnvs: this.hiddenEnvs, dismissed: this.dismissed, breakdown: this.breakdown }));
  }

  // ---------------------------------------------------------------- data

  /** This computer, then each connected machine: t3code's environments. */
  envs() {
    const remote = machines().filter((m) => m.name !== null && m.layout === "ready").map((m) => ({ id: m.name, label: m.name }));
    return [{ id: null, label: "This computer" }, ...remote];
  }
  shownEnvs() { const all = this.envs(); return all.length === 1 ? all : all.filter((e) => !this.hiddenEnvs.includes(e.id ?? "")); }

  // The CLI, installed by install.sh; it does the reading, pricing and asking. On another
  // machine it has to be installed there too.
  async cli(args, timeout, env = null) {
    if (env !== null) return exec("herdr-usage", args, { timeout, on: env });
    let last = null;
    for (const p of [`${home()}/.local/bin/herdr-usage`, "herdr-usage"]) {
      try { return await exec(p, args, { timeout }); } catch (e) { last = e; }
    }
    throw new Error(`herdr-usage not found (${last?.message ?? "install.sh puts it in ~/.local/bin"})`);
  }

  async json(args, timeout, env = null) {
    const r = await this.cli(args, timeout, env);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `herdr-usage exited ${r.code}`);
    return JSON.parse(r.stdout);
  }

  /** Loads what the shown tab needs. `force` reloads data already on screen. */
  refresh(cx, force) {
    this.now = Date.now();
    for (const env of this.shownEnvs()) {
      if (this.metric === "limits") this.loadLimits(cx, env.id, force);
      else this.loadSummary(cx, env.id, this.days, force);
    }
  }

  loadSummary(cx, env, days, force) {
    const key = `${env ?? ""}|${days}`;
    if (this.loading[key] || (this.summaries[key] && !force)) return;
    this.loading[key] = true;
    cx.spawn(async (cx) => {
      try {
        this.summaries[key] = await this.json(["summary", "--days", String(days), "--json"], 180000, env);
        delete this.errors[key];
      } catch (e) {
        this.errors[key] = String(e.message ?? e);
      }
      this.loading[key] = false;
      this.now = Date.now();
      cx.notify();
    });
  }

  loadLimits(cx, env, force) {
    const key = `${env ?? ""}|limits`;
    if (this.loading[key] || (this.limits[key] && !force)) return;
    this.loading[key] = true;
    cx.spawn(async (cx) => {
      // The last report shows at once; the live one replaces it when every CLI has answered.
      if (!this.limits[key]) {
        try { const held = await this.json(["limits", "--cached", "--json"], 15000, env); if (held.checkedAt) { this.limits[key] = held; cx.notify(); } } catch { /* first run */ }
      }
      try {
        this.limits[key] = await this.json(["limits", "--json"], 60000, env);
        delete this.errors[key];
      } catch (e) {
        this.errors[key] = String(e.message ?? e);
      }
      this.loading[key] = false;
      this.now = Date.now();
      cx.notify();
    });
  }

  pickMetric(cx, metric) {
    this.metric = metric;
    this.save();
    this.refresh(cx, false);
  }

  keyOf(env) { return `${env.id ?? ""}|${this.metric === "limits" ? "limits" : this.days}`; }
  busy() { return this.shownEnvs().some((e) => this.loading[this.keyOf(e)]); }
  problems() {
    const many = this.envs().length > 1;
    return this.shownEnvs().filter((e) => this.errors[this.keyOf(e)]).map((e) => (many ? `${e.label}: ${this.errors[this.keyOf(e)]}` : this.errors[this.keyOf(e)]));
  }

  /** The shown machines' summaries for this window, as one. */
  summary() {
    const many = this.envs().length > 1;
    return mergeSummaries(this.shownEnvs().map((e) => ({ summary: this.summaries[`${e.id ?? ""}|${this.days}`], env: e.id, label: many ? e.label : null })));
  }

  accounts() {
    const many = this.envs().length > 1;
    return this.shownEnvs().flatMap((e) => (this.limits[`${e.id ?? ""}|limits`]?.accounts ?? []).map((a) => ({ ...a, env: e.id, envLabel: many ? e.label : null })));
  }

  color(t, provider) {
    const p = PROVIDERS[provider];
    return p?.color ?? (p?.ink ? inkColor(t.foreground, p.ink) : t.foreground);
  }

  openPrices(model) {
    const s = this.summary();
    openOverlay({ mod: "usage", kind: "dialog", width: 860, height: 560, props: { view: "prices", model: model ?? null, models: (s?.models ?? []).map((m) => ({ provider: m.provider, model: m.model, totalTokens: m.totalTokens, unpricedTokens: m.unpricedTokens ?? 0 })), envs: this.shownEnvs() } });
  }

  openModel(key) {
    const s = this.summary();
    if (!s) return;
    const periods = s.periods.filter((p) => p.byModel?.[key]).map((p) => ({ key: p.key, byProvider: {}, byModel: { [key]: p.byModel[key] } }));
    openOverlay({ mod: "usage", kind: "dialog", width: 760, height: 600, props: { view: "model", key, metric: this.metric, summary: { window: s.window, providers: s.providers, models: s.models, periods } } });
  }

  // ---------------------------------------------------------------- pieces

  segmented(t, name, options, value, onPick) {
    return h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.chrome).border_1().border_color(t.border).children(options.map(([id, label]) =>
      div().id(`${name}-${id}`).px(9).h(22).rounded(6).flex().items_center().text_size(11.5).cursor_pointer().whitespace_nowrap()
        .bg(value === id ? t.raised : fade(t.chrome, 0)).text_color(value === id ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { onPick(cx, id); cx.notify(); })
        .child(label)));
  }

  mark(t, provider, size = 14) {
    const p = PROVIDERS[provider];
    if (!p?.icon) return div().size(size).flex_none();
    return p.tint ? svg(p.icon).size(size).flex_none().text_color(t.foreground) : image(p.icon).size(size).flex_none();
  }

  chip(t, id, label, on, dot, tooltip, onClick) {
    return h_flex().id(id).flex_none().h(22).px(8).gap(6).rounded(11).items_center().text_size(11).cursor_pointer()
      .bg(on ? t.raised : fade(t.chrome, 0)).border_1().border_color(on ? t.raised : t.border).text_color(on ? t.foreground : t.dim)
      .hover((s) => s.text_color(t.foreground)).tooltip(tooltip).on_click(onClick)
      .when(Boolean(dot), (el) => el.child(div().size(7).flex_none().rounded(4).bg(on ? dot : t.dim)))
      .child(label);
  }

  button(t, id, label, primary, onClick) {
    return div().id(id).flex_none().h(26).px(10).rounded(7).flex().items_center().text_size(12).font_medium().cursor_pointer().whitespace_nowrap()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => s.opacity(0.88)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(onClick).child(label);
  }

  header(t, present) {
    const limits = this.metric === "limits";
    const all = this.envs();
    const envChips = all.length > 1 ? all.map((e) => {
      const on = !this.hiddenEnvs.includes(e.id ?? "");
      return this.chip(t, `env-${e.id ?? "local"}`, e.label, on, null, on ? `Leave out ${e.label}` : `Include ${e.label}`, (_e, cx) => {
        this.hiddenEnvs = on ? [...this.hiddenEnvs, e.id ?? ""] : this.hiddenEnvs.filter((x) => x !== (e.id ?? ""));
        this.save(); this.refresh(cx, false); cx.notify();
      });
    }) : [];
    const chips = PROVIDER_ORDER.filter((p) => present.has(p) || this.hidden.includes(p)).map((p) => {
      const on = !this.hidden.includes(p);
      return this.chip(t, `prov-${p}`, providerLabel(p), on, this.color(t, p), on ? `Hide ${providerLabel(p)}` : `Show ${providerLabel(p)}`, (_e, cx) => {
        this.hidden = on ? [...this.hidden, p] : this.hidden.filter((x) => x !== p); this.save(); cx.notify();
      });
    });
    const icon = (id, file, tip, onClick, busy) => div().id(id).flex_none().size(26).rounded(7).flex().items_center().justify_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(tip).on_click(onClick)
      .child(busy ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900) : svg(file).size(13).text_color(t.muted));
    return h_flex().flex_none().flex_wrap().px(16).py(8).gap_x(10).gap_y(8).items_center().border_b(1).border_color(t.border)
      .child(div().text_size(13).font_semibold().child("Usage"))
      .children(envChips)
      .when(envChips.length > 0 && chips.length > 0, (el) => el.child(div().w(1).h(14).bg(t.border)))
      .children(chips)
      .child(div().flex_1())
      .when(!limits, (el) => el.child(this.segmented(t, "win", WINDOWS, this.days, (cx, d) => { this.days = d; this.save(); this.refresh(cx, false); })))
      .child(this.segmented(t, "metric", METRICS, this.metric, (cx, m) => this.pickMetric(cx, m)))
      .when(!limits, (el) => el.child(icon("prices", "mods/usage/sliders.svg", "Model prices", () => this.openPrices(), false)))
      .child(icon("refresh", "mods/usage/refresh.svg", limits ? "Refresh limits" : "Refresh usage", (_e, cx) => { this.refresh(cx, true); cx.notify(); }, this.busy()));
  }

  heading(t, text) { return div().text_size(13).font_medium().text_color(t.foreground).child(text); }

  note(t, text, color) { return div().py(40).text_size(12.5).text_color(color ?? t.muted).text_center().child(text); }

  providerRows(t, v, metric) {
    return rankProviders(v.providers, metric).map((p) =>
      v_flex().gap(2)
        .child(h_flex().gap(8).items_center()
          .child(div().size(8).flex_none().rounded(4).bg(this.color(t, p.provider)))
          .child(this.mark(t, p.provider))
          .child(div().text_size(13).truncate().child(providerLabel(p.provider)))
          .child(div().text_size(10.5).text_color(t.muted).whitespace_nowrap().child(plural(p.sessions, "session")))
          .child(div().flex_1())
          .child(div().text_size(13).font_medium().child(metric === "cost" ? formatUsd(p.costUsd) : formatTokens(p.totalTokens))))
        .child(div().text_size(11.5).text_color(t.muted).child(metric === "cost"
          ? `${formatPercent(p.costShare)} of cost · ${formatTokens(p.totalTokens)} tokens`
          : `${formatPercent(p.tokenShare)} of tokens · ${formatUsd(p.costUsd)}`)));
  }

  chart(t, periods, order, win, metric) {
    const { max, bars } = chartBars(periods, win.keys, metric, order);
    const fmt = metric === "cost" ? formatUsd : formatTokens;
    const gap = bars.length > 60 ? 1 : bars.length > 14 ? 3 : 10;
    const labels = [bars[0], bars[Math.floor((bars.length - 1) / 2)], bars[bars.length - 1]].filter(Boolean).map((b) => periodLabel(b.key));
    const column = (b) => {
      const parts = b.parts.map((x, i) => div().w_full().flex_none().h(Math.max(1, (x.value / max) * CHART_H)).bg(this.color(t, x.provider))
        .when(i === b.parts.length - 1, (el) => el.rounded_t(2)));
      // Drawn top down, so the last provider in the order is laid first.
      return v_flex().id(`bar-${b.key}`).flex_1().min_w(0).h(CHART_H).justify_end().hover((s) => s.bg(t.hover))
        .tooltip(`${periodLabel(b.key)} · ${fmt(b.total)}${b.parts.length > 1 ? ` (${b.parts.map((x) => `${providerLabel(x.provider)} ${fmt(x.value)}`).join(", ")})` : ""}`)
        .children(parts.reverse());
    };
    return h_flex().gap(8).items_start()
      .child(v_flex().flex_none().w(52).h(CHART_H).justify_between().items_end().text_size(10.5).text_color(t.dim)
        .child(fmt(max)).child(fmt(max / 2)).child(metric === "cost" ? "$0" : "0"))
      .child(v_flex().flex_1().min_w(0).gap(4)
        .child(h_flex().h(CHART_H).gap(gap).items_end().border_b(1).border_color(t.border).children(bars.map(column)))
        .child(h_flex().justify_between().text_size(10.5).text_color(t.dim).children(labels.map((l) => div().child(l)))));
  }

  totals(t, v) {
    const cell = (label, value) => v_flex().flex_1().min_w(110).gap(2)
      .child(div().text_size(11.5).text_color(t.muted).child(label))
      .child(div().text_size(15).font_medium().child(value));
    return v_flex().gap(8)
      .child(this.heading(t, "Totals"))
      .child(h_flex().flex_wrap().gap_x(24).gap_y(14)
        .child(cell("Processed tokens", formatTokens(v.totalTokens)))
        .child(cell("Cached input", formatTokens(v.cachedInputTokens)))
        .child(cell("Uncached input", formatTokens(v.uncachedInputTokens)))
        .child(cell("Output", formatTokens(v.outputTokens)))
        .child(cell("Cache savings", formatUsd(v.cacheSavingsUsd))));
  }

  shareBar(t, label, segments, fmt, aside) {
    const shown = segments.filter((s) => s.value > 0);
    const total = shown.reduce((n, s) => n + s.value, 0);
    if (total <= 0) return null;
    return v_flex().flex_1().min_w(260).gap(9)
      .child(h_flex().items_center().gap(10).child(this.heading(t, label)).child(div().flex_1()).when(Boolean(aside), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(aside))))
      .child(h_flex().h(8).gap(2).children(shown.map((s, i) =>
        div().id(`seg-${label}-${i}`).h_full().min_w(4).flex_basis(0).flex_grow((s.value / total) * 100).rounded(2).bg(inkColor(t.foreground, s.ink))
          .tooltip(`${s.label} · ${fmt(s.value)} · ${formatPercent(s.value / total)}`))))
      .child(h_flex().flex_wrap().gap_x(14).gap_y(4).text_size(11.5).children(shown.map((s) =>
        h_flex().gap(6).items_center()
          .child(div().size(8).flex_none().rounded(2).bg(inkColor(t.foreground, s.ink)))
          .child(div().text_color(t.muted).child(s.label))
          .child(div().child(fmt(s.value))))));
  }

  shares(t, metric, tokens, categoryCost, speedCost) {
    const speed = speedCost.fast + speedCost.ultrafast > 0 ? this.shareBar(t, "Cost by speed", speedSegments(speedCost), formatUsd, `Premium ${formatUsd(speedCost.premium)}`) : null;
    return (metric === "tokens"
      ? [this.shareBar(t, "Tokens by type", tokenTypeSegments(tokens), formatTokens)]
      : [this.shareBar(t, "Cost by type", costTypeSegments(categoryCost), formatUsd), speed]).filter(Boolean);
  }

  modelTable(t, v, metric, wide) {
    const models = rankModels(v.models, metric);
    const value = (m) => (metric === "tokens" ? m.totalTokens : m.costUsd);
    const peak = models.reduce((n, m) => Math.max(n, value(m)), 0);
    const cell = (w) => div().flex_none().w(w).text_right().whitespace_nowrap();
    const head = h_flex().py(7).px(8).border_b(1).border_color(t.border).text_size(11.5).text_color(t.muted)
      .child(div().flex_none().w(26).child("#")).child(div().flex_1().child("Model"))
      .child(cell(84).child("Cost")).when(wide, (el) => el.child(cell(70).child("Share"))).child(cell(76).child("Tokens"));
    if (!models.length) return v_flex().child(head).child(this.note(t, "No activity in this window."));
    return v_flex().child(head).children(models.map((m, i) => {
      const s = metric === "tokens" ? m.tokenShare : m.costUnknown ? null : m.costShare;
      return h_flex().id(`model-${m.provider}-${m.model}`).py(9).px(8).items_center().border_b(1).border_color(fade(t.border, 0.5)).text_size(13).text_color(t.muted).cursor_pointer()
        .hover((el) => el.bg(t.hover)).on_click(() => this.openModel(`${m.provider}:${m.model}`))
        .child(div().flex_none().w(26).text_size(11.5).child(String(i + 1)))
        .child(v_flex().flex_1().min_w(0).gap(5)
          .child(h_flex().gap(8).items_center().child(this.mark(t, m.provider, 13)).child(div().truncate().text_color(t.foreground).child(m.model)))
          .when(value(m) > 0 && peak > 0, (el) => el.child(div().h(2).max_w(190).child(
            div().h_full().min_w(8).w(`${(value(m) / peak) * 100}%`).rounded(1).bg(this.color(t, m.provider))))))
        .child(m.costUnknown ? cell(84).child("Unpriced") : cell(84).text_color(t.foreground).child(formatUsd(m.costUsd)))
        .when(wide, (el) => el.child(cell(70).child(s === null ? "" : formatPercent(s))))
        .child(cell(76).child(formatTokens(m.totalTokens)));
    }));
  }

  timeTable(t, v, hourly) {
    const order = PROVIDER_ORDER.filter((p) => v.providers.some((x) => x.provider === p));
    const cell = (w = 96) => div().flex_none().w(w).text_right().whitespace_nowrap();
    const head = h_flex().py(7).px(8).border_b(1).border_color(t.border).text_size(11.5).text_color(t.muted)
      .child(div().flex_1().child(hourly ? "Hour" : "Day"))
      .children(order.map((p) => cell().child(providerLabel(p))))
      .child(cell().child("Total")).child(cell(76).child("Tokens"));
    if (!v.periods.length) return v_flex().child(head).child(this.note(t, "No activity in this window."));
    return v_flex().child(head).children(v.periods.slice().reverse().map((p) =>
      h_flex().id(`period-${p.key}`).py(8).px(8).items_center().border_b(1).border_color(fade(t.border, 0.5)).text_size(13).text_color(t.muted)
        .hover((el) => el.bg(t.hover))
        .child(div().flex_1().text_color(t.foreground).child(periodLabel(p.key)))
        .children(order.map((name) => cell().child(formatUsd(p.byProvider[name]?.costUsd ?? 0))))
        .child(cell().text_color(t.foreground).child(formatUsd(p.costUsd)))
        .child(cell(76).child(formatTokens(p.totalTokens)))));
  }

  /** "Let Herdr use Cursor's sign-in?": asked once per provider, as t3code asks before reading one. */
  accessPrompts(t, requests) {
    const open = requests.filter((r) => !this.dismissed.includes(`${r.env ?? ""}|${r.provider}`));
    return open.map((r) => h_flex().id(`access-${r.env ?? "local"}-${r.provider}`).gap(10).px(12).py(10).rounded(8).bg(t.raised).items_center()
      .child(this.mark(t, r.provider, 16))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(12.5).font_medium().child(`Read ${r.label ?? providerLabel(r.provider)} usage${r.envLabel ? ` on ${r.envLabel}` : ""}?`))
        .child(div().text_size(11.5).text_color(t.muted).child(`Its figures come from the ${r.label ?? providerLabel(r.provider)} service, so Herdr has to use that sign-in to ask for them. Nothing else is read or sent.`)))
      .child(this.button(t, `deny-${r.provider}`, "Not now", false, (_e, cx) => { this.dismissed = [...this.dismissed, `${r.env ?? ""}|${r.provider}`]; this.save(); cx.notify(); }))
      .child(this.button(t, `allow-${r.provider}`, "Allow", true, (_e, cx) => {
        cx.spawn(async (cx) => {
          try { await this.json(["access", "allow", r.provider, "--json"], 15000, r.env ?? null); } catch (e) { notify({ title: "Usage: could not save", body: String(e.message ?? e), level: "error" }); }
          this.refresh(cx, true);
          cx.notify();
        });
      })));
  }

  overview(t, summary, metric) {
    const v = view(summary, this.hidden);
    const hourly = summary.window.resolution === "hour";
    const wide = this.width >= 760;
    const sub = `${plural(v.sessions, "session")}${metric === "cost" ? " · API estimate" : ""}${metric === "cost" && v.unpricedShare > 0 ? ` · excludes ${formatPercent(v.unpricedShare)} unpriced records` : ""}`;
    const figures = v_flex().gap(18).when(wide, (el) => el.flex_none().w(280))
      .child(v_flex().gap(3)
        .child(div().text_size(32).font_semibold().child(metric === "cost" ? formatUsd(v.costUsd) : formatTokens(v.totalTokens)))
        .child(div().text_size(11.5).text_color(t.muted).child(sub)))
      .children(this.providerRows(t, v, metric));
    const order = PROVIDER_ORDER.filter((p) => v.providers.some((x) => x.provider === p));
    const chart = v_flex().flex_1().min_w(0).gap(10)
      .child(this.heading(t, `${hourly ? "Hourly" : "Daily"} ${metric === "tokens" ? "processed tokens" : "cost"}`))
      .child(this.chart(t, v.periods, order, summary.window, metric));
    const problems = summary.sources.filter((s) => s.message && !this.hidden.includes(s.provider)).map((s) => `${providerLabel(s.provider)}: ${s.message}`);
    if (summary.pricing.status === "unavailable") problems.push("Model prices could not be loaded, so costs read as unpriced. Refresh when you are online.");
    const pricing = summary.pricing;
    const foot = `Prices: ${pricing.source} (${pricing.status}${pricing.fetchedAt ? `, ${ago(pricing.fetchedAt, this.now)}` : ""})${pricing.overrides ? ` + ${plural(pricing.overrides, "custom price")}` : ""} · read ${ago(summary.readAt, this.now)} · ${formatCount(v.records)} requests`;
    return v_flex().gap(26)
      .children(this.accessPrompts(t, summary.accessRequests ?? []))
      .children(problems.map((m) => div().text_size(12.5).text_color(t.blocked).child(m)))
      .child((wide ? h_flex().items_start() : v_flex()).gap(28).child(figures).child(chart))
      .child(this.totals(t, v))
      .when(v.totalTokens > 0, (el) => el.child(h_flex().flex_wrap().gap_x(48).gap_y(26).items_start().children(this.shares(t, metric, v, v.categoryCost, v.speedCost))))
      .child(v_flex().gap(8)
        .child(h_flex().items_center().child(this.heading(t, "Breakdown")).child(div().flex_1())
          .child(this.segmented(t, "bd", [["model", "Model"], ["time", hourly ? "Hour" : "Day"]], this.breakdown, (_cx, b) => { this.breakdown = b; this.save(); })))
        .child(this.breakdown === "model" ? this.modelTable(t, v, metric, wide) : this.timeTable(t, v, hourly)))
      .child(div().text_size(10.5).text_color(t.dim).child(foot));
  }

  windowRow(t, account, w, wide) {
    const left = remainingPercent(w);
    const elapsed = elapsedShare(w, this.now);
    const pace = paceOf(w, this.now);
    const reset = resetsIn(w, this.now);
    const color = left <= 10 ? t.blocked : this.color(t, account.provider);
    const bar = div().id(`bar-${account.env ?? "local"}-${account.provider}-${w.id}`).relative().flex_1().min_w(60).h(8).rounded(4).bg(t.raised)
      .tooltip(`${left}% left${elapsed === null ? "" : ` · ${Math.round((1 - elapsed) * 100)}% of the window left. The line is where even spending would be.`}`)
      .when(left > 0, (el) => el.child(div().absolute().left(0).top(0).h(8).w(`${left}%`).rounded(4).bg(color)))
      .when(elapsed !== null, (el) => el.child(div().absolute().top(-3).left(`${Math.round((1 - elapsed) * 100)}%`).w(2).h(14).rounded(1).bg(t.foreground)));
    return h_flex().gap(14).items_center().min_h(26)
      .child(h_flex().flex_none().w(wide ? 190 : 150).gap(8).items_center().text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(w.label))
        .child(div().flex_none().font_medium().child(`${left}% left`)))
      .child(bar)
      .child(h_flex().flex_none().w(wide ? 190 : 110).gap(8).justify_end().text_size(11.5).text_color(t.muted).whitespace_nowrap()
        .when(wide && pace !== null, (el) => el.child(div().text_color(pace === "ahead" ? t.blocked : t.dim).child(PACE[pace])))
        .child(div().child(reset ?? "")));
  }

  /** Banked limit resets. Codex's can be used from here, after a confirmation. */
  resetCredits(t, a) {
    const c = a.resetCredits;
    if (!c || !(c.availableCount > 0)) return null;
    const expires = (at) => { const ms = at ? Date.parse(at) - this.now : NaN; return ms > 0 ? ` · next expires in ${formatDuration(ms)}` : ""; };
    const lines = c.options?.length
      ? c.options.map((o) => `${plural(o.availableCount, o.label.toLowerCase())}${expires(o.expiresAt)} · ${o.description}`)
      : [`${plural(c.availableCount, "reset credit")}${expires(c.nextExpiresAt)}`];
    return v_flex().gap(4).text_size(11.5).text_color(t.muted)
      .children(lines.map((l) => div().child(l)))
      .when(Boolean(c.redeemable), (el) => el.child(h_flex().pt(2).child(this.button(t, `reset-${a.env ?? "local"}-${a.provider}`, "Use a reset…", false, () =>
        openOverlay({ mod: "usage", kind: "dialog", width: 420, height: 170, props: { view: "reset", provider: a.provider, label: a.label, env: a.env ?? null } })))))
      .when(!c.redeemable && Boolean(c.redeem), (el) => el.child(div().text_color(t.dim).child(c.redeem)));
  }

  limitsView(t) {
    const all = this.accounts();
    const loaded = this.shownEnvs().some((e) => this.limits[`${e.id ?? ""}|limits`]);
    if (!loaded) return this.note(t, this.busy() ? "Asking your agents for their limits…" : this.problems()[0] ?? "No limits yet.", !this.busy() && this.problems().length ? t.blocked : null);
    const wide = this.width >= 760;
    const accounts = all.filter((a) => !this.hidden.includes(a.provider));
    if (!accounts.length) return this.note(t, all.length ? "Every provider is hidden." : "No agent CLI found. Install Claude Code or Codex to see limits.");
    const checked = this.shownEnvs().map((e) => this.limits[`${e.id ?? ""}|limits`]?.checkedAt).filter(Boolean).sort()[0];
    return v_flex().gap(22)
      .children(this.accessPrompts(t, accounts.filter((a) => a.needsAccess).map((a) => ({ provider: a.provider, label: a.label, env: a.env, envLabel: a.envLabel }))))
      .children(accounts.filter((a) => !a.needsAccess).map((a) => v_flex().gap(10).pb(20).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(this.mark(t, a.provider, 16))
          .child(div().text_size(13).font_medium().child(a.label))
          .when(Boolean(a.plan), (el) => el.child(div().flex_none().px(6).h(17).rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).flex().items_center().child(String(a.plan))))
          .when(Boolean(a.envLabel), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(a.envLabel)))
          .child(div().flex_1())
          .when(Boolean(a.staleSince), (el) => el.child(div().text_size(10.5).text_color(t.blocked).child(`last read ${ago(a.staleSince, this.now)}`))))
        .children(a.windows.map((w) => this.windowRow(t, a, w, wide)))
        .when(Boolean(a.unavailable), (el) => el.child(div().text_size(12).text_color(a.windows.length ? t.dim : t.muted).child(a.unavailable.message)))
        .when(!a.unavailable && a.windows.length === 0, (el) => el.child(div().text_size(12).text_color(t.muted).child("No limit windows reported.")))
        .when(Boolean(this.resetCredits(t, a)), (el) => el.child(this.resetCredits(t, a)))))
      .child(div().text_size(10.5).text_color(t.dim).child(`Checked ${ago(checked, this.now) ?? "never"} · reported by each agent for the account it is signed in to`));
  }

  body(t, summary) {
    if (this.metric === "limits") return this.limitsView(t);
    if (!summary) return this.note(t, this.busy() ? "Reading transcripts…" : this.problems()[0] ?? "No usage yet.", !this.busy() && this.problems().length ? t.blocked : null);
    return this.overview(t, summary, this.metric);
  }

  // ---------------------------------------------------------------- dialogs

  dialog(t, title, subtitle, body, footer) {
    const { overlay } = props() ?? {};
    return v_flex().id("dialog").size_full().min_h(0).bg(t.popover).text_color(t.foreground).track_focus(this.handle)
      .child(h_flex().flex_none().px(18).pt(16).pb(12).gap(10).items_start()
        .child(v_flex().flex_1().min_w(0).gap(3).child(title).when(Boolean(subtitle), (el) => el.child(div().text_size(12).text_color(t.muted).child(subtitle))))
        .child(div().id("close").flex_none().size(24).rounded(6).flex().items_center().justify_center().text_size(15).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(overlay)).child("×")))
      .child(v_flex().id("dialog-body").flex_1().min_h(0).px(18).pb(14).overflow_y_scrollbar().child(body))
      .when(Boolean(footer), (el) => el.child(h_flex().flex_none().px(18).py(12).gap(10).items_center().border_t(1).border_color(t.border).child(footer)));
  }

  modelDialog(t) {
    const { key, metric, summary, overlay } = props();
    const m = modelView(summary, key);
    if (!m) return this.dialog(t, div().text_size(15).font_semibold().child("Model"), null, this.note(t, "This model is no longer in the window."));
    const shown = m.costUnknown || metric === "tokens" ? "tokens" : "cost";
    const stats = [["Cost", m.costUnknown ? "Unpriced" : formatUsd(m.costUsd)], ["Tokens", formatTokens(m.totalTokens)],
      m.perMillion === null ? null : ["Per 1M tokens", formatUsd(m.perMillion)], m.cacheHit === null ? null : ["Cache hit", formatPercent(m.cacheHit)]].filter(Boolean);
    const body = v_flex().gap(26).pt(6)
      .child(h_flex().flex_wrap().gap_x(24).gap_y(14).children(stats.map(([label, value]) => v_flex().flex_1().min_w(120).gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child(label))
        .child(div().text_size(22).font_semibold().child(value)))))
      .child(this.chart(t, m.periods, [m.provider], summary.window, shown))
      .child(h_flex().flex_wrap().gap_x(40).gap_y(24).items_start().children([
        m.costUnknown ? null : this.shareBar(t, "Cost by type", costTypeSegments(m.categoryCost), formatUsd),
        this.shareBar(t, "Tokens by type", tokenTypeSegments(m), formatTokens),
        m.speedCost.fast + m.speedCost.ultrafast > 0 ? this.shareBar(t, "Cost by speed", speedSegments(m.speedCost), formatUsd, `Premium ${formatUsd(m.speedCost.premium)}`) : null,
      ].filter(Boolean)));
    const footer = (m.unpricedTokens ?? 0) > 0
      ? h_flex().flex_1().gap(10).items_center()
        .child(div().flex_1().text_size(12).text_color(t.muted).child(`${formatTokens(m.unpricedTokens)} ${Math.round(m.unpricedTokens) === 1 ? "token has" : "tokens have"} no known price`))
        .child(this.button(t, "set-price", "Set price", true, () => {
          closeOverlay(overlay);
          openOverlay({ mod: "usage", kind: "dialog", width: 860, height: 560, props: { view: "prices", model: m.model, models: summary.models.map((x) => ({ provider: x.provider, model: x.model, totalTokens: x.totalTokens, unpricedTokens: x.unpricedTokens ?? 0 })), envs: [{ id: null, label: "This computer" }] } });
        }))
      : null;
    return this.dialog(t,
      h_flex().gap(8).items_center().child(this.mark(t, m.provider, 18)).child(div().text_size(15).font_semibold().truncate().child(m.model)),
      `${providerLabel(m.provider)}${m.costUnknown ? "" : ` · ${formatPercent(m.costShare)} of cost`}`, body, footer);
  }

  // The price editor: one row per model with its own price or mapping, the rest of the usage
  // below, and an empty row for a model that has not been used yet.
  initPrices(cx, p) {
    this.rows = null;
    this.saving = false;
    this.formError = null;
    if (checking()) { this.rows = []; return; }
    cx.spawn(async (cx) => {
      let overrides = {};
      try { overrides = await this.json(["price", "ls", "--json"], 15000, p.envs?.[0]?.id ?? null); } catch (e) { this.formError = String(e.message ?? e); }
      const rows = priceRows(overrides, p.models);
      if (p.model && !rows.some((r) => r.model === p.model)) rows.unshift({ model: p.model, mapTo: "", input: "", output: "", cacheRead: "", cacheWrite: "", custom: false, unpriced: true });
      rows.sort((a, b) => Number(b.model === p.model) - Number(a.model === p.model));
      rows.push({ model: "", mapTo: "", input: "", output: "", cacheRead: "", cacheWrite: "", custom: false, fresh: true });
      this.rows = rows.map((before) => {
        const state = {};
        for (const [field, , , hint] of [["model", "", 0, "Model ID"], ...PRICE_FIELDS]) {
          state[field] = InputState.new({ placeholder: hint });
          state[field].set_value(String(before[field] ?? ""));
          state[field].on("change", (_e, cx) => { this.formError = null; cx.notify(); });
        }
        return { before, state };
      });
      cx.notify();
      const first = this.rows.find((r) => r.before.model === p.model) ?? this.rows[0];
      cx.timer.after(60, () => first?.state.input.focus());
    });
  }

  priceChanges() {
    return (this.rows ?? []).map((r) => priceChange(r.before.fresh ? null : r.before, Object.fromEntries(Object.entries(r.state).map(([k, s]) => [k, s.value()])))).filter(Boolean);
  }

  savePrices(cx) {
    const { overlay, envs } = props();
    const changes = this.priceChanges();
    const bad = changes.find((c) => c.error);
    if (bad) { this.formError = bad.error; cx.notify(); return; }
    if (!changes.length || this.saving) return;
    this.saving = true;
    cx.spawn(async (cx) => {
      try {
        for (const env of envs?.length ? envs : [{ id: null }]) {
          for (const c of changes) await this.json(c.rm ? ["price", "rm", c.rm, "--json"] : ["price", "set", c.set, ...c.flags, "--json"], 15000, env.id ?? null);
        }
        setShared("usage.changed", Date.now());
        closeOverlay(overlay);
      } catch (e) {
        this.formError = `Not saved · ${String(e.message ?? e)}`;
      }
      this.saving = false;
      cx.notify();
    });
  }

  pricesDialog(t) {
    const { overlay, envs } = props();
    const field = (state, w) => Input.new(state).flex_none().w(w).h(26).px(7).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground);
    const head = h_flex().gap(8).pb(6).border_b(1).border_color(t.border).text_size(11.5).text_color(t.muted)
      .child(div().flex_1().min_w(140).child("Model ID"))
      .children(PRICE_FIELDS.map(([, label, w]) => div().flex_none().w(w).child(label)))
      .child(div().flex_none().w(26));
    const body = this.rows === null ? this.note(t, "Reading your prices…") : v_flex().gap(6).pt(4)
      .child(head)
      .children(this.rows.map((r, i) => h_flex().id(`price-${i}`).gap(8).items_center()
        .child(r.before.fresh
          ? field(r.state.model, 140).flex_1()
          : h_flex().flex_1().min_w(140).gap(6).items_center()
            .child(div().truncate().text_size(12.5).child(r.before.model))
            .when(Boolean(r.before.unpriced), (el) => el.child(div().flex_none().px(5).h(16).rounded(4).bg(fade(t.blocked, 0.15)).text_size(10).text_color(t.blocked).flex().items_center().child("unpriced"))))
        .children(PRICE_FIELDS.map(([name, , w]) => field(r.state[name], w)))
        .child(div().id(`clear-${i}`).flex_none().size(26).rounded(6).flex().items_center().justify_center().text_size(14).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(r.before.custom ? "Reset to automatic" : "Clear")
          .on_click((_e, cx) => { for (const [name] of PRICE_FIELDS) r.state[name].set_value(""); cx.notify(); })
          .child("×"))))
      .child(div().pt(8).text_size(11.5).text_color(t.muted).child("Blank cache rates use the input price. Enter 0 for free tokens. A mapped model's usage counts as the model it maps to. Models without a row are priced automatically."));
    const pending = this.rows === null ? [] : this.priceChanges();
    const where = envs?.length > 1 ? `Changes apply to ${envs.map((e) => e.label).join(", ")}` : "";
    const footer = h_flex().flex_1().gap(10).items_center()
      .child(div().flex_1().text_size(12).text_color(this.formError ? t.blocked : t.muted).child(this.formError ?? (pending.length ? where : "")))
      .child(this.button(t, "cancel", "Cancel", false, () => closeOverlay(overlay)))
      .child(this.button(t, "save", this.saving ? "Saving…" : "Save changes", pending.length > 0, (_e, cx) => this.savePrices(cx)));
    return this.dialog(t, div().text_size(15).font_semibold().child("Custom model prices"), "USD / million tokens", body, footer);
  }

  /** A sidebar row ({ part: "nav" }): goes to the open Usage tab, or opens one. */
  nav(t) {
    const open = () => { const pane = panes().find((p) => p.mod === "usage"); if (pane) run("pane.focus", { pane: pane.pane }); else run("tab.new", { name: "Usage", mod: "usage" }); };
    return h_flex().size_full().px(8).items_center()
      .child(h_flex().id("usage-nav").flex_1().h(28).gap(8).px(8).items_center().rounded(7).text_size(13).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip("What the coding agents cost, and their limits").on_click(open)
        .child(svg("mods/usage/icon.svg").size(15).flex_none())
        .child(div().flex_1().child("Usage")));
  }

  /** A footer-sized button: goes to the open Usage tab, or opens one. */
  launcher(t) {
    return h_flex().size_full().items_center().justify_center().border_t(1).border_color(t.border)
      .child(div().id("usage-open").size(28).rounded(7).flex().items_center().justify_center().cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip("Usage")
        .on_click(() => {
          const open = panes().find((p) => p.mod === "usage");
          if (open) run("pane.focus", { pane: open.pane });
          else run("tab.new", { name: "Usage", mod: "usage" });
        })
        .child(svg("mods/usage/icon.svg").size(15).text_color(t.muted)));
  }

  resetDialog(t) {
    const { overlay, label, provider, env } = props();
    const footer = h_flex().flex_1().gap(10).items_center().child(div().flex_1())
      .child(this.button(t, "cancel", "Cancel", false, () => closeOverlay(overlay)))
      .child(this.button(t, "use", this.saving ? "Using…" : "Use credit", true, (_e, cx) => {
        if (this.saving) return;
        this.saving = true;
        cx.spawn(async (cx) => {
          try {
            const r = await this.json(["reset-credit", provider, "--yes", "--json"], 30000, env ?? null);
            notify({ title: `${label}: ${r.message}`, level: r.outcome === "reset" ? "success" : "info" });
          } catch (e) {
            notify({ title: `${label}: reset not used`, body: String(e.message ?? e), level: "error" });
          }
          setShared("usage.changed", Date.now());
          closeOverlay(overlay);
          cx.notify();
        });
        cx.notify();
      }));
    return this.dialog(t, div().text_size(15).font_semibold().child("Use a reset credit?"), null,
      div().text_size(12.5).text_color(t.muted).child(`This spends one of your ${label} reset credits and clears its limit windows now. It cannot be undone.`), footer);
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    if (p.view === "model") return this.modelDialog(t);
    if (p.view === "prices") return this.pricesDialog(t);
    if (p.view === "reset") return this.resetDialog(t);
    if (p.view === "button") return this.launcher(t);
    if (p.part === "nav") return this.nav(t);
    // A saved price or a used reset in a dialog: read again.
    const stamp = shared("usage.changed") ?? null;
    if (stamp !== this.changed) { this.changed = stamp; cx.timer.after(20, (cx) => { this.refresh(cx, true); cx.notify(); }); }
    const zoom = Number(settings()?.zoom) || 1;
    const summary = this.metric === "limits" ? null : this.summary();
    const present = new Set(this.metric === "limits" ? this.accounts().map((a) => a.provider) : (summary?.providers ?? []).map((x) => x.provider));
    const problems = (this.metric === "limits" ? this.accounts().length : summary) ? this.problems() : [];
    return v_flex().id("root").size_full().min_h(0).bg(t.surface).text_color(t.foreground)
      .on_size_change((size, cx) => { const w = size.width / zoom; if (Math.abs(w - this.width) > 1) { this.width = w; cx.notify(); } })
      .child(this.header(t, present))
      .child(v_flex().id("body").flex_1().min_h(0).overflow_y_scrollbar()
        .child(v_flex().w_full().max_w(1080).mx_auto().px(20).py(20)
          .children(problems.map((m) => div().pb(14).text_size(12).text_color(t.blocked).child(m)))
          .child(this.body(t, summary))));
  }
}
