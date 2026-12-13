/**
 * Bandwidth Monitor - UI4 rewrite of AdaptiveQoS_Bandwidth_Monitor.asp.
 *
 * Mounted by pages/qoe.html as its third tab. The markup and styles live here
 * as a template rather than in the host page, so a second host only needs a
 * container plus one initBandwidthMonitor() call; server.js runs renderAsp over
 * .js too, so the <#DICT#> tags below are translated just as in a page.
 *
 * The host page must have loaded /js/chart.min.js; without it the live
 * throughput section degrades to its dials and skips the history chart.
 */
import { ClientList, ClinetIconFetcher } from '/js/clientlist.module.js';
import { AsuswrtWidgetLoading, ToggleButton } from '/js/component.module.js';
import { isSupport } from '/js/utils.module.js';

const TEMPLATE = `
<style>
/* Traffic colours = CDUI chart series（點＝*-stroke，面＝無後綴 area）。
   ROG 下載弧／折線／KPI 同靛藍 --chart-series-wired-stroke（#516bff）；
   禁 --brand-primary 紅（紅只留 NM 點状）。asus／tuf／proart 的 stroke＝brand-base，
   與 --brand-primary 同色，但 ROG 必須走 chart 軌。 */
.bwm-container {
    min-width: 0;
    padding-bottom: var(--wrt-gutter-xl, 1.5rem);
    padding-left: var(--wrt-page-inset, 1rem);
    padding-right: var(--wrt-page-inset, 1rem);
    --bwm-down: var(--chart-series-wired-stroke, var(--chart-series-wired, var(--icon-traffic-down-color, #248DFF)));
    --bwm-up: var(--chart-series-wireless-stroke, var(--chart-series-wireless, var(--icon-traffic-up-color, #2ED3F1)));
    --bwm-track: var(--wrt-progress-track-bg, var(--control-border-subtle, var(--border-subtle)));
}
.bwm-up          { color: var(--bwm-up); }
.bwm-down        { color: var(--bwm-down); }
.bwm-up-stroke   { stroke: var(--bwm-up); }
.bwm-down-stroke { stroke: var(--bwm-down); }

.bwm-container .card,
.bwm-container .card-body { min-width: 0; }

.bwm-topbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    column-gap: var(--wrt-gutter-xl, 1.5rem);
    row-gap: var(--wrt-gutter-xs, 0.5rem);
    margin-bottom: var(--wrt-page-chrome-gap, var(--wrt-gutter-md, 1rem));
    padding: 0;
    min-height: 24px;
}
.bwm-topbar .page-title {
    margin: 0;
    line-height: 24px;
}
.bwm-head-select { width: auto; min-width: 0; }
.bwm-live-head-tools {
    display: inline-flex;
    align-items: center;
    gap: var(--wrt-gutter-sm, 0.75rem);
    flex-wrap: wrap;
}
.bwm-live-head-tools .wrt-form-select {
    width: auto;
    display: inline-block;
}
.bwm-live-head-tools .wrt-form-select > .form-select {
    width: auto;
}

.bwm-live-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
}
.bwm-live-title {
    font-size: var(--font-size-16, 1rem);
    font-weight: 400;
    color: var(--text-primary, #202124);
}
.bwm-live-sub {
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary, #5f6368);
    margin-top: 2px;
}
.bwm-live {
    display: grid;
    grid-template-columns: minmax(220px, 340px) minmax(0, 1fr);
    align-items: start;
    gap: 24px;
    margin-top: 16px;
    min-width: 0;
}
.bwm-live-gauges {
    display: flex;
    flex-direction: row;
    align-items: flex-end;
    justify-content: center;
    gap: 28px;
}
.bwm-gauge {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 8px;
}
.bwm-gauge-readout { min-width: 0; }
.bwm-gauge-value {
    font-size: 28px;
    font-weight: 300;
    line-height: 1.1;
    letter-spacing: 0.02em;
    font-variant-numeric: tabular-nums;
}
.bwm-gauge-label {
    font-size: var(--font-size-12, 0.75rem);
    letter-spacing: 0.08em;
    color: var(--text-secondary, #5f6368);
    margin-top: 2px;
}
.bwm-unit {
    margin-inline-start: 0.2em;
    font-size: var(--font-size-12, 0.75rem);
    font-weight: var(--wrt-type-fw-body, 400);
    color: var(--text-secondary, #5f6368);
    letter-spacing: 0.02em;
}
.bwm-down .bwm-unit,
.bwm-up .bwm-unit {
    color: var(--text-secondary, #5f6368);
}
.bwm-gauge-label .bwm-unit {
    margin-inline-start: 0;
    letter-spacing: 0.04em;
}
.bwm-gauge-dial svg { display: block; }
.bwm-gauge--down .bwm-gauge-dial svg { width: 110px; height: 110px; }
.bwm-gauge--up .bwm-gauge-dial svg { width: 90px; height: 90px; }
.bwm-dial-track {
    fill: none;
    stroke: var(--bwm-track);
    stroke-width: 9;
    stroke-linecap: round;
}
.bwm-dial-fill {
    fill: none;
    stroke-width: 9;
    stroke-linecap: round;
    stroke-dasharray: 100;
    stroke-dashoffset: 100;
    transition: stroke-dashoffset .6s ease;
}
/* Needle. The blade and the arc are driven from the same pct in setGauge(), so
   they always agree; the 9px-wide track means the tip stops just inside it.
   Both live in the rotating <g>, but the hub sits on the rotation centre so it
   stays put. */
.bwm-dial-needle {
    fill: var(--text-primary, #202124);
}
.bwm-dial-hub {
    fill: var(--surface-card, #ffffff);
    stroke: var(--text-primary, #202124);
    stroke-width: 2;
}
#bwm_up_needle, #bwm_down_needle { transition: transform .6s ease; }

.bwm-live-chart {
    min-width: 0;
    width: 100%;
    max-width: 100%;
}
.bwm-livechart-wrap {
    position: relative;
    height: 180px;
    width: 100%;
    max-width: 100%;
    overflow: hidden;
}
.bwm-livechart-wrap canvas {
    position: absolute !important;
    inset: 0 !important;
    display: block;
    width: 100% !important;
    height: 100% !important;
    max-width: none !important;
    transform: none !important;
    background: transparent;
}
.bwm-livelegend {
    display: flex;
    align-items: center;
    gap: 20px;
    flex-wrap: wrap;
    margin-top: 10px;
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary, #5f6368);
}
.bwm-livelegend b { font-weight: 400; color: var(--text-primary, #202124); }

.bwm-stats {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    margin-top: 18px;
    padding-top: 14px;
    border-top: 1px solid var(--wrt-divider-border, var(--border-subtle, #d8dade));
}
.bwm-stat {
    min-width: 0;
    padding: 0 12px;
    border-left: 1px solid var(--wrt-divider-border, var(--border-subtle, #d8dade));
}
.bwm-stat:first-child { border-left: 0; }
.bwm-stat-label {
    font-size: var(--font-size-12, 0.75rem);
    font-weight: var(--wrt-type-fw-body, 400);
    color: var(--text-secondary, #5f6368);
}
.bwm-stat-value {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    margin-top: 4px;
    font-size: var(--font-size-16, 1rem);
    font-weight: var(--wrt-type-fw-section, 500);
    font-variant-numeric: tabular-nums;
    color: var(--text-primary, #202124);
}

.bwm-section-title {
    font-size: var(--font-size-16, 1rem);
    font-weight: 400;
    color: var(--text-primary, #202124);
}
.bwm-section-sub {
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary, #5f6368);
    margin-top: 2px;
}

.bwm-split {
    display: grid;
    grid-template-columns: minmax(280px, 42%) minmax(0, 1fr);
    min-height: 0;
    overflow: visible;
}
.bwm-split-list,
.bwm-split-detail {
    min-width: 0;
}
.bwm-split-list {
    padding: 20px;
    border-right: 1px solid var(--wrt-divider-border, var(--border-subtle, #d8dade));
    display: flex;
    flex-direction: column;
}
.bwm-split-list .btn-group-segmented {
    flex-wrap: nowrap;
}
.bwm-split-list .btn-group-segmented > .btn,
.bwm-split-list .btn-group-segmented > .btn-check + .btn {
    flex: 1 1 0;
    min-width: 0;
    padding-inline: 0.45rem;
}
.bwm-search {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex: 1 1 auto;
    min-width: 28px;
    gap: 8px;
}
.bwm-search-toggle {
    flex: 0 0 auto;
    box-sizing: border-box;
    width: 28px;
    height: 28px;
    min-width: 28px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary, #5f6368);
}
.bwm-search-toggle [role="icon"] {
    width: 18px;
    height: 18px;
    background-color: currentColor;
}
.bwm-search-toggle:hover {
    color: var(--text-primary, #202124);
    border-color: var(--wrt-segment-fill-border, var(--wrt-control-border-subtle, var(--border-subtle, #d8dade)));
    background: var(--wrt-segment-fill-bg, transparent);
}
.bwm-search-toggle.is-filtered,
.bwm-search.is-open .bwm-search-toggle {
    color: var(--brand-color, var(--text-primary, #202124));
    border-color: var(--wrt-segment-fill-border, var(--wrt-form-control-focus-border, var(--brand-color)));
    background: var(--wrt-segment-fill-bg, transparent);
}
.bwm-search__field {
    display: none;
    flex: 1 1 auto;
    min-width: 0;
}
.bwm-search.is-open .bwm-search__field {
    display: block;
}
.bwm-search__field .form-control {
    height: 28px;
    min-height: 28px;
    box-sizing: border-box;
}
.bwm-split-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 28px;
    margin: 0 0 4px;
    padding: 0 6px;
}
.bwm-split-head__info {
    display: flex;
    align-items: baseline;
    gap: 6px;
    flex: 0 0 auto;
    min-width: 0;
}
.bwm-split-head__count {
    font-size: var(--font-size-18, 1.125rem);
    font-weight: var(--wrt-type-fw-section, 500);
    font-variant-numeric: tabular-nums;
    color: var(--text-primary, #202124);
    line-height: 1;
}
.bwm-split-head__label {
    font-size: var(--font-size-12, 0.75rem);
    font-weight: var(--wrt-type-fw-body, 400);
    color: var(--text-secondary, #5f6368);
    line-height: 1;
}

#bwm_list {
    min-width: 0;
    max-width: 100%;
    flex: 0 0 auto;
    overflow: visible;
    container-type: inline-size;
    container-name: bwm-list;
    padding: 0 6px 12px;
}
.bwm-row {
    padding: 10px 12px;
    cursor: pointer;
    text-align: inherit;
}
.bwm-row-main {
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr) auto 56px;
    gap: 8px;
    align-items: center;
}
.bwm-devicon {
    width: 22px;
    height: 22px;
    background-color: var(--text-secondary, #5f6368);
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-position: center;
}
.bwm-devname {
    min-width: 0;
    font-size: var(--font-size-14, 0.875rem);
    font-weight: 400;
    line-height: 1.25;
    color: var(--text-primary, #202124);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.bwm-row-id { min-width: 0; display: flex; flex-direction: column; gap: 2px; align-items: flex-start; }
.bwm-row-conn {
    font-size: 11px;
    line-height: 1.25;
    color: var(--text-secondary, #5f6368);
}
.bwm-row-rates {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.bwm-row-rates .bwm-down {
    font-size: var(--font-size-16, 1rem);
    font-weight: 400;
    line-height: 1.25;
}
.bwm-row-rates .bwm-up {
    font-size: 11px;
    font-weight: 400;
    line-height: 1.25;
    color: var(--text-secondary, #5f6368);
}
.bwm-v-down,
.bwm-v-up {
    display: inline-flex;
    align-items: baseline;
}
.bwm-row-rates .bwm-up::before { content: '↑ '; }
.bwm-row .bwm-cell-share {
    margin-top: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    width: 56px;
}
.bwm-share-line { display: flex; align-items: center; gap: 10px; }
.bwm-bar {
    flex: 1;
    min-width: 0;
    height: 5px;
    border-radius: 2px;
    background-color: var(--bwm-track);
    overflow: hidden;
}
.bwm-row .bwm-bar {
    flex: none;
    width: 100%;
    height: 6px;
    border-radius: 3px;
}
.bwm-bar > i {
    display: block;
    height: 100%;
    width: 0;
    border-radius: 2px;
    transition: width .6s ease;
}
.bwm-bar-up   > i { background-color: var(--bwm-up); }
.bwm-bar-down > i { background-color: var(--bwm-down); }
.bwm-pct {
    flex: 0 0 44px;
    text-align: right;
    font-size: var(--font-size-12, 0.75rem);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.bwm-row .bwm-pct {
    flex: none;
    font-size: var(--font-size-12, 0.75rem);
    font-weight: var(--wrt-type-fw-body, 400);
    color: var(--text-secondary);
}
.bwm-pct-up   { color: var(--bwm-up); }
.bwm-pct-down { color: var(--bwm-down); }
.bwm-row .bwm-pct-down { color: var(--text-secondary); }

.bwm-legend-dash {
    display: inline-block;
    width: 14px;
    height: 3px;
    border-radius: 2px;
    margin-right: 7px;
    vertical-align: middle;
}
.bwm-legend-up   { background-color: var(--bwm-up); }
.bwm-legend-down { background-color: var(--bwm-down); }

.bwm-split-detail {
    display: flex;
    flex-direction: column;
    padding: var(--wrt-gutter-md, 1rem);
}
.bwm-detail-kicker {
    font-size: var(--font-size-12, 0.75rem);
    font-weight: var(--wrt-type-fw-section, 500);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--text-secondary);
    margin-bottom: 4px;
}
.bwm-detail-head {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    margin-bottom: var(--wrt-gutter-sm, 0.75rem);
}
.bwm-detail-name {
    font-size: var(--font-size-18, 1.125rem);
    font-weight: 600;
    color: var(--text-primary, #202124);
}
.bwm-detail-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    min-width: 0;
}
.bwm-detail-mac {
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary, #5f6368);
    font-variant-numeric: tabular-nums;
}
.bwm-detail-head .wrt-badge {
    margin-top: 0;
    flex: 0 0 auto;
}
.bwm-detail-rates {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--wrt-gutter-xs, 0.5rem);
    margin-bottom: var(--wrt-gutter-sm, 0.75rem);
}
.bwm-detail-rate {
    padding: 8px 10px;
    border-radius: var(--wrt-card-radius, 8px);
    background: var(--wrt-card-surface-2-bg, var(--surface-hover, #f1f3f4));
}
.bwm-detail-rate-label {
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary, #5f6368);
}
.bwm-detail-rate-value {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    margin-top: 2px;
    font-size: var(--font-size-20, 1.25rem);
    font-weight: 300;
    font-variant-numeric: tabular-nums;
}
.bwm-devchart { min-width: 0; max-width: 100%; }
.bwm-devchart-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
}
.bwm-devchart-legend {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary, #5f6368);
}
.bwm-devchart-legend b {
    font-weight: 400;
    color: var(--text-primary, #202124);
    margin-right: 10px;
    font-variant-numeric: tabular-nums;
}
.bwm-devchart-wrap {
    position: relative;
    height: 120px;
    width: 100%;
    max-width: 100%;
    margin-top: 8px;
    overflow: hidden;
}
.bwm-devchart-wrap canvas {
    position: absolute !important;
    inset: 0 !important;
    display: block;
    width: 100% !important;
    height: 100% !important;
    max-width: none !important;
    transform: none !important;
    background: transparent;
}
.bwm-detail-tabs { margin: var(--wrt-gutter-sm, 0.75rem) 0 var(--wrt-gutter-xxs, 0.25rem); }
.bwm-apps-title {
    font-size: var(--font-size-12, 0.75rem);
    font-weight: var(--wrt-type-fw-section, 500);
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--text-secondary);
}
.bwm-applist { padding-bottom: 0; }
.bwm-app-row {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    padding: 6px 0;
    border-bottom: 1px solid var(--wrt-divider-border, var(--border-subtle, #eceef0));
}
.bwm-app-name {
    font-size: var(--font-size-13, 0.8125rem);
    font-weight: 400;
    color: var(--text-primary, #202124);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.bwm-app-metrics {
    display: flex;
    flex-direction: column;
    gap: 3px;
    width: 100%;
}
.bwm-app-metric {
    display: grid;
    grid-template-columns: 7.5rem minmax(0, 1fr) 2.75rem;
    gap: 8px;
    align-items: center;
}
.bwm-app-val {
    display: inline-flex;
    justify-content: flex-end;
    align-items: baseline;
    text-align: right;
    font-size: var(--font-size-12, 0.75rem);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.bwm-app-val.bwm-down::before { content: '↓ '; }
.bwm-app-val.bwm-up::before { content: '↑ '; }
.bwm-app-row .bwm-bar {
    flex: none;
    width: auto;
    min-width: 0;
    height: 4px;
    border-radius: 2px;
}
.bwm-app-row .bwm-pct {
    flex: none;
    font-size: var(--font-size-12, 0.75rem);
}
.bwm-app-loading {
    padding: 6px 0 8px;
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary);
}
.bwm-detail-stats {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 8px;
    padding: 4px 0 0;
}
.bwm-detail-stat {
    min-width: 0;
    padding: 8px 10px;
    border-radius: var(--wrt-card-radius, 8px);
    background: var(--wrt-card-surface-2-bg, var(--surface-hover, #f1f3f4));
}
.bwm-detail-stat-label {
    font-size: var(--font-size-12, 0.75rem);
    color: var(--text-secondary);
}
.bwm-detail-stat-value {
    margin-top: 2px;
    font-size: var(--font-size-14, 0.875rem);
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
}
.bwm-empty, .bwm-detail-empty {
    padding: 24px 4px;
    text-align: center;
    font-size: var(--font-size-13, 0.8125rem);
    color: var(--text-muted, #80868b);
}
.bwm-detail-empty { margin: auto 0; }

@container bwm-list (max-width: 520px) {
    .bwm-row-main {
        grid-template-columns: 22px minmax(0, 1fr) 56px;
        grid-template-areas:
            "icon id share"
            "icon rates share";
        row-gap: 4px;
    }
    .bwm-devicon { grid-area: icon; align-self: start; margin-top: 2px; }
    .bwm-row-id { grid-area: id; }
    .bwm-row-rates {
        grid-area: rates;
        flex-direction: row;
        gap: 10px;
        align-items: baseline;
        justify-content: flex-start;
    }
    .bwm-row-rates .bwm-down { font-size: var(--font-size-14, 0.875rem); }
    .bwm-row .bwm-cell-share { grid-area: share; align-self: center; }
}

@media (max-width: 991.98px) {
    .bwm-live { grid-template-columns: 1fr; }
    .bwm-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 12px; }
    .bwm-stat { border-left: 0; padding: 8px 12px; }
    .bwm-stat:not(:nth-child(3n + 1)) {
        border-left: 1px solid var(--wrt-divider-border, var(--border-subtle, #d8dade));
    }
}

@media (max-width: 767.98px) {
    /* gauges already show live DL/UL; mobile stats keep only secondary peaks+seconds */
    .bwm-stats {
        grid-template-columns: repeat(3, minmax(0, 1fr));
        margin-top: 10px;
        padding-top: 10px;
    }
    .bwm-stat:nth-child(-n + 3) { display: none; }
    .bwm-stat {
        border-left: 1px solid var(--wrt-divider-border, var(--border-subtle, #d8dade));
        padding: 0 8px;
        opacity: 0.82;
    }
    .bwm-stat:nth-child(4) { border-left: 0; }
    .bwm-stat-label { font-size: 11px; }
    .bwm-stat-value {
        margin-top: 2px;
        font-size: var(--font-size-14, 0.875rem);
    }
    .bwm-split {
        grid-template-columns: 1fr;
        min-height: 0;
    }
    .bwm-split-list { border-right: 0; padding: 12px; }
    .bwm-split-detail:not(.is-inline) { display: none; }
    /* 選中列：窄欄接詳情時壓掉 stacked elevation（避免和 detail 中間一條影） */
    .bwm-row.is-selected,
    .bwm-row.active {
        border-color: var(--wrt-card-active-border, var(--wrt-divider-border, var(--border-subtle, #d8dade)));
        background: var(--wrt-card-active-bg, var(--wrt-card-surface-2-bg, var(--surface-hover, #f1f3f4)));
        box-shadow: inset 3px 0 0 var(--brand-color);
        margin-bottom: 0;
        border-radius: var(--wrt-card-radius, 8px) var(--wrt-card-radius, 8px) 0 0;
    }
    .bwm-split-detail.is-inline {
        display: flex;
        margin: 0 0 8px;
        padding: 10px 12px 12px;
        border: 1px solid var(--wrt-divider-border, var(--border-subtle, #d8dade));
        border-top: 0;
        border-radius: 0 0 var(--wrt-card-radius, 8px) var(--wrt-card-radius, 8px);
        background: var(--wrt-card-surface-2-bg, var(--surface-hover, #f1f3f4));
        box-shadow: none;
    }
    .bwm-row.is-selected + .bwm-split-detail.is-inline {
        margin-top: 0;
    }
    .bwm-split-detail.is-inline .bwm-detail-empty,
    .bwm-split-detail.is-inline .bwm-detail-kicker { display: none; }
    .bwm-split-detail.is-inline .bwm-detail-head {
        gap: 2px;
        margin-bottom: 8px;
    }
    .bwm-split-detail.is-inline .bwm-detail-name {
        font-size: var(--font-size-16, 1rem);
    }
    .bwm-split-detail.is-inline .bwm-detail-rates {
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        margin-bottom: 10px;
    }
    .bwm-split-detail.is-inline .bwm-detail-rate {
        padding: 8px 10px;
    }
    .bwm-split-detail.is-inline .bwm-detail-rate-value {
        margin-top: 2px;
        font-size: var(--font-size-18, 1.125rem);
    }
    .bwm-split-detail.is-inline .bwm-devchart-head {
        gap: 8px;
    }
    .bwm-split-detail.is-inline .bwm-devchart-wrap {
        height: 72px;
        margin-top: 4px;
    }
    .bwm-split-detail.is-inline .bwm-detail-tabs {
        margin: 8px 0 4px;
    }
    .bwm-split-detail.is-inline .bwm-app-metric {
        grid-template-columns: 5.75rem minmax(0, 1fr) 2.5rem;
        gap: 6px;
    }
    .bwm-split-detail.is-inline .bwm-detail-stats {
        gap: 6px;
    }
}
</style>

<div class="container bwm-container">
    <div class="bwm-topbar">
        <div class="page-title"><#Bandwidth_monitor#></div>
        <span class="visually-hidden">
            <i class="bwm-status-dot" id="bwm_status_dot"></i>
            <span id="bwm_status_text"></span>
        </span>
        <div class="bwm-topbar-actions">
            <span id="bwm_analysis_switch" title="<#Bandwidth_monitor_analysis#>"></span>
        </div>
    </div>

    <div class="card mb-3">
        <div class="card-body">
            <div class="bwm-live-head">
                <div>
                    <div class="bwm-live-title"><#AiQoE_RealTime#> <#Bandwidth_monitor#></div>
                    <div class="bwm-live-sub">Live Telemetry</div>
                </div>
                <div class="bwm-live-head-tools">
                    <div class="wrt-form-select">
                        <select id="bwm_unit" class="form-select form-select-sm bwm-head-select"
                                aria-label="<#Scale#>">
                            <option value="9"><#Auto#></option>
                            <option value="1"><#InternetSpeed_Mbps#></option>
                            <option value="0">Kbps</option>
                        </select>
                    </div>
                </div>
            </div>
            <div class="bwm-live">
                <div class="bwm-live-gauges">
                    <div class="bwm-gauge bwm-gauge--down">
                        <div class="bwm-gauge-dial">
                            <svg viewBox="0 0 120 120" aria-hidden="true">
                                <path class="bwm-dial-track" d="M 28.89 91.11 A 44 44 0 1 1 91.11 91.11" />
                                <path class="bwm-dial-fill bwm-down-stroke" id="bwm_down_arc" pathLength="100"
                                      d="M 28.89 91.11 A 44 44 0 1 1 91.11 91.11" />
                                <g id="bwm_down_needle" transform="rotate(-135 60 60)">
                                    <polygon class="bwm-dial-needle" points="60,25 63.2,62 56.8,62" />
                                    <circle class="bwm-dial-hub" cx="60" cy="60" r="5.5" />
                                </g>
                            </svg>
                        </div>
                        <div class="bwm-gauge-readout">
                            <div class="bwm-gauge-value bwm-down" id="bwm_down_value">0.00</div>
                            <div class="bwm-gauge-label"><#InternetSpeed_Download#> &middot; <span class="bwm-unit" id="bwm_down_unit">Mbps</span></div>
                            <div class="visually-hidden" id="bwm_down_scale"></div>
                        </div>
                    </div>
                    <div class="bwm-gauge bwm-gauge--up">
                        <div class="bwm-gauge-dial">
                            <svg viewBox="0 0 120 120" aria-hidden="true">
                                <path class="bwm-dial-track" d="M 28.89 91.11 A 44 44 0 1 1 91.11 91.11" />
                                <path class="bwm-dial-fill bwm-up-stroke" id="bwm_up_arc" pathLength="100"
                                      d="M 28.89 91.11 A 44 44 0 1 1 91.11 91.11" />
                                <g id="bwm_up_needle" transform="rotate(-135 60 60)">
                                    <polygon class="bwm-dial-needle" points="60,25 63.2,62 56.8,62" />
                                    <circle class="bwm-dial-hub" cx="60" cy="60" r="5.5" />
                                </g>
                            </svg>
                        </div>
                        <div class="bwm-gauge-readout">
                            <div class="bwm-gauge-value bwm-up" id="bwm_up_value">0.00</div>
                            <div class="bwm-gauge-label"><#InternetSpeed_Upload#> &middot; <span class="bwm-unit" id="bwm_up_unit">Mbps</span></div>
                            <div class="visually-hidden" id="bwm_up_scale"></div>
                        </div>
                    </div>
                </div>
                <div class="bwm-live-chart">
                    <div class="bwm-livechart-wrap"><canvas id="bwm_wan_canvas"></canvas></div>
                    <div class="bwm-livelegend">
                        <span><i class="bwm-legend-dash bwm-legend-down"></i><#InternetSpeed_Download#></span>
                        <span><i class="bwm-legend-dash bwm-legend-up"></i><#InternetSpeed_Upload#></span>
                        <span class="visually-hidden" id="bwm_chart_scale"></span>
                    </div>
                </div>
            </div>
            <div class="bwm-stats">
                <div class="bwm-stat">
                    <div class="bwm-stat-label"><#Permission_Management_Devices#></div>
                    <div class="bwm-stat-value" id="bwm_stat_devices">0</div>
                </div>
                <div class="bwm-stat">
                    <div class="bwm-stat-label"><#InternetSpeed_Download#></div>
                    <div class="bwm-stat-value bwm-down" id="bwm_stat_down">-</div>
                </div>
                <div class="bwm-stat">
                    <div class="bwm-stat-label"><#InternetSpeed_Upload#></div>
                    <div class="bwm-stat-value bwm-up" id="bwm_stat_up">-</div>
                </div>
                <div class="bwm-stat">
                    <div class="bwm-stat-label"><#Current_peak#> <#InternetSpeed_Download#></div>
                    <div class="bwm-stat-value" id="bwm_down_peak">-</div>
                </div>
                <div class="bwm-stat">
                    <div class="bwm-stat-label"><#Current_peak#> <#InternetSpeed_Upload#></div>
                    <div class="bwm-stat-value" id="bwm_up_peak">-</div>
                </div>
            </div>
        </div>
    </div>

    <div class="card">
        <div class="bwm-split">
            <div class="bwm-split-list">
                <div class="bwm-split-head">
                    <div class="bwm-split-head__info">
                        <span class="bwm-split-head__count" id="bwm_summary" aria-live="polite">0</span>
                        <span class="bwm-split-head__label"><#Clientlist_Online#></span>
                    </div>
                    <div class="bwm-search">
                        <div class="bwm-search__field">
                            <input type="search" id="bwm_search"
                                   class="form-control form-control-sm"
                                   placeholder="<#SearchDevice_By_Name_Mac_Ip#>"
                                   aria-label="<#SearchDevice_By_Name_Mac_Ip#>"
                                   autocomplete="off">
                        </div>
                        <button type="button" class="bwm-search-toggle"
                                aria-label="<#SearchDevice_By_Name_Mac_Ip#>"
                                aria-expanded="false"
                                aria-controls="bwm_search">
                            <i role="icon" class="icon-search icon-size-18" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>
                <div id="bwm_list" class="list-group list-group-stacked" role="listbox" aria-label="<#Permission_Management_Devices#>"></div>
                <div class="bwm-empty" id="bwm_empty" hidden><#Bandwidth_monitor_noList#></div>
            </div>
            <div class="bwm-split-detail" id="bwm_detail">
                <div class="bwm-detail-empty" id="bwm_detail_empty">Select a device on the left to view details</div>
                <div id="bwm_detail_body" hidden>
                    <div class="bwm-detail-kicker">Device details</div>
                    <div class="bwm-detail-head">
                        <div class="bwm-detail-name" id="bwm_detail_name"></div>
                        <div class="bwm-detail-meta">
                            <div class="bwm-detail-mac" id="bwm_detail_mac"></div>
                            <span class="wrt-badge" data-variant="container" data-tone="info" id="bwm_detail_conn"></span>
                        </div>
                    </div>
                    <div class="bwm-detail-rates">
                        <div class="bwm-detail-rate">
                            <div class="bwm-detail-rate-label"><#InternetSpeed_Download#></div>
                            <div class="bwm-detail-rate-value bwm-down" id="bwm_detail_down">-</div>
                        </div>
                        <div class="bwm-detail-rate">
                            <div class="bwm-detail-rate-label"><#InternetSpeed_Upload#></div>
                            <div class="bwm-detail-rate-value bwm-up" id="bwm_detail_up">-</div>
                        </div>
                    </div>
                    <div id="bwm_detail_slot"></div>
                </div>
            </div>
        </div>
    </div>
</div>
`;

