// Usage: what the coding agents cost, after t3code's Usage page. Cost and Tokens read local
// transcripts through the `herdr-usage` CLI; Limits shows each CLI's subscription windows.
// Props: { metric?: "cost" | "tokens" | "limits", days?: 1 | 7 | 30 | 90 }.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, home, exec, settings, checking, nextCommand, window as appWindow } from "herdr";
import {
  METRICS, WINDOWS, PROVIDERS, PROVIDER_ORDER, formatUsd, formatTokens, formatPercent, formatCount, plural, periodLabel,
  view, rankProviders, rankModels, chartBars, costTypeSegments, tokenTypeSegments, speedSegments, inkColor, fade,
  remainingPercent, elapsedShare, paceOf, resetsIn, ago,
} from "./logic.js";

const CHART_H = 180;
const PACE = { ahead: "ahead of pace", on: "on pace", under: "under pace" };
const REFRESH_MS = 5 * 60000;

export default class Usage extends View {
  init(_props, cx) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("usage.prefs") ?? "{}") ?? {}; } catch { saved = {}; }
    const p = props() ?? {};
    this.metric = METRICS.some(([m]) => m === (p.metric ?? saved.metric)) ? p.metric ?? saved.metric : "limits";
    this.days = WINDOWS.some(([d]) => d === (p.days ?? saved.days)) ? p.days ?? saved.days : 30;
    this.hidden = Array.isArray(saved.hidden) ? saved.hidden.filter((x) => PROVIDER_ORDER.includes(x)) : [];
    this.breakdown = saved.breakdown === "time" ? "time" : "model";
    this.summaries = {};
    this.loading = {};
    this.limits = null;
    this.limitsLoading = false;
    this.error = null;
    this.now = Date.now();
    this.width = 900;
    if (checking()) return;
    this.refresh(cx, false);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (METRICS.some(([m]) => m === c)) this.pickMetric(cx, c);
        else if (c === "refresh") this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.timer.every(REFRESH_MS, (cx) => { if (appWindow()?.visible) this.refresh(cx, true); });
  }

  save() {
    localStorage.setItem("usage.prefs", JSON.stringify({ metric: this.metric, days: this.days, hidden: this.hidden, breakdown: this.breakdown }));
  }

  // The CLI, installed by install.sh; it does the reading, pricing and asking.
  async cli(args, timeout) {
    let last = null;
    for (const p of [`${home()}/.local/bin/herdr-usage`, "herdr-usage"]) {
      try { return await exec(p, args, { timeout }); } catch (e) { last = e; }
    }
    throw new Error(`herdr-usage not found (${last?.message ?? "install.sh puts it in ~/.local/bin"})`);
  }

  async json(args, timeout) {
    const r = await this.cli(args, timeout);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `herdr-usage exited ${r.code}`);
    return JSON.parse(r.stdout);
  }

  /** Loads what the shown tab needs. `force` reloads data already on screen. */
  refresh(cx, force) {
    this.now = Date.now();
    if (this.metric === "limits") this.loadLimits(cx, force);
    else this.loadSummary(cx, this.days, force);
  }

  loadSummary(cx, days, force) {
    if (this.loading[days] || (this.summaries[days] && !force)) return;
    this.loading[days] = true;
    cx.spawn(async (cx) => {
      try {
        this.summaries[days] = await this.json(["summary", "--days", String(days), "--json"], 180000);
        this.error = null;
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.loading[days] = false;
      this.now = Date.now();
      cx.notify();
    });
  }

  loadLimits(cx, force) {
    if (this.limitsLoading || (this.limits && !force)) return;
    this.limitsLoading = true;
    cx.spawn(async (cx) => {
      // The last report shows at once; the live one replaces it when both CLIs have answered.
      if (!this.limits) {
        try { const held = await this.json(["limits", "--cached", "--json"], 15000); if (held.checkedAt) { this.limits = held; cx.notify(); } } catch { /* first run */ }
      }
      try {
        this.limits = await this.json(["limits", "--json"], 60000);
        this.error = null;
      } catch (e) {
        this.error = String(e.message ?? e);
      }
      this.limitsLoading = false;
      this.now = Date.now();
      cx.notify();
    });
  }

  pickMetric(cx, metric) {
    this.metric = metric;
    this.save();
    this.refresh(cx, false);
  }

  busy() { return this.metric === "limits" ? this.limitsLoading : Boolean(this.loading[this.days]); }
  color(t, provider) { return PROVIDERS[provider]?.color ?? t.foreground; }

  // ---------------------------------------------------------------- pieces

  segmented(t, name, options, value, onPick) {
    return h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.chrome).border_1().border_color(t.border).children(options.map(([id, label]) =>
      div().id(`${name}-${id}`).px(9).h(22).rounded(6).flex().items_center().text_size(11.5).cursor_pointer().whitespace_nowrap()
        .bg(value === id ? t.raised : fade(t.chrome, 0)).text_color(value === id ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { onPick(cx, id); cx.notify(); })
        .child(label)));
  }

  mark(_t, provider, size = 14) {
    return image(PROVIDERS[provider].icon).size(size).flex_none();
  }

  header(t) {
    const limits = this.metric === "limits";
    const chips = PROVIDER_ORDER.map((p) => {
      const on = !this.hidden.includes(p);
      return h_flex().id(`prov-${p}`).flex_none().h(22).px(8).gap(6).rounded(11).items_center().text_size(11).cursor_pointer()
        .bg(on ? t.raised : fade(t.chrome, 0)).border_1().border_color(on ? t.raised : t.border).text_color(on ? t.foreground : t.dim)
        .hover((s) => s.text_color(t.foreground))
        .tooltip(on ? `Hide ${PROVIDERS[p].label}` : `Show ${PROVIDERS[p].label}`)
        .on_click((_e, cx) => { this.hidden = on ? [...this.hidden, p] : this.hidden.filter((x) => x !== p); this.save(); cx.notify(); })
        .child(div().size(7).flex_none().rounded(4).bg(on ? this.color(t, p) : t.dim))
        .child(PROVIDERS[p].label);
    });
    return h_flex().flex_none().flex_wrap().px(16).py(8).gap_x(10).gap_y(8).items_center().border_b(1).border_color(t.border)
      .child(div().text_size(13).font_semibold().child("Usage"))
      .children(chips)
      .child(div().flex_1())
      .when(!limits, (el) => el.child(this.segmented(t, "win", WINDOWS, this.days, (cx, d) => { this.days = d; this.save(); this.refresh(cx, false); })))
      .child(this.segmented(t, "metric", METRICS, this.metric, (cx, m) => this.pickMetric(cx, m)))
      .child(div().id("refresh").flex_none().size(26).rounded(7).flex().items_center().justify_center().cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(limits ? "Refresh limits" : "Refresh usage")
        .on_click((_e, cx) => { this.refresh(cx, true); cx.notify(); })
        .child(this.busy()
          ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900)
          : svg("mods/usage/refresh.svg").size(13).text_color(t.muted)));
  }

  heading(t, text) { return div().text_size(13).font_medium().text_color(t.foreground).child(text); }

  note(t, text, color) { return div().py(40).text_size(12.5).text_color(color ?? t.muted).text_center().child(text); }

  providerRows(t, v, metric) {
    return rankProviders(v.providers, metric).map((p) =>
      v_flex().gap(2)
        .child(h_flex().gap(8).items_center()
          .child(div().size(8).flex_none().rounded(4).bg(this.color(t, p.provider)))
          .child(this.mark(t, p.provider))
          .child(div().text_size(13).truncate().child(PROVIDERS[p.provider].label))
          .child(div().text_size(10.5).text_color(t.muted).whitespace_nowrap().child(plural(p.sessions, "session")))
          .child(div().flex_1())
          .child(div().text_size(13).font_medium().child(metric === "cost" ? formatUsd(p.costUsd) : formatTokens(p.totalTokens))))
        .child(div().text_size(11.5).text_color(t.muted).child(metric === "cost"
          ? `${formatPercent(p.costShare)} of cost · ${formatTokens(p.totalTokens)} tokens`
          : `${formatPercent(p.tokenShare)} of tokens · ${formatUsd(p.costUsd)}`)));
  }

  chart(t, v, win, metric) {
    const order = PROVIDER_ORDER.filter((p) => v.providers.some((x) => x.provider === p));
    const { max, bars } = chartBars(v.periods, win.keys, metric, order);
    const fmt = metric === "cost" ? formatUsd : formatTokens;
    const gap = bars.length > 60 ? 1 : bars.length > 14 ? 3 : 10;
    const labels = [bars[0], bars[Math.floor((bars.length - 1) / 2)], bars[bars.length - 1]].filter(Boolean).map((b) => periodLabel(b.key));
    const column = (b) => {
      const parts = b.parts.map((x, i) => div().w_full().flex_none().h(Math.max(1, (x.value / max) * CHART_H)).bg(this.color(t, x.provider))
        .when(i === b.parts.length - 1, (el) => el.rounded_t(2)));
      // Drawn top down, so the last provider in the order is laid first.
      return v_flex().id(`bar-${b.key}`).flex_1().min_w(0).h(CHART_H).justify_end().hover((s) => s.bg(t.hover))
        .tooltip(`${periodLabel(b.key)} · ${fmt(b.total)}${b.parts.length > 1 ? ` (${b.parts.map((x) => `${PROVIDERS[x.provider].label} ${fmt(x.value)}`).join(", ")})` : ""}`)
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
      return h_flex().id(`model-${m.provider}-${m.model}`).py(9).px(8).items_center().border_b(1).border_color(fade(t.border, 0.5)).text_size(13).text_color(t.muted)
        .hover((el) => el.bg(t.hover))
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
      .children(order.map((p) => cell().child(PROVIDERS[p].label)))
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
    const chart = v_flex().flex_1().min_w(0).gap(10)
      .child(this.heading(t, `${hourly ? "Hourly" : "Daily"} ${metric === "tokens" ? "processed tokens" : "cost"}`))
      .child(this.chart(t, v, summary.window, metric));
    const shares = metric === "tokens"
      ? [this.shareBar(t, "Tokens by type", tokenTypeSegments(v), formatTokens)]
      : [this.shareBar(t, "Cost by type", costTypeSegments(v.categoryCost), formatUsd),
         v.speedCost.fast + v.speedCost.ultrafast > 0 ? this.shareBar(t, "Cost by speed", speedSegments({ ...v.speedCost, standard: v.speedCost.standard }), formatUsd, `${formatUsd(v.speedCost.premium)} speed premium`) : null];
    const problems = summary.sources.filter((s) => s.message).map((s) => `${PROVIDERS[s.provider]?.label ?? s.provider}: ${s.message}`);
    if (summary.pricing.status === "unavailable") problems.push("Model prices could not be loaded, so costs read as unpriced. Refresh when you are online.");
    const pricing = summary.pricing;
    const foot = `Prices: ${pricing.source} (${pricing.status}${pricing.fetchedAt ? `, ${ago(pricing.fetchedAt, this.now)}` : ""})${pricing.overrides ? ` + ${plural(pricing.overrides, "override")}` : ""} · read ${ago(summary.readAt, this.now)} · ${formatCount(v.records)} requests`;
    return v_flex().gap(26)
      .children(problems.map((m) => div().text_size(12.5).text_color(t.blocked).child(m)))
      .child((wide ? h_flex().items_start() : v_flex()).gap(28).child(figures).child(chart))
      .child(this.totals(t, v))
      .when(v.totalTokens > 0, (el) => el.child(h_flex().flex_wrap().gap_x(48).gap_y(26).items_start().children(shares.filter(Boolean))))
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
    const bar = div().relative().flex_1().min_w(60).h(8).rounded(4).bg(t.raised)
      .tooltip(`${left}% left${elapsed === null ? "" : ` · ${Math.round((1 - elapsed) * 100)}% of the window left. The line is where even spending would be.`}`)
      .when(left > 0, (el) => el.child(div().absolute().left(0).top(0).h(8).w(`${left}%`).rounded(4).bg(color)))
      .when(elapsed !== null, (el) => el.child(div().absolute().top(-3).left(`${Math.round((1 - elapsed) * 100)}%`).w(2).h(14).rounded(1).bg(t.foreground)));
    return h_flex().id(`win-${account.provider}-${w.id}`).gap(14).items_center().min_h(26)
      .child(h_flex().flex_none().w(wide ? 190 : 150).gap(8).items_center().text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(w.label))
        .child(div().flex_none().font_medium().child(`${left}% left`)))
      .child(bar)
      .child(h_flex().flex_none().w(wide ? 190 : 110).gap(8).justify_end().text_size(11.5).text_color(t.muted).whitespace_nowrap()
        .when(wide && pace !== null, (el) => el.child(div().text_color(pace === "ahead" ? t.blocked : t.dim).child(PACE[pace])))
        .child(div().child(reset ?? "")));
  }

  limitsView(t) {
    if (!this.limits) return this.note(t, this.limitsLoading ? "Asking Claude Code and Codex for their limits…" : this.error ?? "No limits yet.", this.error && !this.limitsLoading ? t.blocked : null);
    const wide = this.width >= 760;
    const accounts = this.limits.accounts.filter((a) => !this.hidden.includes(a.provider));
    if (!accounts.length) return this.note(t, this.limits.accounts.length ? "Every provider is hidden." : "No agent CLI found. Install Claude Code or Codex to see limits.");
    return v_flex().gap(22)
      .children(accounts.map((a) => v_flex().gap(10).pb(20).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(this.mark(t, a.provider, 16))
          .child(div().text_size(13).font_medium().child(a.label))
          .when(Boolean(a.plan), (el) => el.child(div().flex_none().px(6).h(17).rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).flex().items_center().child(String(a.plan))))
          .child(div().flex_1())
          .when(Boolean(a.staleSince), (el) => el.child(div().text_size(10.5).text_color(t.blocked).child(`last read ${ago(a.staleSince, this.now)}`))))
        .children(a.windows.map((w) => this.windowRow(t, a, w, wide)))
        .when(Boolean(a.unavailable), (el) => el.child(div().text_size(12).text_color(a.windows.length ? t.dim : t.muted).child(a.unavailable.message)))
        .when(!a.unavailable && a.windows.length === 0, (el) => el.child(div().text_size(12).text_color(t.muted).child("No limit windows reported.")))))
      .child(div().text_size(10.5).text_color(t.dim).child(`Checked ${ago(this.limits.checkedAt, this.now) ?? "never"} · reported by each CLI for the account it is signed in to`));
  }

  body(t) {
    if (this.metric === "limits") return this.limitsView(t);
    const summary = this.summaries[this.days];
    if (!summary) return this.note(t, this.loading[this.days] ? "Reading transcripts…" : this.error ?? "No usage yet.", this.error && !this.loading[this.days] ? t.blocked : null);
    return this.overview(t, summary, this.metric);
  }

  render() {
    const t = theme();
    const zoom = Number(settings()?.zoom) || 1;
    return v_flex().id("root").size_full().min_h(0).bg(t.surface).text_color(t.foreground)
      .on_size_change((size, cx) => { const w = size.width / zoom; if (Math.abs(w - this.width) > 1) { this.width = w; cx.notify(); } })
      .child(this.header(t))
      .child(v_flex().id("body").flex_1().min_h(0).overflow_y_scrollbar()
        .child(v_flex().w_full().max_w(1080).mx_auto().px(20).py(20)
          .when(Boolean(this.error) && Boolean(this.metric === "limits" ? this.limits : this.summaries[this.days]), (el) => el.child(div().pb(14).text_size(12).text_color(t.blocked).child(this.error)))
          .child(this.body(t))));
  }
}