// Renders the page into `root` and starts polling. Safe to call once per
// container; the caller owns when that happens (qoe.html defers it until the
// tab is first opened).
export async function initBandwidthMonitor(root) {
    if (!root) return;
    root.innerHTML = TEMPLATE;

        window.webWrapper = true;

        const POLL_MS = 2000;
        // ~2 minutes of history at POLL_MS, enough for the expanded chart to show a
        // trend without growing unbounded.
        const HISTORY_LEN = 60;
        // Chart windows: same canvas width, shorter span stretches, longer collapses.
        const RANGE_SPEC = {
            min: { ms: 15 * 60 * 1000, step: 15 * 1000, unit: '分', span: 15, tick: 'hm' },
            hour: { ms: 24 * 3600000, step: 30 * 60000, unit: '時', span: 24, tick: 'hm' },
            day: { ms: 7 * 24 * 3600000, step: 6 * 3600000, unit: '日', span: 7, tick: 'md' },
        };
        // How long an expanded row may sit on "loading" while waiting for the DPI
        // engine to publish a second counter sample it can derive a rate from.
        const APP_WARMUP_MS = 12000;
        // Gauge full-scale. The legacy page kept these in localStorage under
        // `maxBandwidth`; fixed values are enough until a WAN link-rate source is
        // wired up, and the gauges auto-grow below if traffic ever exceeds them.
        const SCALE = { up: 100, down: 300 };
        const SCALE_MIN = { up: 100, down: 300 };
        // Dial full-scale steps. The smallest step that leaves ~15% headroom
        // above the recent peak wins, never dropping below the defaults.
        const SCALE_STEPS = [100, 200, 300, 500, 1000, 2000, 5000, 10000];
        const pickScale = (peak, min) =>
            SCALE_STEPS.find(s => s >= Math.max(peak * 1.15, min)) ||
            SCALE_STEPS[SCALE_STEPS.length - 1];

        // isWL: 0 wired, 1 2.4G, 2 5G-1, 3 5G-2, 4 6G-1, 5 6G-2. Mirrors the
        // getConnectType() logic inside ClientListTable.renderClientsInfo(), which
        // the module does not export.
        const BAND_LABEL = { 1: '2.4GHz', 2: '5GHz-1', 3: '5GHz-2', 4: '6GHz-1', 5: '6GHz-2' };
        // A column of its own, so it names the medium as well as the band.
        const connLabel = c => (BAND_LABEL[Number(c.isWL)]
            ? `Wi-Fi ${BAND_LABEL[Number(c.isWL)]}`
            : `<#wan_ethernet#>`);

        // The user-set nickname wins over the name networkmapd reported, matching
        // the legacy page. Falls back to the MAC when a client has neither.
        const displayName = c => c.nickName || c.name || c.mac;

        const state = {
            clients: [],
            traffic: new Map(),   // mac -> {up, down} bits/sec
            apps: new Map(),      // mac -> [{name, up, down}]
            // Rate baselines: key -> {tx, rx, t, up, down}, anchored on the last
            // sample whose counters moved. '__wan__' holds the WAN totals.
            devStore: new Map(),
            appStore: new Map(),
            appFirstSeen: new Map(),   // mac -> when its app polling started
            // Rolling per-device series for the expanded row's chart:
            // mac -> {labels: [], up: [], down: []}, capped at HISTORY_LEN.
            history: new Map(),
            unit: '9',
            lastWanRate: null,
            wanHist: [],          // recent throughput in Mbps, drives dials + live chart
            chartBuf: {},         // range -> [{ts, up, down}] longer windows (mock seed)
            wanChart: null,
            wanChartObserver: null,
            iface: 'wan',         // 'wan' = router counters, 'lan' = sum of clients
            expanded: new Set(),
            selectedMac: null,    // master–detail: one device in the right pane
            search: '',           // free-text filter over name / MAC / IP
            range: 'min',         // Chart bucketing window. The 分/時/日 selector was
                                  // removed; RANGE_SPEC keeps driving the WAN chart off this default.
            // Busiest-first on the figure people come to this table for; the
            // header markup carries the matching caret.
            sortKey: 'down',
            sortDir: -1,          // 1 ascending, -1 descending
            appsEnabled: false,
            peak: { up: 0, down: 0 },
            acc: { up: 0, down: 0, n: 0 },
            rows: new Map(),      // mac -> {root, apps, ...refs}
        };

        const $ = id => document.getElementById(id);
        const listEl = $('bwm_list');
        const STACK_MQ = window.matchMedia('(max-width: 767.98px)');

        /* ── formatting ─────────────────────────────────────────────────────── */

        // Display unit, shared with the legacy page through the same localStorage
        // key and encoding it used: '0' Kbps, '1' Mbps, '9' Auto (default).
        const UNIT_KEY = 'ASUS_TrafficClient_unit';
        const UNIT = { KBPS: '0', MBPS: '1', AUTO: '9' };

        function readUnit() {
            const v = window.localStorage.getItem(UNIT_KEY);
            return (v === UNIT.KBPS || v === UNIT.MBPS) ? v : UNIT.AUTO;
        }

        // Split a bits/sec figure into a number and its unit, honouring the
        // selector. Auto scales per value the way the reference design does.
        function fmtParts(bps) {
            const v = (isFinite(bps) && bps > 0) ? bps : 0;
            if (state.unit === UNIT.MBPS) return { value: (v / 1e6).toFixed(2), unit: 'Mbps' };
            if (state.unit === UNIT.KBPS) return { value: (v / 1e3).toFixed(2), unit: 'Kbps' };
            if (v >= 1e6) return { value: (v / 1e6).toFixed(2), unit: 'Mbps' };
            if (v >= 1e3) return { value: String(Math.round(v / 1e3)), unit: 'Kbps' };
            return { value: String(Math.round(v)), unit: 'bps' };
        }

        function fmtRate(bps) {
            const p = fmtParts(bps);
            return `${p.value} ${p.unit}`;
        }

        // KPI number + T-chart-unit span. Unit must not inherit series colour.
        function paintRate(el, bps) {
            if (!el) return;
            const p = fmtParts(bps);
            let num = el.querySelector(':scope > .bwm-num');
            let unit = el.querySelector(':scope > .bwm-unit');
            if (!num || !unit) {
                num = document.createElement('span');
                num.className = 'bwm-num';
                unit = document.createElement('span');
                unit.className = 'bwm-unit';
                el.replaceChildren(num, unit);
            }
            num.textContent = p.value;
            unit.textContent = p.unit;
        }

        // Upload plus download: what the application ranking is measured on, so a
        // busy uploader isn't ranked as if it were idle.
        const total = t => (t ? (t.up || 0) + (t.down || 0) : 0);

        // One percentage string driving both the bar width and the printed figure,
        // so they can never disagree. An all-idle table reads 0.0% rather than NaN.
        const share = (v, sum) => (sum > 0 ? (v / sum * 100) : 0).toFixed(1) + '%';

        // Gauge readouts use whichever unit is selected; Auto keeps them in Mbps so
        // the dial's fixed 0-100 / 0-300 scale stays meaningful.
        const gaugeDivisor = () => (state.unit === UNIT.KBPS ? 1e3 : 1e6);
        const gaugeUnit = () => (state.unit === UNIT.KBPS ? 'Kbps' : 'Mbps');
        const toMbps = bps => (bps > 0 ? bps / 1e6 : 0);

        /* ── data ───────────────────────────────────────────────────────────── */

        // Transport is the legacy one: the endpoint is a .asp that renders to
        // executable JS assigning `array_traffic` (per-client rows, or per-app rows
        // when ?client= is supplied) and `router_traffic` ([tx, rx] WAN totals),
        // fetched with $.ajax({dataType:'script'}) so it evaluates into global
        // scope. dns_dpi builds read the _Dns variant, exactly as
        // AdaptiveQoS_Bandwidth_Monitor.asp chose between them.
        const TRAFFIC_ASP = isSupport('dns_dpi') ? '/getTraffic_Dns.asp' : '/getTraffic.asp';

        function loadTraffic(url) {
            return new Promise((resolve, reject) => {
                // window.jQuery, not $ -- this module shadows $ with its own
                // getElementById helper below.
                // text + eval, not dataType:'script': the mock may append HTML
                // (dock-inspect) after the assignments, which would SyntaxError
                // a script eval and leave gauges/rows at zero.
                window.jQuery.ajax({
                    url,
                    dataType: 'text',
                    cache: false,
                    success: (text) => {
                        const js = String(text || '').replace(/<script[\s\S]*?<\/script>/gi, '');
                        try {
                            (0, eval)(js);
                        } catch (e) {
                            reject(e);
                            return;
                        }
                        resolve({
                            rows: Array.isArray(window.array_traffic) ? window.array_traffic : [],
                            wan: Array.isArray(window.router_traffic) ? window.router_traffic : [],
                        });
                    },
                    error: (xhr, status) => reject(new Error(`${url} -> ${status}`)),
                });
            });
        }

        // Turn cumulative byte counters into bits/sec.
        //
        // The DPI engine refreshes its counters on its OWN cadence (~4s on
        // hardware), slower than this page polls, so consecutive polls routinely
        // return byte-identical rows:
        //
        //   poll 1  ["9C:69:D3:43:C4:24", "487308316", "1197119422"]
        //   poll 2  ["9C:69:D3:43:C4:24", "487308316", "1197119422"]   <- same
        //
        // A naive delta reads that as zero throughput, so every figure alternated
        // between a real value and 0. The baseline is therefore the last sample
        // whose counters actually MOVED, and the rate is averaged over the real
        // interval since then. While the counters sit still we keep showing the
        // last known rate; only after IDLE_MS of no movement is the device treated
        // as genuinely idle and allowed to fall to zero.
        const IDLE_MS = 8000;

        // store: Map(key -> {tx, rx, t, up, down}). Mutated in place.
        // hint: optional {up, down} bits/sec from mock extra columns so the first
        // paint is not a 4–8s wall of zeros. Firmware rows have no extra columns
        // and fall through to the delta path.
        function rateFrom(store, key, tx, rx, now, hint) {
            const prev = store.get(key);
            const hintUp = hint && Number.isFinite(hint.up) ? hint.up : null;
            const hintDown = hint && Number.isFinite(hint.down) ? hint.down : null;
            if (!prev) {
                const up = hintUp != null ? hintUp : 0;
                const down = hintDown != null ? hintDown : 0;
                store.set(key, { tx, rx, t: now, up, down, primed: true });
                return { up, down };
            }
            // Counters went backwards: the engine or the mock server restarted.
            // Re-baseline and hold the last rate rather than reporting a spike or a
            // bogus zero.
            if (tx < prev.tx || rx < prev.rx) {
                store.set(key, { tx, rx, t: now, up: prev.up, down: prev.down, primed: true });
                return { up: prev.up, down: prev.down };
            }
            // No movement yet: the engine simply hasn't published a new sample.
            if (tx === prev.tx && rx === prev.rx) {
                if (now - prev.t >= IDLE_MS) { prev.up = 0; prev.down = 0; }
                return { up: prev.up, down: prev.down };
            }
            const secs = (now - prev.t) / 1000;
            if (secs <= 0) return { up: prev.up, down: prev.down };
            // The very first movement is only a baseline. We start watching at
            // an arbitrary point inside the engine's refresh period, so that
            // delta covers a full period but a fraction of the wall time --
            // which reads as a spike (and used to ratchet the dial's scale).
            // Anchor on it and publish from the second movement onwards.
            // Skip when a hint already primed the store (first paint had rates).
            if (!prev.primed) {
                store.set(key, { tx, rx, t: now, up: prev.up, down: prev.down, primed: true });
                return { up: prev.up, down: prev.down };
            }
            const up = ((tx - prev.tx) * 8) / secs;
            const down = ((rx - prev.rx) * 8) / secs;
            store.set(key, { tx, rx, t: now, up, down, primed: true });
            return { up, down };
        }

        const hintFromRow = (row, upIdx, downIdx) => {
            if (!row || row.length <= downIdx) return null;
            const up = +row[upIdx], down = +row[downIdx];
            if (!Number.isFinite(up) || !Number.isFinite(down)) return null;
            return { up, down };
        };

        // Fill the live chart so the first paint matches the Figma strip instead
        // of a single dot. Device sparklines stay on POLL_MS; WAN canvas uses RANGE_SPEC.
        function seedSeries(up, down, now) {
            const labels = [];
            const ups = [];
            const downs = [];
            const n = 24;
            for (let i = n; i >= 1; i--) {
                const w = 1 + 0.18 * Math.sin(i / 3.2);
                labels.push(new Date(now - i * POLL_MS).toTimeString().slice(0, 8));
                ups.push(up * w);
                downs.push(down * w);
            }
            return { labels, up: ups, down: downs };
        }

        // One request yields both the device rows and the WAN totals, the way
        // getTraffic_Dns.asp packages them. Returns the WAN rate.
        async function pollTraffic() {
            const { rows, wan } = await loadTraffic(TRAFFIC_ASP);
            const now = Date.now();

            const stamp = new Date(now).toTimeString().slice(0, 8);
            rows.forEach(r => {
                const mac = String(r[0]).toUpperCase();
                upsertClientFromTraffic(mac);
                const rate = rateFrom(state.devStore, mac, +r[1] || 0, +r[2] || 0, now,
                    hintFromRow(r, 3, 4));
                state.traffic.set(mac, rate);

                // Buffered for every device, not just the expanded one, so an
                // expanded row draws a trend immediately instead of starting empty.
                let h = state.history.get(mac);
                if (!h) {
                    h = (rate.up || rate.down)
                        ? seedSeries(rate.up, rate.down, now)
                        : { labels: [], up: [], down: [] };
                    state.history.set(mac, h);
                }
                h.labels.push(stamp);
                h.up.push(rate.up);
                h.down.push(rate.down);
                if (h.labels.length > HISTORY_LEN) {
                    h.labels.shift(); h.up.shift(); h.down.shift();
                }
            });

            if (wan.length < 2) return null;
            return rateFrom(state.devStore, '__wan__', +wan[0] || 0, +wan[1] || 0, now,
                hintFromRow(wan, 2, 3));
        }

        // Per-app breakdown for one client: same endpoint narrowed by ?client=<MAC>.
        async function pollApps(mac) {
            const { rows } = await loadTraffic(`${TRAFFIC_ASP}?client=${encodeURIComponent(mac)}`);
            const now = Date.now();
            if (!state.appFirstSeen.has(mac)) state.appFirstSeen.set(mac, now);
            state.apps.set(mac, rows.map(r => {
                const name = String(r[0]);
                const rate = rateFrom(state.appStore, `${mac}|${name}`, +r[1] || 0, +r[2] || 0, now,
                    hintFromRow(r, 5, 6));
                return { name, up: rate.up, down: rate.down };
            }));
        }

        /* ── rendering ──────────────────────────────────────────────────────── */

        // Whole numbers: these are round scale steps (100, 200, 500 ...), and a
        // "0 - 500.00" range label would read as a measurement rather than a bound.
        const fmtScale = mbps => {
            const v = mbps * (1e6 / gaugeDivisor());
            return v >= 1000 ? v.toLocaleString() : String(v);
        };

        // mbps is always in Mbps here; the dial geometry is defined against SCALE,
        // and only the printed figures follow the unit selector.
        function setGauge(kind, mbps) {
            const max = SCALE[kind];
            const pct = Math.max(0, Math.min(1, mbps / max));
            $(`bwm_${kind}_value`).textContent = (mbps * (1e6 / gaugeDivisor())).toFixed(2);
            $(`bwm_${kind}_arc`).style.strokeDashoffset = String(100 - pct * 100);
            // Blade and arc are driven off the same pct, so they always agree.
            // The 270deg sweep matches the arc's own span.
            $(`bwm_${kind}_needle`).setAttribute('transform', `rotate(${-135 + 270 * pct} 60 60)`);
            // Not uppercased: "Mbps" is megabits, "MBPS" reads as megabytes.
            $(`bwm_${kind}_unit`).textContent = gaugeUnit();
            // Each direction picks its own scale step, so each dial states the range
            // its arc is swept against -- otherwise a short upload arc and a long
            // download arc look directly comparable when they are not.
            $(`bwm_${kind}_scale`).textContent = `0 – ${fmtScale(max)} ${gaugeUnit()}`;
        }

        function paintGauges(wanRate) {
            // Remembered so a unit change can repaint immediately instead of
            // waiting for the next poll.
            if (wanRate) state.lastWanRate = wanRate;
            else wanRate = state.lastWanRate;

            // LAN is the sum of what the clients are doing; WAN is the router's
            // own counter. Also the fallback when the WAN counters are missing,
            // so the dials never sit at zero while the rows show traffic.
            const lanTotal = () => {
                let u = 0, d = 0;
                state.traffic.forEach(t => { u += toMbps(t.up); d += toMbps(t.down); });
                return { up: u, down: d };
            };
            let up = 0, down = 0;
            if (state.iface === 'lan' || !wanRate) {
                ({ up, down } = lanTotal());
            } else {
                up = toMbps(wanRate.up);
                down = toMbps(wanRate.down);
            }

            if (!state.wanHist.length && (up || down)) {
                const now = Date.now();
                for (let i = 24; i >= 1; i--) {
                    const w = 1 + 0.18 * Math.sin(i / 3.2);
                    state.wanHist.push({
                        up: up * w, down: down * w, ts: now - i * POLL_MS,
                    });
                }
            }

            // Size each dial from its recent peak rather than the all-time one, so a
            // single burst doesn't leave the arc permanently squashed against a
            // scale it will never approach again.
            state.wanHist.push({ up, down, ts: Date.now() });
            if (state.wanHist.length > HISTORY_LEN) state.wanHist.shift();
            SCALE.up = pickScale(Math.max(...state.wanHist.map(h => h.up)), SCALE_MIN.up);
            SCALE.down = pickScale(Math.max(...state.wanHist.map(h => h.down)), SCALE_MIN.down);

            // Peaks are over the window the chart shows, so the legend and the
            // plot always describe the same stretch of time.
            state.peak.up = Math.max(...state.wanHist.map(h => h.up));
            state.peak.down = Math.max(...state.wanHist.map(h => h.down));

            setGauge('up', up);
            setGauge('down', down);
            paintRate($('bwm_up_peak'), state.peak.up * 1e6);
            paintRate($('bwm_down_peak'), state.peak.down * 1e6);
            paintRate($('bwm_stat_down'), down * 1e6);
            paintRate($('bwm_stat_up'), up * 1e6);

            // The plot's y range. Both traces share one axis, so it is the larger of
            // the two dial scales -- which is the download one by construction.
            $('bwm_chart_scale').textContent = `0 – ${fmtScale(SCALE.down)} ${gaugeUnit()}`;
            paintRangeSpan();

            paintWanChart();
        }

        function paintRangeSpan() {
            const spec = RANGE_SPEC[state.range] || RANGE_SPEC.min;
            const spanEl = $('bwm_live_span');
            const unitEl = $('bwm_live_span_unit');
            if (spanEl) spanEl.textContent = String(spec.span);
            if (unitEl) unitEl.textContent = spec.unit;
        }

        function pad2(n) {
            return String(n).padStart(2, '0');
        }

        function fmtChartTick(ts, kind) {
            const d = new Date(ts);
            if (kind === 'md') return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
            if (kind === 'hm') return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
            return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
        }

        function chartTickStyle() {
            const sizeRaw = cssVar('--font-size-12');
            const size = parseFloat(sizeRaw) || 12;
            const family = cssVar('--global-font-style') || 'Roboto, system-ui, sans-serif';
            const color = cssVar('--chart-tick') || cssVar('--text-secondary') || '#5f6368';
            return { size, family, color };
        }

        // Mock windows: seed once per unit, then slide. 分／時／日＝軸刻度單位＋視窗拉伸／收合。
        function seriesForRange(upNow, downNow, now) {
            const spec = RANGE_SPEC[state.range] || RANGE_SPEC.min;
            const n = Math.max(2, Math.round(spec.ms / spec.step));
            let buf = state.chartBuf[state.range];
            if (!buf || buf.length !== n) {
                buf = [];
                for (let i = n - 1; i >= 0; i--) {
                    const w = 1 + 0.18 * Math.sin(i / 3.2);
                    buf.push({ ts: now - i * spec.step, up: upNow * w, down: downNow * w });
                }
                state.chartBuf[state.range] = buf;
            } else {
                const last = buf[buf.length - 1];
                if (!last || now - last.ts >= spec.step * 0.75) {
                    buf.push({ ts: now, up: upNow, down: downNow });
                    while (buf.length > n) buf.shift();
                    const start = now - spec.ms;
                    buf.forEach((p, i) => { p.ts = start + i * (spec.ms / Math.max(1, buf.length - 1)); });
                } else {
                    last.up = upNow;
                    last.down = downNow;
                    last.ts = now;
                }
            }
            return buf;
        }

        // Sparkline fills its wrap from the top-left. autoPadding + hidden
        // axes otherwise inset chartArea toward the bottom-right.
        function sparklineOptions(yExtra = {}) {
            return {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                layout: { autoPadding: false, padding: 0 },
                plugins: {
                    legend: { display: false },
                    tooltip: { callbacks: { label: c => `${c.dataset.label}: ${fmtRate(c.parsed.y)}` } },
                },
                scales: {
                    x: {
                        display: false,
                        offset: false,
                        grid: { display: false },
                        ticks: { display: false },
                        border: { display: false },
                    },
                    y: {
                        display: false,
                        beginAtZero: true,
                        grid: { display: false },
                        ticks: { display: false },
                        border: { display: false },
                        ...yExtra,
                    },
                },
            };
        }

        function wanChartOptions() {
            const tick = chartTickStyle();
            const opts = sparklineOptions();
            opts.layout = { autoPadding: false, padding: { top: 4, right: 8, bottom: 22, left: 4 } };
            opts.scales.x = {
                display: true,
                offset: false,
                grid: { display: false },
                border: { display: false },
                ticks: {
                    display: true,
                    maxRotation: 0,
                    autoSkip: true,
                    maxTicksLimit: 6,
                    color: tick.color,
                    font: { size: tick.size, family: tick.family, weight: '400' },
                },
            };
            return opts;
        }

        // Throughput history for the selected interface. Built on first paint so
        // the canvas is laid out by then; updated in place afterwards.
        function paintWanChart() {
            const canvas = $('bwm_wan_canvas');
            if (!canvas || typeof Chart === 'undefined') return;
            const now = Date.now();
            const last = state.lastWanRate;
            const upNow = last ? toMbps(last.up) : (state.wanHist.at(-1)?.up || 0);
            const downNow = last ? toMbps(last.down) : (state.wanHist.at(-1)?.down || 0);
            const series = seriesForRange(upNow, downNow, now);
            const spec = RANGE_SPEC[state.range] || RANGE_SPEC.min;
            const labels = series.map(p => fmtChartTick(p.ts, spec.tick));
            const ups = series.map(p => p.up * 1e6);
            const downs = series.map(p => p.down * 1e6);

            if (!state.wanChart) {
                state.wanChart = new Chart(canvas, {
                    type: 'line',
                    data: {
                        labels,
                        datasets: [
                            // order 1 draws last, keeping the smaller upload
                            // trace visible on top of the download fill.
                            { label: `<#InternetSpeed_Upload#>`, data: ups, order: 1,
                              borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true },
                            { label: `<#InternetSpeed_Download#>`, data: downs, order: 0,
                              borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true },
                        ],
                    },
                    options: wanChartOptions(),
                });
                applyChartColors(state.wanChart);
                state.wanChartObserver = new MutationObserver(() => {
                    applyChartColors(state.wanChart);
                    state.wanChart.update('none');
                });
                state.wanChartObserver.observe(document.documentElement, {
                    attributes: true,
                    attributeFilter: ['data-asuswrt-color', 'data-asuswrt-theme'],
                });
                // First paint can measure before the grid column has settled;
                // resize once layout is flush so canvas matches the wrap.
                requestAnimationFrame(() => {
                    if (state.wanChart) state.wanChart.resize();
                });
            } else {
                state.wanChart.data.labels = labels;
                state.wanChart.data.datasets[0].data = ups;
                state.wanChart.data.datasets[1].data = downs;
            }
            state.wanChart.options.scales.y.max = SCALE.down * 1e6;
            state.wanChart.update('none');
        }

        function upsertClientFromTraffic(mac) {
            mac = String(mac).toUpperCase();
            if (state.rows.has(mac)) return;
            const all = (clientList && typeof clientList.listAllClients === 'function')
                ? clientList.listAllClients() : [];
            const found = all.find(c => String(c.mac || '').toUpperCase() === mac);
            if (found && found.isGateway) return;
            const c = found ? found : { mac, name: mac, type: '0', isWL: 0, isGateway: false };
            c.mac = mac;
            state.clients.push(c);
            state.rows.set(mac, buildRow(c));
        }

        function buildRow(client) {
            const mac = String(client.mac || '').toUpperCase();
            client.mac = mac;
            const root = document.createElement('div');
            root.className = 'list-group-item list-group-item-action bwm-row';

            const iconSrc = iconFetcher.getIconByType(String(client.type || '0'))
                || iconFetcher.getIconByType('0');
            const src = iconSrc ? iconSrc.src : '';

            root.innerHTML = `
                <div class="bwm-row-main">
                    <div class="bwm-devicon" style="-webkit-mask-image:url('${src}');mask-image:url('${src}')"></div>
                    <div class="bwm-row-id">
                        <div class="bwm-devname" title="${mac}"></div>
                        <div class="bwm-row-conn"></div>
                    </div>
                    <div class="bwm-row-rates">
                        <span class="bwm-down"><span class="bwm-v-down"><span class="bwm-num">0</span><span class="bwm-unit">bps</span></span></span>
                        <span class="bwm-up"><span class="bwm-v-up"><span class="bwm-num">0</span><span class="bwm-unit">bps</span></span></span>
                    </div>
                    <div class="bwm-cell-share">
                        <div class="bwm-bar bwm-bar-down"><i></i></div>
                        <span class="bwm-pct bwm-pct-down">0.0%</span>
                    </div>
                </div>
            `;
            // The band label is fixed for the life of the row; the client name and
            // the connection both come from networkmapd, so neither is trusted as
            // markup.
            root.querySelector('.bwm-row-conn').textContent = connLabel(client);
            // Assign the display name as text, never markup -- it is user-editable
            // via the client nickname and must not be able to inject HTML.
            root.querySelector('.bwm-devname').textContent = displayName(client);

            root.addEventListener('click', () => { selectDevice(mac); });

            const barDown = root.querySelector('.bwm-bar-down > i');
            const pctDown = root.querySelector('.bwm-pct-down');
            const rowRefs = {
                root, client,
                barUp: barDown,
                barDown,
                pctUp: pctDown,
                pctDown,
                valUp: root.querySelector('.bwm-v-up'),
                valDown: root.querySelector('.bwm-v-down'),
            };
            return rowRefs;
        }

        function paintDetailChrome(client) {
            if (!client) return;
            const nameEl = $('bwm_detail_name');
            const macEl = $('bwm_detail_mac');
            const connEl = $('bwm_detail_conn');
            const downEl = $('bwm_detail_down');
            const upEl = $('bwm_detail_up');
            if (nameEl) nameEl.textContent = displayName(client);
            if (macEl) macEl.textContent = client.mac;
            if (connEl) connEl.textContent = connLabel(client);
            const t = state.traffic.get(client.mac) || { up: 0, down: 0 };
            paintRate(downEl, t.down);
            paintRate(upEl, t.up);
        }

        function clearDetail() {
            if (state.selectedMac) {
                const prev = state.rows.get(state.selectedMac);
                if (prev) {
                    prev.root.classList.remove('is-selected', 'active');
                    prev.root.removeAttribute('aria-current');
                    destroyPanel(prev);
                }
            }
            state.expanded.clear();
            state.selectedMac = null;
            const empty = $('bwm_detail_empty');
            const body = $('bwm_detail_body');
            if (empty) empty.hidden = false;
            if (body) body.hidden = true;
            placeDetail();
        }

        async function selectDevice(mac) {
            const row = state.rows.get(mac);
            const client = state.clients.find(c => c.mac === mac);
            if (!row || !client) return;

            if (state.selectedMac === mac && row.panelBuilt) {
                paintDetailChrome(client);
                return;
            }

            if (state.selectedMac && state.selectedMac !== mac) {
                const prev = state.rows.get(state.selectedMac);
                if (prev) {
                    prev.root.classList.remove('is-selected', 'active');
                    prev.root.removeAttribute('aria-current');
                    destroyPanel(prev);
                }
                state.expanded.delete(state.selectedMac);
            }

            state.selectedMac = mac;
            row.root.classList.add('is-selected', 'active');
            row.root.setAttribute('aria-current', 'true');
            const empty = $('bwm_detail_empty');
            const body = $('bwm_detail_body');
            if (empty) empty.hidden = true;
            if (body) body.hidden = false;
            paintDetailChrome(client);
            buildPanel(row, mac);
            placeDetail();

            if (state.appsEnabled) {
                state.expanded.add(mac);
                if (!state.apps.has(mac)) {
                    if (row.appList) {
                        row.appList.innerHTML = `<div class="bwm-app-loading"><#SLM_Loading#></div>`;
                    }
                    await pollApps(mac);
                }
            } else {
                state.expanded.delete(mac);
            }
            paintApps(mac);
        }

        function destroyPanel(row) {
            // Chart.js keeps a registry keyed by canvas and holds a resize
            // listener, and the theme observer outlives the DOM node otherwise.
            if (row.chartObserver) { row.chartObserver.disconnect(); row.chartObserver = null; }
            if (row.chart) { row.chart.destroy(); row.chart = null; }
            row.panelBuilt = false;
            row.appRows = null;
            row.appNames = null;
            row.devUp = null;
            row.devDown = null;
            row.appList = null;
            row.statsPane = null;
            const slot = $('bwm_detail_slot');
            if (slot) slot.replaceChildren();
        }

        const cssVar = name => getComputedStyle(document.documentElement)
            .getPropertyValue(name).trim();

        // Build the expanded panel once: a heading plus the application list. The
        // rows are rebuilt only when the ranking changes (see paintApps), so the
        // bars animate between polls instead of flashing.
        function buildPanel(row, mac) {
            if (row.panelBuilt) return;
            row.panelBuilt = true;

            const panel = document.createElement('div');
            panel.innerHTML = `
                <div class="bwm-devchart">
                    <div class="bwm-devchart-head">
                        <span class="bwm-apps-title"><#AiQoE_RealTime#></span>
                        <span class="bwm-devchart-legend">
                            <i class="bwm-legend-dash bwm-legend-down"></i><#InternetSpeed_Download#>
                            <b class="bwm-dev-down">-</b>
                            <i class="bwm-legend-dash bwm-legend-up"></i><#InternetSpeed_Upload#>
                            <b class="bwm-dev-up">-</b>
                        </span>
                    </div>
                    <div class="bwm-devchart-wrap"><canvas></canvas></div>
                </div>
                <div class="btn-group btn-group-sm btn-group-segmented btn-group-segmented--tonal bwm-detail-tabs"
                     role="group" aria-label="Device detail">
                    <input type="radio" class="btn-check" name="bwm_detail_tab" id="bwm_tab_apps" autocomplete="off" checked>
                    <label class="btn btn-surface" for="bwm_tab_apps"><#Apps#></label>
                    <input type="radio" class="btn-check" name="bwm_detail_tab" id="bwm_tab_stats" autocomplete="off">
                    <label class="btn btn-surface" for="bwm_tab_stats"><#Traffic_Analyzer_usedpercent#></label>
                </div>
                <div class="bwm-applist" data-pane="apps"></div>
                <div class="bwm-detail-stats" data-pane="stats" hidden>
                    <div class="bwm-detail-stat">
                        <div class="bwm-detail-stat-label"><#InternetSpeed_Download#></div>
                        <div class="bwm-detail-stat-value bwm-down" data-stat="down">-</div>
                    </div>
                    <div class="bwm-detail-stat">
                        <div class="bwm-detail-stat-label"><#Current_peak#> <#InternetSpeed_Download#></div>
                        <div class="bwm-detail-stat-value" data-stat="down-peak">-</div>
                    </div>
                    <div class="bwm-detail-stat">
                        <div class="bwm-detail-stat-label"><#InternetSpeed_Upload#></div>
                        <div class="bwm-detail-stat-value bwm-up" data-stat="up">-</div>
                    </div>
                    <div class="bwm-detail-stat">
                        <div class="bwm-detail-stat-label"><#Current_peak#> <#InternetSpeed_Upload#></div>
                        <div class="bwm-detail-stat-value" data-stat="up-peak">-</div>
                    </div>
                </div>`;
            const slot = $('bwm_detail_slot');
            if (slot) slot.replaceChildren(panel);
            row.appList = panel.querySelector('[data-pane="apps"]');
            row.statsPane = panel.querySelector('[data-pane="stats"]');
            row.devUp = panel.querySelector('.bwm-dev-up');
            row.devDown = panel.querySelector('.bwm-dev-down');
            panel.querySelectorAll('input[name="bwm_detail_tab"]').forEach(el => {
                el.addEventListener('change', () => {
                    if (!el.checked) return;
                    const appsOn = el.id === 'bwm_tab_apps';
                    if (row.appList) row.appList.hidden = !appsOn;
                    if (row.statsPane) row.statsPane.hidden = appsOn;
                });
            });

            if (typeof Chart === 'undefined') return;   // chart.min.js absent: list only

            const h = state.history.get(mac) || { labels: [], up: [], down: [] };
            row.chart = new Chart(panel.querySelector('canvas'), {
                type: 'line',
                data: {
                    labels: h.labels.slice(),
                    datasets: [
                        // order 1 draws last, keeping the smaller upload trace
                        // visible on top of the download fill.
                        { label: `<#InternetSpeed_Upload#>`, data: h.up.slice(), order: 1,
                          borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true },
                        { label: `<#InternetSpeed_Download#>`, data: h.down.slice(), order: 0,
                          borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true },
                    ],
                },
                options: sparklineOptions(),
            });
            applyChartColors(row.chart);
            // Tokens resolve to values, not live references, so a theme switch
            // has to re-resolve them.
            row.chartObserver = new MutationObserver(() => {
                applyChartColors(row.chart);
                row.chart.update('none');
            });
            row.chartObserver.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['data-asuswrt-color', 'data-asuswrt-theme'],
            });
            requestAnimationFrame(() => {
                if (row.chart) row.chart.resize();
            });
        }

        // Colours come from CDUI `--chart-series-*` (wired = download / wireless =
        // upload). ROG uses indigo + cyan with light/dark literals — not brand red.
        function withAlpha(color, a) {
            const c = String(color || '').trim();
            if (!c) return `rgba(36, 141, 255, ${a})`;
            if (c[0] === '#') {
                let h = c.slice(1);
                if (h.length === 3) h = h.split('').map(ch => ch + ch).join('');
                if (h.length >= 6) {
                    const n = parseInt(h.slice(0, 6), 16);
                    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
                }
            }
            const m = c.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
            if (m) return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${a})`;
            // oklch／color-mix 當 fill 會畫成實色井（無法套 alpha）。面只用 hex area。
            if (/^(oklch|color-mix)\(/i.test(c)) return `rgba(81, 107, 255, ${a})`;
            return c;
        }

        function applyChartColors(chart) {
            if (!chart) return;
            const downStroke = cssVar('--chart-series-wired-stroke')
                || cssVar('--chart-series-wired')
                || cssVar('--bwm-down')
                || '#248DFF';
            const downFill = cssVar('--chart-series-wired') || downStroke;
            const upStroke = cssVar('--chart-series-wireless-stroke')
                || cssVar('--chart-series-wireless')
                || cssVar('--bwm-up')
                || '#2ED3F1';
            const upFill = cssVar('--chart-series-wireless') || upStroke;
            const zoneN = parseFloat(cssVar('--chart-line-zone-fill-alpha'));
            const zone = Number.isFinite(zoneN) ? zoneN : 0.12;

            const fill = (color, startA, endA) => ctxArg => {
                const { ctx, chartArea } = ctxArg.chart;
                if (!chartArea) return withAlpha(color, endA);
                const g = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                g.addColorStop(0, withAlpha(color, startA));
                g.addColorStop(1, withAlpha(color, endA));
                return g;
            };

            chart.data.datasets[0].borderColor = upStroke;
            chart.data.datasets[0].backgroundColor = fill(upFill, zone, 0.04);
            chart.data.datasets[1].borderColor = downStroke;
            chart.data.datasets[1].backgroundColor = fill(downFill, zone, 0.04);
            if (chart.options?.scales?.x?.ticks) {
                const tick = chartTickStyle();
                chart.options.scales.x.ticks.color = tick.color;
                chart.options.scales.x.ticks.font = { size: tick.size, family: tick.family, weight: '400' };
            }
        }

        function paintApps(mac) {
            const row = state.rows.get(mac);
            if (!row || !row.panelBuilt) return;

            // The device's own throughput history, from the same buffer the rows use.
            const h = state.history.get(mac) || { labels: [], up: [], down: [] };
            if (row.chart) {
                row.chart.data.labels = h.labels.slice();
                row.chart.data.datasets[0].data = h.up.slice();
                row.chart.data.datasets[1].data = h.down.slice();
                row.chart.update('none');
            }
            const devRate = state.traffic.get(mac) || { up: 0, down: 0 };
            paintRate(row.devUp, devRate.up);
            paintRate(row.devDown, devRate.down);
            paintDetailChrome(row.client || state.clients.find(c => c.mac === mac));

            if (row.statsPane) {
                const hMaxUp = h.up.length ? Math.max(0, ...h.up) : 0;
                const hMaxDown = h.down.length ? Math.max(0, ...h.down) : 0;
                const setStat = (key, bps) => {
                    paintRate(row.statsPane.querySelector(`[data-stat="${key}"]`), bps);
                };
                setStat('down', devRate.down);
                setStat('down-peak', hMaxDown);
                setStat('up', devRate.up);
                setStat('up-peak', hMaxUp);
            }

            if (!row.appList) return;

            if (!state.appsEnabled) {
                row.appList.innerHTML = `<div class="bwm-app-loading"><#Bandwidth_monitor_analysis#></div>`;
                row.appRows = null;
                return;
            }

            const list = state.apps.get(mac) || [];
            if (!list.length) {
                row.appList.innerHTML = `<div class="bwm-app-loading"><#Bandwidth_monitor_noList#></div>`;
                row.appRows = null;
                return;
            }

            // A freshly expanded row has one counter sample and therefore no rate
            // yet, and the engine's slower refresh can hold that for a few seconds.
            // Keep the loading state rather than rendering a wall of zeros -- but
            // give up after APP_WARMUP_MS so genuinely idle apps still show as 0.
            const firstSeen = state.appFirstSeen.get(mac) || 0;
            if (!list.some(a => a.up > 0 || a.down > 0) &&
                Date.now() - firstSeen < APP_WARMUP_MS) {
                row.appList.innerHTML = `<div class="bwm-app-loading"><#SLM_Loading#></div>`;
                row.appRows = null;
                return;
            }

            // Ranked on combined throughput. The bars and percentages work exactly
            // as the device rows' do, one line per direction, except the total is
            // this device's own traffic rather than the whole table's.
            const ranked = list.slice().sort((a, b) => total(b) - total(a));
            const sumUp = ranked.reduce((n, a) => n + a.up, 0);
            const sumDown = ranked.reduce((n, a) => n + a.down, 0);

            // Rebuild only when the ordered name list changes; otherwise update in
            // place so the bars animate instead of flashing every poll.
            const names = ranked.map(a => a.name).join('\n');
            if (!row.appRows || row.appNames !== names) {
                row.appNames = names;
                row.appRows = new Map();
                row.appList.replaceChildren(...ranked.map(a => {
                    const el = document.createElement('div');
                    el.className = 'bwm-app-row';
                    // Name on its own line; bars fill remaining width so the
                    // cluster is not a short island on the right.
                    el.innerHTML =
                                   `<span class="bwm-app-name"></span>` +
                                   `<span class="bwm-app-metrics">` +
                                       `<span class="bwm-app-metric">` +
                                           `<span class="bwm-app-val bwm-down"><span class="bwm-v-down"></span></span>` +
                                           `<span class="bwm-bar bwm-bar-down"><i></i></span>` +
                                           `<span class="bwm-pct bwm-pct-down"></span>` +
                                       `</span>` +
                                       `<span class="bwm-app-metric">` +
                                           `<span class="bwm-app-val bwm-up"><span class="bwm-v-up"></span></span>` +
                                           `<span class="bwm-bar bwm-bar-up"><i></i></span>` +
                                           `<span class="bwm-pct bwm-pct-up"></span>` +
                                       `</span>` +
                                   `</span>`;
                    // App names come from the DPI engine -- assign as text, never markup.
                    el.querySelector('.bwm-app-name').textContent = a.name;
                    row.appRows.set(a.name, {
                        el,
                        up: el.querySelector('.bwm-v-up'),
                        down: el.querySelector('.bwm-v-down'),
                        barUp: el.querySelector('.bwm-bar-up > i'),
                        barDown: el.querySelector('.bwm-bar-down > i'),
                        pctUp: el.querySelector('.bwm-pct-up'),
                        pctDown: el.querySelector('.bwm-pct-down'),
                    });
                    return el;
                }));
            }

            ranked.forEach(a => {
                const refs = row.appRows.get(a.name);
                if (!refs) return;
                paintRate(refs.up, a.up);
                paintRate(refs.down, a.down);
                refs.barUp.style.width = refs.pctUp.textContent = share(a.up, sumUp);
                refs.barDown.style.width = refs.pctDown.textContent = share(a.down, sumDown);
            });
        }


        function visibleClients() {
            const q = state.search;
            return state.clients.filter(c => {
                if (q && ![displayName(c), c.mac, c.ip]
                    .some(v => String(v || '').toLowerCase().includes(q))) return false;
                return true;
            });
        }

        function paintList() {
            const rate = mac => state.traffic.get(mac) || { up: 0, down: 0 };
            // Comparators are written ascending, then flipped by sortDir. Device
            // order is stable across polls, so rows stop reshuffling underneath the
            // pointer every two seconds.
            const shown = visibleClients().sort((a, b) => {
                const base = state.sortKey === 'device'
                    ? displayName(a).localeCompare(displayName(b), undefined, { sensitivity: 'base' })
                    : rate(a.mac)[state.sortKey] - rate(b.mac)[state.sortKey];
                return base * state.sortDir;
            });

            // Each direction's share is measured against that direction's total over
            // the visible rows, so filtering or searching renormalises it to the
            // subset on screen and each column of bars adds up to 100%.
            const sumUp = shown.reduce((n, c) => n + rate(c.mac).up, 0);
            const sumDown = shown.reduce((n, c) => n + rate(c.mac).down, 0);

            shown.forEach(c => {
                const row = state.rows.get(c.mac);
                if (!row) return;
                const t = rate(c.mac);
                const totPct = share(total(t), sumUp + sumDown);
                row.barDown.style.width = totPct;
                row.pctDown.textContent = totPct;
                paintRate(row.valUp, t.up);
                paintRate(row.valDown, t.down);
                row.root.classList.toggle('is-selected', c.mac === state.selectedMac);
                row.root.classList.toggle('active', c.mac === state.selectedMac);
                if (c.mac === state.selectedMac) row.root.setAttribute('aria-current', 'true');
                else row.root.removeAttribute('aria-current');
                // Re-appending an existing node moves it, so the sort order updates
                // without rebuilding rows.
                listEl.appendChild(row.root);
            });

            // Rows filtered out stay in the map but leave the DOM.
            const shownSet = new Set(shown.map(c => c.mac));
            state.rows.forEach((row, mac) => {
                if (!shownSet.has(mac) && row.root.parentNode) {
                    row.root.remove();
                }
            });

            $('bwm_empty').hidden = shown.length > 0;
            $('bwm_summary').textContent = String(shown.length);
            const statDev = $('bwm_stat_devices');
            if (statDev) statDev.textContent = String(shown.length);

            if (state.selectedMac && !shownSet.has(state.selectedMac)) {
                if (shown[0]) selectDevice(shown[0].mac);
                else clearDetail();
            } else if (state.selectedMac) {
                const sel = state.clients.find(c => c.mac === state.selectedMac);
                paintDetailChrome(sel);
            }
            placeDetail();
        }

        function placeDetail() {
            const detail = $('bwm_detail');
            const split = root.querySelector('.bwm-split');
            if (!detail || !split) return;
            if (STACK_MQ.matches && state.selectedMac) {
                const row = state.rows.get(state.selectedMac);
                if (row && row.root && row.root.parentNode) {
                    row.root.after(detail);
                    detail.classList.add('is-inline');
                    resizeOpenChart();
                    return;
                }
            }
            if (detail.parentElement !== split) split.appendChild(detail);
            detail.classList.remove('is-inline');
            resizeOpenChart();
        }

        function resizeOpenChart() {
            const row = state.selectedMac && state.rows.get(state.selectedMac);
            if (row && row.chart) {
                requestAnimationFrame(() => { if (row.chart) row.chart.resize(); });
            }
        }

        // Mirrors the Apps-analysis switch: the dot and label say whether the
        // DPI engine is collecting.
        function paintStatus() {
            $('bwm_status_text').textContent = state.appsEnabled
                ? `<#CTL_Enabled#>` : `<#CTL_Disabled#>`;
            $('bwm_status_dot').classList.toggle('is-on', state.appsEnabled);
        }

        function bindUnit() {
            const sel = $('bwm_unit');
            state.unit = readUnit();
            sel.value = state.unit;
            sel.addEventListener('change', () => {
                state.unit = sel.value;
                window.localStorage.setItem(UNIT_KEY, state.unit);
                // Repaint straight away rather than waiting for the next poll.
                paintGauges(null);
                paintList();
                if (state.selectedMac) paintApps(state.selectedMac);
            });
        }

        function bindSearch() {
            const wrap = root.querySelector('.bwm-search');
            const input = $('bwm_search');
            const toggle = wrap && wrap.querySelector('.bwm-search-toggle');
            if (!wrap || !input || !toggle) return;

            const syncToggle = () => {
                toggle.classList.toggle('is-filtered', !!state.search);
                toggle.setAttribute('aria-expanded', wrap.classList.contains('is-open') ? 'true' : 'false');
            };
            const openSearch = () => {
                wrap.classList.add('is-open');
                syncToggle();
                requestAnimationFrame(() => input.focus());
            };
            const tuckSearch = () => {
                wrap.classList.remove('is-open');
                syncToggle();
            };
            const restoreRest = () => {
                input.value = '';
                state.search = '';
                tuckSearch();
                paintList();
            };

            toggle.addEventListener('click', () => {
                if (wrap.classList.contains('is-open')) {
                    if (!input.value.trim()) restoreRest();
                    else tuckSearch();
                } else openSearch();
            });
            input.addEventListener('input', () => {
                state.search = input.value.trim().toLowerCase();
                syncToggle();
                paintList();
            });
            input.addEventListener('keydown', e => {
                if (e.key !== 'Escape') return;
                restoreRest();
                toggle.focus();
            });
            const onScenePointer = e => {
                if (!wrap.classList.contains('is-open')) return;
                if (wrap.contains(e.target)) return;
                restoreRest();
            };
            document.addEventListener('pointerdown', onScenePointer, true);
            if (typeof window.registerPageCleanup === 'function') {
                window.registerPageCleanup(() => {
                    document.removeEventListener('pointerdown', onScenePointer, true);
                });
            }
        }

        // First click on a column picks the direction people usually want there:
        // names A->Z, traffic busiest-first.
        const defaultDir = key => (key === 'device' ? 1 : -1);

        function paintSortHeaders() {
            document.querySelectorAll('.bwm-sort').forEach(b => {
                const on = b.dataset.sort === state.sortKey;
                b.classList.toggle('is-active', on);
                b.querySelector('.bwm-caret').innerHTML =
                    on ? (state.sortDir === 1 ? '&uarr;' : '&darr;') : '';
                b.setAttribute('aria-sort',
                    on ? (state.sortDir === 1 ? 'ascending' : 'descending') : 'none');
            });
        }

        function bindSort() {
            document.querySelectorAll('.bwm-sort').forEach(btn => {
                btn.addEventListener('click', () => {
                    const key = btn.dataset.sort;
                    // Re-clicking the active column reverses it; moving to another
                    // column starts from that column's natural direction.
                    if (state.sortKey === key) state.sortDir = -state.sortDir;
                    else { state.sortKey = key; state.sortDir = defaultDir(key); }
                    paintSortHeaders();
                    paintList();
                });
            });
            // Drive the initial carets from state so the markup can't drift from it.
            paintSortHeaders();
        }



        /* ── Apps analysis switch ───────────────────────────────────────────── */

        // Carried over from AdaptiveQoS_Bandwidth_Monitor.asp's #apps_analysis_enable
        // iphoneSwitch. Same NVRAM contract as the legacy switch_control()/
        // eula_confirm() pair, expressed with CDUI `.form-check.form-switch`
        // + `data-switch-apply="instant"`（`#/forms-checks-radios` gaming）
        // and the httpApi.nvramSet flow that
        // pages/trafficanalyzer.html already uses for its sibling toggle.
        function readAppsEnabled() {
            const nv = httpApi.nvramGet(['apps_analysis', 'dns_dpi_apps_analysis']);
            return isSupport('dns_dpi')
                ? nv.dns_dpi_apps_analysis === '1'
                : nv.apps_analysis === '1';
        }

        // Re-read NVRAM instead of trusting the value we asked for: nvramSet
        // swallows transport errors (httpApi.js error handler is a no-op) and only
        // calls back on success, so this is the only way to know what actually
        // stuck. Keeps the switch, state.appsEnabled and the rows in agreement.
        function syncAppsState(toggle) {
            const actual = readAppsEnabled();
            state.appsEnabled = actual;
            paintStatus();
            if (toggle && toggle.getValue() !== actual) {
                actual ? toggle.enable() : toggle.disable();
            }
            if (!actual) {
                state.expanded.clear();
                // Drop collected samples so a re-enable starts from a clean
                // baseline instead of computing a delta across the gap.
                state.apps.clear();
                state.appStore.clear();
                state.appFirstSeen.clear();
            }
            paintList();
            if (state.selectedMac) {
                const row = state.rows.get(state.selectedMac);
                if (row) {
                    destroyPanel(row);
                    selectDevice(state.selectedMac);
                }
            }
        }

        function applyAppsAnalysis(active, toggle) {
            const v = active ? '1' : '0';
            const obj = {
                action_mode: 'apply',
                // Matches the legacy applyRule(): dns_dpi builds add restart_dnsqd.
                rc_service: isSupport('dns_dpi')
                    ? 'restart_dnsqd;restart_qos;restart_firewall'
                    : 'restart_qos;restart_firewall',
                apps_analysis: v,
            };
            if (isSupport('dns_dpi')) obj.dns_dpi_apps_analysis = v;
            if (active) obj.TM_EULA = '1';

            // Reflect straight from the callback; syncAppsState re-reads NVRAM and
            // reconciles the switch, rows and chevrons with what actually stuck.
            httpApi.nvramSet(obj, function () { syncAppsState(toggle); });
        }

        function buildAnalysisSwitch() {
            state.appsEnabled = readAppsEnabled();
            paintStatus();
            const mount = $('bwm_analysis_switch');
            if (!mount) return;

            // The shared UI4 component rather than a raw bootstrap checkbox, so
            // this switch matches every other toggle in the app and inherits its
            // shadow-DOM styling and keyboard handling. withText renders the
            // component own ON/OFF labels inside the track.
            const toggle = new ToggleButton(state.appsEnabled, true, {
                label: `<#Bandwidth_monitor_analysis#>`,
            });
            toggle.setOnChange(function (active) {
                // The Trend Micro EULA gate only applies to non-dns_dpi builds;
                // dns_dpi models skip it, exactly as the legacy page did.
                if (active && !isSupport('dns_dpi') &&
                    typeof policy_status === 'object' &&
                    (policy_status.TM == 0 || policy_status.TM_time === '')) {
                    const modal = new PolicyModalComponent({
                        policy: 'TM',
                        agreeCallback: () => applyAppsAnalysis(true, toggle),
                        disagreeCallback: () => toggle.disable(),
                    });
                    modal.show();
                    return;
                }
                applyAppsAnalysis(active, toggle);
            });
            mount.replaceChildren(toggle.render());
        }

        /* ── boot ───────────────────────────────────────────────────────────── */

        const widgetloader = new AsuswrtWidgetLoading();
        root.appendChild(widgetloader.render());

        const iconFetcher = new ClinetIconFetcher();

        let clientList = window.clientList || new ClientList();
        if (!window.clientList) {
            window.clientList = clientList;
            await clientList.init();
        }
        widgetloader.hide();

        // The gateway is the router itself; the legacy page skipped it too.
        state.clients = clientList.listOnlineClients().filter(c => !c.isGateway);
        state.clients.forEach(c => {
            c.mac = String(c.mac || '').toUpperCase();
            state.rows.set(c.mac, buildRow(c));
        });

        bindUnit();
        bindSearch();
        bindSort();
        buildAnalysisSwitch();
        paintList();

        async function tick() {
            try {
                const wanRate = await pollTraffic();
                if (state.appsEnabled) {
                    // Serialised, not Promise.all: every response assigns the same
                    // window.array_traffic, so concurrent requests would clobber
                    // each other's payload before we could read it.
                    for (const mac of [...state.expanded]) await pollApps(mac);
                }
                paintGauges(wanRate);
                paintList();
                if (state.selectedMac) paintApps(state.selectedMac);
            } catch (e) {
                console.error('[BandwidthMonitor] poll failed:', e);
            }
        }

        await tick();
        if (!state.selectedMac) {
            const busy = visibleClients().slice().sort((a, b) => {
                const ra = state.traffic.get(a.mac) || { down: 0 };
                const rb = state.traffic.get(b.mac) || { down: 0 };
                return rb.down - ra.down;
            })[0];
            if (busy) await selectDevice(busy.mac);
        }

        const timer = setInterval(tick, POLL_MS);
        STACK_MQ.addEventListener('change', placeDetail);
        // pageRedirect() runs registered cleanups before it brute-force clears
        // intervals; without this the poller can outlive the page.
        if (typeof window.registerPageCleanup === 'function') {
            window.registerPageCleanup(() => {
                clearInterval(timer);
                STACK_MQ.removeEventListener('change', placeDetail);
            });
            // The live WAN chart holds a resize listener and a theme
            // MutationObserver; drop both on the way out.
            window.registerPageCleanup(() => {
                if (state.wanChartObserver) { state.wanChartObserver.disconnect(); state.wanChartObserver = null; }
                if (state.wanChart) { state.wanChart.destroy(); state.wanChart = null; }
                // Same for any expanded row's chart.
                state.rows.forEach(row => {
                    if (row.chartObserver) { row.chartObserver.disconnect(); row.chartObserver = null; }
                    if (row.chart) { row.chart.destroy(); row.chart = null; }
                });
            });
        }
}
