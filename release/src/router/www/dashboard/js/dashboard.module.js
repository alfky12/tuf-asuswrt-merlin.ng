import {isSupport} from "./utils.module.js";

export class WiFiInterferenceChart {
    // The compact dashboard card and the expanded modal are two independent
    // instances of this class (openFullModal() constructs a fresh one), each
    // with its own `interferenceEnabled` and DOM. Toggling one only wrote
    // nvram — the other's toggle/status text never re-read it, so it went
    // stale until the next full page load. Track every live instance so a
    // toggle can push its new state to the others immediately.
    static instances = new Set();

    constructor(mac, options = {}) {
        WiFiInterferenceChart.instances.add(this);
        this.compact = !!options.compact;
        this.interferenceEnabled = false;
        this.wifiDetect = [];
        this.chartData = [];
        this.interferenceData = [];
        this.interferenceCiscanData = [];
        this.dfsData = [];
        this.sysData = [];
        this.chart = null;
        this.inbandChartInstance = null;
        this.mac = mac;
        // Set by openFullModal() when this panel's .card-header is moved into the
        // modal header; getCachedElement() also searches it. See there for why.
        this.liftedHeader = null;

        this.airiq_support = isSupport("airiq") === 1;
        this.ciscan_monitor_support = isSupport("ciscan_monitor") === 1;

        this.nowTime = new Date();
        this.chartStartTime = new Date(this.nowTime - 1 * 60 * 60 * 1000);
        this.chartEndTime = new Date(this.nowTime - (-3 * 60 * 1000));

        this.channelBarShow = true;
        this.wifiInterShow = true;
        this.nonwifiInterShow = true;
        this.dfsShow = true;
        // InBand chart legend visibility — persisted on the instance so it survives the
        // full chart rebuild that auto-refresh triggers (the inband chart is recreated
        // from scratch every cycle, so reading dataset.hidden alone loses the toggle).
        this.inbandWifiShow = true;
        this.inbandNonwifiShow = true;

        // Add optimization helpers
        this.domCache = new Map(); // Cache DOM elements
        this.eventHandlers = new Map(); // Track event handlers
        this.isInitialized = false;

        // Auto refresh：只在展開 modal 顯示／生效，compact 第一層不載入以免誤開
        this.autoRefresh = this.compact ? false : this.loadAutoRefreshState();
        this.refreshInterval = null;
        this.currentTimeRange = "1H"; // Default time range

        this.element = null;

        this.signalRange = {
            min: {value: 30, width: 30},
            max: {value: 70, width: 70}
        };

        // Initialize band data
        this.initializeBandData();

        // Create DOM element
        this.createElement();

        // Setup event handlers
        this.setupEventHandlers();

        // Cache commonly used DOM elements after creation
        this.cacheDOMElements();
    }

    // Helper method for DOM caching
    getCachedElement(selector) {
        if (!this.element) {
            console.error('Element not initialized yet');
            return null;
        }

        if (!this.domCache.has(selector)) {
            let element = this.element.querySelector(selector);
            // openFullModal() lifts this panel's .card-header into .modal-header,
            // so header children resolved after that move are no longer under
            // this.element. Keep looking inside the lifted node — never fall back
            // to the document, since the compact card on the page behind the modal
            // carries the same ids.
            if (!element && this.liftedHeader) {
                element = this.liftedHeader.matches(selector)
                    ? this.liftedHeader
                    : this.liftedHeader.querySelector(selector);
            }
            this.domCache.set(selector, element);
        }
        return this.domCache.get(selector);
    }

    // Resolve the interference-detection state from nvram.
    // The active data source follows the device capability (airiq takes
    // precedence over ciscan_monitor, same as reGenChart/rectanglePlugin),
    // so only the flag of that source may gate the feature. ANDing both
    // flags kept the toggle OFF on ciscan-only devices whose airiq_enable
    // is 0 (and vice versa).
    resolveInterferenceEnabled(nvramValues) {
        if (this.airiq_support) return !!nvramValues.airiq_enable;
        if (this.ciscan_monitor_support) return !!nvramValues.ciscan_enable;
        return false;
    }

    // Single place that mirrors this.interferenceEnabled into the DOM, so the
    // load path and the click handler can never drift apart.
    applyInterferenceToggleState() {
        const toggle = this.getCachedElement("#interference_toggle");
        if (toggle) toggle.classList.toggle("active", this.interferenceEnabled);

        const statusText = this.getCachedElement("#interferenceStatusText");
        if (statusText) {
            statusText.classList.toggle("d-none", !this.interferenceEnabled);
            statusText.classList.toggle("d-inline-flex", this.interferenceEnabled);
        }
    }

    // Helper method for event handler tracking
    addEventHandler(element, event, handler) {
        const key = `${element.constructor.name}_${event}_${Date.now()}`;
        this.eventHandlers.set(key, {element, event, handler});
        element.addEventListener(event, handler);
        return key;
    }

    // Load AUTO REFRESH state from localStorage
    loadAutoRefreshState() {
        try {
            const saved = localStorage.getItem('wifiInterference_autoRefresh');
            return saved === 'true';
        } catch (error) {
            console.warn('Failed to load auto refresh state:', error);
            return false; // Default to disabled
        }
    }

    // Save AUTO REFRESH state to localStorage
    saveAutoRefreshState(state) {
        try {
            localStorage.setItem('wifiInterference_autoRefresh', state.toString());
        } catch (error) {
            console.warn('Failed to save auto refresh state:', error);
        }
    }

    // Cache commonly used DOM elements
    cacheDOMElements() {
        if (!this.element) return;

        const selectors = [
            '#wifi_inter_chart',
            '#inband_chart',
            '#band_change',
            '#range_options_btn',
            '#range_options_popup',
            '#popup_close',
            '#interference_toggle',
            '#auto_refresh_toggle',
            '.channel_plan_title',
            '.channel_plan_freq',
            '.channel_title_band',
            '.timeline'
        ];

        // Optimized caching using for-of loop for better performance
        for (const selector of selectors) {
            this.getCachedElement(selector);
        }
    }

    // Initialize band data
    initializeBandData() {
        const wlBandSeqData = system.wlBandSeq;
        const order = ['2g', '2g1', '5g', '5g1', '5g2', '6g', '6g1', '6g2'];
        const origSupportedBand = order.filter(key => wlBandSeqData.hasOwnProperty(key));
        const supportedBand = [];
        for (const band of origSupportedBand) {
            // wlUnit keeps the radio index behind this entry, which orders the
            // radios of one frequency class when resolving per-radio diagnostic
            // data — see getWifiDetectBandKey().
            const wlUnit = wlBandSeqData[band].wlUnit;
            if (band.startsWith('5g') && origSupportedBand.filter(b => b.startsWith('5g')).length === 1) {
                supportedBand.push({band: '5G', bandName: '5G1', channel: wlBandSeqData[band].channel, wlUnit});
            } else if (band.startsWith('5g') && origSupportedBand.filter(b => b.startsWith('5g')).length === 2) {
                supportedBand.push({
                    band: band.toUpperCase(),
                    bandName: band.toUpperCase(),
                    channel: wlBandSeqData[band].channel,
                    wlUnit
                });
            } else if (band.startsWith('6g') && origSupportedBand.filter(b => b.startsWith('6g')).length === 1) {
                supportedBand.push({band: '6G', bandName: '6G1', channel: wlBandSeqData[band].channel, wlUnit});
            } else if (band.startsWith('6g') && origSupportedBand.filter(b => b.startsWith('6g')).length === 2) {
                supportedBand.push({
                    band: band.toUpperCase(),
                    bandName: band.toUpperCase(),
                    channel: wlBandSeqData[band].channel,
                    wlUnit
                });
            } else if (band.startsWith('2g')) {
                supportedBand.push({band: '2G', bandName: '2G', channel: wlBandSeqData[band].channel, wlUnit});
            } else {
                supportedBand.push({band: band, bandName: band, channel: wlBandSeqData[band].channel, wlUnit});
            }
        }
        this.showBand = supportedBand[0].band.toUpperCase();
        this.controlChannelList = supportedBand[0].channel;
        this.supportedBand = supportedBand;
    }

    // Frequency class of a band value ('5G1' / '5G2' -> '5G'). Use it wherever
    // data is keyed by frequency instead of by radio — interference blocks keep
    // their channels under '2G' / '5G' / '6G' only, so a raw showBand such as
    // '5G2' finds nothing there.
    getBandClass(band) {
        const value = String(band || '').toUpperCase();
        if (value.startsWith('2G')) return '2G';
        if (value.startsWith('5G')) return '5G';
        if (value.startsWith('6G')) return '6G';
        return value;
    }

    // Map a showBand value ('2G' / '5G1' / '5G2' / '6G1' ...) to the band key the
    // wifi_detect db uses. The db names the first radio of a frequency class by
    // the bare class and appends an ordinal for every extra radio of the same
    // class: a dual-5G model reports "5G" for wl1 and "5G1" for wl2. Collapsing
    // showBand to the bare class made 5G-1/5G-2 (and 6G-1/6G-2) read one bucket.
    getWifiDetectBandKey(band) {
        const target = String(band || '').toUpperCase();
        const bandClass = this.getBandClass(target);
        const sameClass = (this.supportedBand || [])
            .filter(item => this.getBandClass(item.band) === bandClass)
            .sort((a, b) => (a.wlUnit ?? 0) - (b.wlUnit ?? 0));
        const index = sameClass.findIndex(item => String(item.band).toUpperCase() === target);
        return index > 0 ? `${bandClass}${index}` : bandClass;
    }

    // Extract band text helper
    getBandText(band) {
        switch (band) {
            case "2G1":
            case "2G":
                return "2.4 GHz";
            case "5G":
                return "5 GHz";
            case "5G1":
                return "5 GHz-1";
            case "5G2":
                return "5 GHz-2";
            case "6G":
                return "6 GHz";
            case "6G1":
                return "6 GHz-1";
            case "6G2":
                return "6 GHz-2";
            default:
                return "";
        }
    }

    getBandMaxChannel(band) {
        const channelList = this.supportedBand.find(item => item.band.toUpperCase() === band)?.channel || [];
        const numbers = channelList.map(Number);
        return Math.max(...numbers);
    }

    // Extract band frequency text helper (optimized with caching)
    getBandFreqText(band) {
        if (!this.bandFreqCache) {
            this.bandFreqCache = new Map();
        }

        if (this.bandFreqCache.has(band)) {
            return this.bandFreqCache.get(band);
        }
        const channelList = this.supportedBand.find(item => item.band.toUpperCase() === band)?.channel || [];
        const numbers = channelList.map(Number);
        const max = Math.max(...numbers);
        const min = Math.min(...numbers);
        const minFreq = this.getChannelFrequencyRange(band, min, 20).startMHz;
        const maxFreq = this.getChannelFrequencyRange(band, max, 20).endMHz;
        const result = `${minFreq} - ${maxFreq} MHz`;

        this.bandFreqCache.set(band, result);
        return result;
    }

    getSignalWidth(signalRange) {
        const range = Math.abs(signalRange.max.value - signalRange.min.value);
        if (range === 0) return;

        signalRange.min.width = Math.abs(signalRange.min.value);
        signalRange.max.width = Math.abs(signalRange.max.value);

        const signalBar = this.element?.querySelector('.signal-bar');
        if (!signalBar) return;
        this.element.querySelector('.signal-bar').style.background = `linear-gradient(to right, 
                                                      rgba(255, 255, 0, 0) 0%,
                                                      rgba(255, 255, 0, 0) ${signalRange.min.width}%,
                                                      var(--color-chart-wifi-interference-medium-1) ${signalRange.min.width}%,
                                                      var(--color-chart-wifi-interference-medium-5) ${signalRange.max.width}%,
                                                      var(--color-chart-wifi-interference-verybad-1) ${signalRange.max.width}%,
                                                      var(--color-chart-wifi-interference-verybad-5) 100%`;
    }


    // Create DOM element
    createElement() {
        const div = document.createElement('div');
        div.classList.add('wifi-channel-panel');
        if (this.compact) {
            div.classList.add('compact');
        }

        div.innerHTML = this.getTemplate();
        this.element = div;

        // Add FAQ link event
        const lang = system.language.currentLang;
        const faqBtns = this.element.querySelectorAll('.ai-faq-btn');
        faqBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const faqKey = btn.getAttribute('data-faq');
                if (faqKey) {
                    openFaq(faqKey);
                }
            });
        })
        const openFaq = (faqKey) => {
            const faqUrl = `https://nw-dlcdnet.asus.com/support/forward.html?model=&type=${faqKey}&lang=${lang}&kw=&num=`;
            window.open(faqUrl, '_blank');
        };

        // Verify critical elements exist
        const chartCanvas = this.element.querySelector('#wifi_inter_chart');
        if (!chartCanvas) {
            console.error('Chart canvas not found in template');
            throw new Error('Chart canvas element missing from template');
        }

        // Populate band segmented picker (centered in card-header)
        const bandPicker = this.element.querySelector("#band_change");
        if (bandPicker) {
            for (const item of this.supportedBand) {
                const band = item.band.toUpperCase();
                const option = document.createElement('div');
                option.className = 'segmented_picker_option';
                if (this.showBand === band) option.classList.add('active');
                option.dataset.value = band;
                const name = document.createElement('div');
                name.className = 'block_filter_name';
                name.textContent = this.getBandText(band);
                option.appendChild(name);
                bandPicker.appendChild(option);
            }
        } else {
            console.error('Band picker element not found');
        }


        this.element.querySelectorAll('.signal-bar-pointer').forEach(pointer => {
            pointer.addEventListener('input', function (e) {
                const targetElement = e.currentTarget;
                const signal = targetElement.dataset.signal;
                if (signal === 'max') {
                    if (targetElement.value < this.signalRange.min.value) {
                        targetElement.value = this.signalRange.min.value;
                    }
                }
                if (signal === 'min') {
                    if (targetElement.value > this.signalRange.max.value) {
                        targetElement.value = this.signalRange.max.value;
                    }
                }
                this.signalRange[signal].value = Number(targetElement.value);
                this.element.querySelector(`.signal-${signal}`).innerText = `${parseInt(this.signalRange[signal].value)} %`;
                this.getSignalWidth(this.signalRange);
                this.updateChartData();

            }.bind(this));
        })
    }

    // Template generation
    getTemplate() {
        const rangeNs = `wir_${this.compact ? 'c' : 'f'}_${String(this.mac || 'x').replace(/[^a-zA-Z0-9]/g, '')}`;
        return `
            <style>
            /* START: wifi-channel-panel */
            
                .wifi-insight-card-title {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    min-width: 0;
                }
                .wifi-channel-panel {
                    container-type: inline-size;
                    container-name: wifi-insight;
                }
                .wifi-insight-card-header {
                    display: grid;
                    grid-template-columns: auto minmax(0, 1fr) auto auto;
                    align-items: center;
                    gap: 8px;
                }
                .wifi-insight-card-header > .wifi-insight-card-title {
                    justify-self: start;
                    min-width: 0;
                }
                .wifi-insight-band-slot {
                    justify-self: center;
                    max-width: 100%;
                    min-width: 0;
                    overflow: hidden;
                }
                .wifi-insight-card-header > .wifi-insight-card-header-switch {
                    justify-self: end;
                    min-width: 0;
                }
                .wifi-insight-card-header > .card-header-actions {
                    justify-self: end;
                    flex-shrink: 0;
                    z-index: 1;
                }
                .wifi-insight-card-header > .card-header-actions:empty {
                    display: none;
                }
                /* 窄卡：band 先換列（不是視窗 768） */
                @container wifi-insight (max-width: 560px) {
                    .wifi-insight-card-header {
                        grid-template-columns: minmax(0, 1fr) auto auto;
                        grid-template-areas:
                            "title switch ops"
                            "band band band";
                        row-gap: 6px;
                    }
                    .wifi-insight-card-header > .wifi-insight-card-title {
                        grid-area: title;
                    }
                    .wifi-insight-band-slot {
                        grid-area: band;
                        justify-self: center;
                        width: 100%;
                        overflow: visible;
                    }
                    .wifi-insight-card-header > .wifi-insight-card-header-switch {
                        grid-area: switch;
                    }
                    .wifi-insight-card-header > .card-header-actions {
                        grid-area: ops;
                    }
                    .wifi-insight-card-header #band_change.segmented_picker {
                        width: 100%;
                        max-width: 240px;
                    }
                    .wifi-insight-card-header #band_change .segmented_picker_option {
                        flex: 1 1 0;
                        min-width: 0;
                        padding: 0 6px;
                    }
                }
                /* compact ~265–440：title / 偵測開關 / ops 分開，避免互疊 */
                @container wifi-insight (max-width: 440px) {
                    .wifi-insight-card-header {
                        grid-template-columns: minmax(0, 1fr) auto;
                        grid-template-areas:
                            "title ops"
                            "switch switch"
                            "band band";
                    }
                    .wifi-insight-card-header > .wifi-insight-card-header-switch {
                        justify-self: start;
                        max-width: 100%;
                        flex-wrap: wrap;
                    }
                    .wifi-insight-card-header-switch > label {
                        white-space: normal;
                    }
                }

                .wifi-channel-panel .segmented_picker_label {
                    font-weight: 400;
                    font-size: 14px;
                    line-height: 16px;
                    display: flex;
                    align-items: center;
                }
                
                .wifi-channel-panel .segmented_picker {
                    display: flex;
                    flex-direction: row;
                    align-items: flex-start;
                    padding: 2px;
                    background-color: var(--wrt-segment-fill-bg);
                    border-radius: var(--wrt-segment-radius);
                    border: 1px solid var(--wrt-segment-fill-border);
                    width: 100%;
                }
                
                .wifi-channel-panel .segmented_picker_option {
                    font-size: 0.75rem;
                    height: 28px;
                    min-width: 100px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    flex: 1;
                    cursor: pointer;
                    color: var(--wrt-segment-fill-color);
                    padding: 0 12px;
                    border-radius: var(--wrt-segment-item-radius);
                    margin: 0 2px;
                    transition: all 0.2s ease;

                }
                
                .wifi-channel-panel .segmented_picker_option.active {
                    background: var(--wrt-segment-fill-active-bg);
                    color: var(--wrt-segment-fill-active-color);
                    border-radius: var(--wrt-segment-item-radius);
                    box-shadow: var(--shadow-elevation10);
                }

                /* Small-screen fallback: the segmented picker collapses into a native
                   <select> below 768px (built by buildResponsiveSelect). */
                .wifi-channel-panel .segmented_picker_select {
                    display: none;
                    width: 100%;
                    height: 32px;
                    padding: 0 10px;
                    font-size: 0.8125rem;
                    color: var(--wrt-segment-fill-active-color, var(--text-regular-color));
                    background-color: var(--wrt-segment-fill-bg);
                    border: 1px solid var(--wrt-segment-fill-border);
                    border-radius: var(--wrt-segment-radius);
                }
                @media (max-width: 767.98px) {
                    .wifi-channel-panel .segmented_picker {
                        display: none;
                    }
                    .wifi-channel-panel .segmented_picker_select {
                        display: block;
                    }
                }

                .wifi-channel-panel .card-body {
                    background-color: var(--wrt-card-content-emphasis-bg);
                    position: relative;
                }

                .wifi-channel-panel .card-body-overlay {
                    position: absolute;
                    inset: 0;
                    z-index: 10;
                    background: var(--wrt-card-content-emphasis-bg);
                    display: none;
                    align-items: center;
                    justify-content: center;
                    border-radius: inherit;
                    backdrop-filter: blur(3px);
                }

                .wifi-channel-panel .card-body-overlay-msg {
                    display: flex;
                    align-items: center;
                    gap: 10px;
                    padding: 14px 20px;
                    background: #fff3cd;
                    border: 1px solid #ffc107;
                    border-radius: var(--global-radius);
                    color: #856404;
                    max-width: 420px;
                }
                
                .wifi-channel-panel .channel_plan {
                    display: flex;
                    flex-direction: row;
                    align-items: center;
                    flex-wrap: wrap;
                    padding: 0 4px 2px;
                    gap: 6px 10px;
                    margin: 0;
                }

                .wifi-insight-plan-block {
                    display: flex;
                    flex-direction: column;
                    gap: 4px;
                }
                
                .wifi-channel-panel .channel_plan .channel_plan_title,
                .wifi-channel-panel .channel_plan .channel_bar_title,
                .wifi-channel-panel .channel_chart_title
                {
                    display: inline-flex;
                    align-items: baseline;
                    gap: 8px;
                    font-weight: 600;
                    font-size: 16px;
                    line-height: 20px;
                    letter-spacing: -0.08px;
                    vertical-align: middle;
                    text-transform: capitalize;
                }
                
                .wifi-channel-panel .channel_plan .channel_plan_freq {
                    font-weight: 500;
                    font-size: 13px;
                    line-height: 20px;
                    letter-spacing: 0px;
                    color: var(--text-secondary, var(--text-secondary-color));
                }
                
                .wifi-channel-panel .timeline {
                    position: relative;
                    overflow-y: auto;
                    min-height: 300px;
                    max-height: 100%;
                    -webkit-overflow-scrolling: touch;
                    padding-left: 20px;
                }
                
                .wifi-channel-panel .timeline .dfs{
                    border: 1px solid var(--wrt-card-surface-1-border);
                    background-color: var(--wrt-card-surface-1-bg);
                    width: fit-content;
                    padding: 5px 10px;
                    border-radius: var(--wrt-card-radius);
                }
                
                .wifi-channel-panel .timeline .info{
                    border: 1px solid var(--wrt-badge-info-border);
                    background-color: var(--wrt-badge-info-bg);
                    width: fit-content;
                    padding: 5px 10px;
                    border-radius: var(--wrt-card-radius);
                }
                
                .wifi-channel-panel .entry {
                    position: relative;
                    margin-bottom: 16px;
                    border-radius: var(--wrt-card-radius);
                    padding: 12px 16px;
                    background: var(--wrt-card-surface-1-bg);
                    border: 1px solid var(--wrt-card-surface-1-border);
                    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
                    transition: all 0.2s ease;
                }
                
                .wifi-channel-panel .entry.now {
                    background: var(--surface-active);
                    border: 1px solid var(--wrt-badge-primary-border);
                }
                
                .wifi-channel-panel .entry.now .time {
                    color: var(--wrt-card-text-color);
                }
                
                .wifi-channel-panel .entry::before {
                    content: '';
                    position: absolute;
                    left: -16px;
                    top: 50%;
                    transform: translateY(-50%);
                    width: 12px;
                    height: 12px;
                    background-color: #888;
                    border-radius: 50%;
                    border: 3px solid white;
                    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.1);
                    z-index: 2;
                }
                
                .wifi-channel-panel .entry.now::before {
                    background-color: #00c853; /* 綠色 */
                    box-shadow: 0 0 0 1px rgba(0, 200, 83, 0.3), 0 0 8px rgba(0, 200, 83, 0.4);
                }
                
                .wifi-channel-panel .entry::after {
                    content: "";
                    width: 2px;
                    height: 150%;
                    background: #CCC;
                    position: absolute;
                    top: 50%;
                    left: -11px;
                    z-index: -1;
                }
                
                .wifi-channel-panel .time {
                    display: flex;
                    align-items: center;
                    gap: 5px;
                    font-weight: 400;
                    color: gray;
                }
                
                .wifi-channel-panel .time .now-text {
                    position: absolute;
                    top: 8px;
                    right: 12px;
                    background: var(--wrt-badge-success-bg);
                    color: var(--wrt-badge-success-color);
                    border: 1px solid var(--wrt-badge-success-border);
                    padding: 4px 8px;
                    border-radius: var(--wrt-badge-radius);
                    font-size: 12px;
                    font-weight: 500;
                }
                
                .wifi-channel-panel .channel {
                    margin: 3px 0;
                    font-size: 14px;
                    font-weight: 500;
                }
                
                .wifi-channel-panel .tag {
                    display: inline-block;
                    margin-top: 4px;
                    padding: 2px 6px;
                    background-color: var(--wrt-card-surface-1-bg);
                    border-radius: 4px;
                    font-size: 0.8em;
                }
                
                .wifi-channel-panel i.arrow_icon {
                    display: block;
                    --arrow-icon: url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgZmlsbD0ibm9uZSIgdmlld0JveD0iMCAwIDI0IDI0Ij48ZyBpZD0iR3JvdXAiPjxnIGlkPSJOYXZpZ2F0aW9uIC8gYXJyb3dfZm9yd2FyZCI+PGcgaWQ9Ikdyb3VwIDM0NzMiPjxwYXRoIGlkPSJWZWN0b3JfX19fXzBfMF9CT1BCRENETUFFIiBzdHJva2U9ImJsYWNrIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS4yIiBkPSJNNSAxMkgxOCIvPjxwYXRoIGlkPSJWZWN0b3JfX19fXzBfMV9TUE9UT1lLTFJZIiBzdHJva2U9ImJsYWNrIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS4yIiBkPSJNMTkgMTEuODU5MkwxMi4xNjg0IDE4LjcxODYiLz48cGF0aCBpZD0iVmVjdG9yX19fX18wXzJfVEVUSFVQSkhGQyIgc3Ryb2tlPSJibGFjayIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIiBzdHJva2Utd2lkdGg9IjEuMiIgZD0iTTE5IDExLjg1OTRMMTIuMTY4NCA1Ii8+PC9nPjwvZz48L2c+PC9zdmc+");
                    mask-image: var(--arrow-icon);
                    -webkit-mask-image: var(--arrow-icon);
                    width: 24px;
                    height: 24px;
                    background-color: var(--brand-primary);
                }
                
                @media (max-width: 992px) {
                    .wifi-channel-panel .timeline {
                        display: inline-flex;
                        border: none;
                        border-left: none;
                        overflow-x: auto;
                        overflow-y: hidden;
                        white-space: nowrap;
                        height: auto;
                        max-height: none;
                        min-height: auto;
                        margin-left: 0;
                        padding-left: 0;
                        width: 100%;
                        -webkit-overflow-scrolling: touch;
                        gap: 12px;
                    }

                    .wifi-channel-panel .entry {
                        width: 180px;
                        min-width: 180px;
                        flex-shrink: 0;
                        margin-right: 0;
                        margin-bottom: 0;
                        border: 1px solid rgba(0, 0, 0, 0.12);
                    }

                    .wifi-channel-panel .entry::before {
                        display: none;
                    }
                    
                    .wifi-channel-panel .entry::after {
                        display: none;
                    }
                }
            
                .wifi-channel-panel .card > .card-header {
                    z-index: 3;
                }
                .wifi-channel-panel .range-options-container {
                    position: relative;
                    display: inline-block;
                    z-index: 4;
                }
                .wifi-channel-panel .range-options-btn {
                    display: flex;
                    width: 32px;
                    height: 32px;
                    justify-content: center;
                    align-items: center;
                    background: var(--wrt-btn-default-bg);
                    border: 1px solid var(--wrt-btn-default-border);
                    border-radius: 50%;
                    cursor: pointer;
                    font-size: 16px;
                    color: var(--wrt-btn-default-color);
                    transition: all 0.2s ease;
                }
                .wifi-channel-panel .range-options-btn:hover {
                    background: var(--wrt-btn-default-hover-bg);
                    border-color: var(--wrt-btn-default-hover-border);
                }
                .wifi-channel-panel .more-icon {
                    font-weight: bold;
                    font-size: 18px;
                }
                .wifi-channel-panel .range-options-popup {
                    position: absolute;
                    top: 100%;
                    right: 0;
                    isolation: isolate;
                    background: var(--surface-panel, var(--wrt-modal-bg));
                    border: 1px solid var(--wrt-modal-border);
                    border-radius: var(--wrt-modal-border-radius);
                    min-width: 300px;
                    box-shadow: var(--shadow-elevation10);
                    z-index: 20;
                    margin-top: 4px;
                }
                .wifi-channel-panel .popup-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    padding: 12px 16px;
                    border-bottom: 1px solid var(--wrt-modal-border);
                    font-weight: 600;
                    background: var(--wrt-modal-bg);
                    border-radius: 8px 8px 0 0;
                }
                .wifi-channel-panel .popup-close {
                    background: none;
                    border: none;
                    font-size: 20px;
                    cursor: pointer;
                    color: var(--wrt-modal-color);
                    padding: 0;
                    width: 24px;
                    height: 24px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                }
                .wifi-channel-panel .popup-close:hover {
                    color: var(--wrt-card-text-color);
                }
                .wifi-channel-panel .popup-body {
                    padding: 16px;
                }
                .wifi-channel-panel .option-group {
                    margin-bottom: 20px;
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                }
                .wifi-channel-panel .option-group:last-child {
                    margin-bottom: 0;
                }
                .wifi-channel-panel .option-group label {
                    margin-bottom: 0;
                    font-weight: 500;
                    color: var(--wrt-card-text-color);
                }
                .wifi-channel-panel .option-group i.icon-time {
                    display: block;
                    --svg-icon: url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgZmlsbD0ibm9uZSIgdmlld0JveD0iMCAwIDI0IDI0Ij48ZyBpZD0iR3JvdXAiPjxnIGlkPSJIdWdlLWljb24vdGltZSBhbmQgZGF0ZS9vdXRsaW5lL3RpbWUtZmFzdCI+PHBhdGggaWQ9IlJlY3RhbmdsZSA0MzdfX19fXzBfMF9aQ1ZTUEJETlJKIiBzdHJva2U9IiMyODMwM0YiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLXdpZHRoPSIxLjUiIGQ9Ik0yMiAxMFY2QzIyIDMuNzkwODYgMjAuMjA5MSAyIDE4IDJINkMzLjc5MDg2IDIgMiAzLjc5MDg2IDIgNlYxOEMyIDIwLjIwOTEgMy43OTA4NiAyMiA2IDIySDIyIi8+PHBhdGggaWQ9IlZlY3RvciAxMTcxX19fX18wXzFfQ0JFWE9FU1RDTiIgc3Ryb2tlPSIjMjgzMDNGIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41IiBkPSJNMTIgNlYxMC41TTEwLjUgMTMuNUw5IDE1Ii8+PHBhdGggaWQ9IkVsbGlwc2UgNDYwX19fX18wXzJfRFdGT0JVV1BIWSIgc3Ryb2tlPSIjMjgzMDNGIiBzdHJva2Utd2lkdGg9IjEuNSIgZD0iTTEzLjUgMTJDMTMuNSAxMi44Mjg0IDEyLjgyODQgMTMuNSAxMiAxMy41QzExLjE3MTYgMTMuNSAxMC41IDEyLjgyODQgMTAuNSAxMkMxMC41IDExLjE3MTYgMTEuMTcxNiAxMC41IDEyIDEwLjVDMTIuODI4NCAxMC41IDEzLjUgMTEuMTcxNiAxMy41IDEyWiIvPjxwYXRoIGlkPSJWZWN0b3IgMTE2MF9fX19fMF8zX1lFR1FQWEdRTFciIHN0cm9rZT0iIzI4MzAzRiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIiBzdHJva2Utd2lkdGg9IjEuNSIgZD0iTTE2IDE4SDIyIi8+PHBhdGggaWQ9IlZlY3RvciAxMTYxX19fX18wXzRfSUFDQ05RSEJRQiIgc3Ryb2tlPSIjMjgzMDNGIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMS41IiBkPSJNMTggMTRMMjIgMTQiLz48L2c+PC9nPjwvc3ZnPg==');
                    mask-image: var(--svg-icon);
                    -webkit-mask-image: var(--svg-icon);
                    width: 24px;
                    height: 24px;
                    background-color: var(--brand-primary);
                }
                
                /* 色／對比吃 CDUI wrt-badge solid success；動態維持掃光（非 spinner） */
                .wifi-channel-panel .interference-status-text {
                    position: relative;
                    align-items: center;
                    white-space: nowrap;
                    flex: 0 1 auto;
                    min-width: 0;
                    overflow: hidden;
                    font-weight: 500;
                }
                .wifi-channel-panel .interference-status-text::before {
                    content: '';
                    position: absolute;
                    inset: 0;
                    left: -100%;
                    width: 100%;
                    pointer-events: none;
                    z-index: 1;
                    background: linear-gradient(90deg, transparent, rgba(var(--white-rgb, 255, 255, 255), 0.6), transparent);
                    animation: interferenceShine 2s ease-in-out infinite;
                }
                [data-asuswrt-color="dark"] .wifi-channel-panel .interference-status-text::before {
                    background: linear-gradient(90deg, transparent, rgba(var(--white-rgb, 255, 255, 255), 0.28), transparent);
                }
                @keyframes interferenceShine {
                    0% { left: -100%; }
                    100% { left: 100%; }
                }                
                .interference-status-verygood {
                    width: 8px;
                    height: 8px;
                    border-radius: 2px;
                    border: 1px solid var(--neutral-60);
                    background: var(--color-chart-wifi-interference-verygood);
                }
                .interference-status-good {
                    width: 8px;
                    height: 8px;
                    border-radius: 2px;
                    background: var(--color-chart-wifi-interference-good);
                }
                .interference-status-medium {
                    width: 8px;
                    height: 8px;
                    border-radius: 2px;
                    border: 1px solid var(--neutral-60);
                    background: var(--color-chart-wifi-interference-medium-1);
                }
                .interference-status-bad {
                    width: 8px;
                    height: 8px;
                    border-radius: 2px;
                    background: var(--color-chart-wifi-interference-bad);
                }
                .interference-status-verybad {
                    width: 8px;
                    height: 8px;
                    border-radius: 2px;
                    border: 1px solid var(--neutral-60);
                    background: var(--color-chart-wifi-interference-verybad-1);
                }
                
                .channel_scan_none {
                    width: 20px;
                    height: 12px;
                    background: rgba(220, 220, 220, 0.5);
                    border: 1px solid var(--neutral-40);
                    border-radius: 4px;
                }
                
                .range-form {
                    min-width: 200px;
                    width: 100%;
                }
                
                .signal-bar {
                    position: relative;
                    width: 100%;
                    height: 8px;
                    border-radius: 8px;
                    border: 1px solid var(--wrt-divider-color);
                    margin: 4px 0;
                }
                
                .signal-bar-point {
                    position: absolute;
                    top: 50%;
                    transform: translate(-50%, -50%);
                    transition: left 0.4s;
                    box-sizing: border-box;
                    appearance: none;
                    cursor: pointer;
                    pointer-events: auto;
                    border: 2px solid rgb(255, 255, 255);
                    border-radius: 8px;
                    box-shadow: rgba(33, 35, 39, 0.08) 0px 8px 24px 0px, rgba(33, 35, 39, 0.08) 0px 0px 1px 0px;
                    width: 10px;
                    height: 10px;
                    background-color: rgb(46, 163, 80);
                }
                
                input[type="range" i] {
                    cursor: default;
                    color: light-dark(rgb(16, 16, 16), rgb(255, 255, 255));
                    padding: initial;
                    border: initial;
                }
                
                .signal-bar-pointer {
                    position: absolute;
                    appearance: none;
                    width: 100%;
                    height: 100%;
                    outline: none;
                    pointer-events: none;
                    background: transparent;
                }
                
                .signal-bar-pointer::-webkit-slider-thumb {
                    pointer-events: auto;
                    -webkit-appearance: none;
                    appearance: none;
                    width: 8px;
                    height: 14px;
                    background: #ff5733; /* 指標顏色 */
                    border: 1px solid #ffffff; /* 指標邊框 */
                    border-radius: 8px;
                    cursor: pointer;
                }
                
                .signal-bar-pointer[data-signal="max"]::-webkit-slider-thumb {
                    background: rgb(192, 46, 50);
                }
                
                .signal-bar-pointer[data-signal="min"]::-webkit-slider-thumb {
                    background: var(--color-chart-wifi-interference-medium-5);
                }
                
                .legend-btn {
                    color: var(--wrt-btn-accent-neutral-color);
                    display: flex;
                    height: 32px;
                    padding: 6px 16px;
                    justify-content: center;
                    align-items: center;
                    gap: 8px;
                    border-radius: 2px;
                    background: var(--wrt-btn-emphasis-bg);
                    border: 1px solid var(--wrt-btn-accent-neutral-border);
                    cursor: pointer;
                    user-select: none;
                    min-width: 100px;
                }
                
                .legend-btn:hover {
                    background-color: var(--wrt-btn-accent-neutral-hover-bg);
                }
                
                .legend-btn > *{
                    pointer-events: none;
                }
                
                .legend-btn.active {
                    color: var(--wrt-btn-accent-neutral-color);
                    border: 1px solid var(--wrt-btn-accent-neutral-border);
                    background: var(--wrt-btn-accent-neutral-bg);
                }
                
                .legend-btn.active:hover {
                    background-color: var(--wrt-btn-accent-neutral-hover-bg);
                }
                
                .legend-btn.active::before {
                    content: "";
                    display: inline-block;
                    width: 16px;
                    height: 16px;
                    background-color: var(--text-primary);
                    -webkit-mask: var(--ic-check-stroke) no-repeat center;
                            mask: var(--ic-check-stroke) no-repeat center;
                    -webkit-mask-size: contain;
                            mask-size: contain;
                }

                .ai-faq-btn {
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    padding: 0;
                    border: 0;
                    background: transparent;
                    color: inherit;
                }

                /* START: compact variant (dashboard small card) */
                .wifi-channel-panel.compact .card-body > .row > [class*="col-"],
                .wifi-channel-panel.compact .card-body .wrt-card-m3__hero-surface > .row > [class*="col-"] {
                    width: 100%;
                    flex: 0 0 100%;
                    max-width: 100%;
                }
                .wifi-channel-panel.compact .wrt-card-m3__hero-surface {
                    min-width: 0;
                    overflow: visible;
                }
                /* Reuse the horizontal-scroll timeline styling regardless of viewport width */
                .wifi-channel-panel.compact .timeline {
                    display: inline-flex;
                    border: none;
                    overflow-x: auto;
                    overflow-y: hidden;
                    white-space: nowrap;
                    height: auto;
                    max-height: none;
                    min-height: auto;
                    margin-left: 0;
                    padding-left: 0;
                    width: 100%;
                    -webkit-overflow-scrolling: touch;
                    gap: 12px;
                }
                .wifi-channel-panel.compact .timeline {
                    padding: 0;
                    gap: 8px;
                    margin-top: 0;
                }
                .wifi-channel-panel.compact .timeline .entry {
                    width: 132px;
                    min-width: 132px;
                    flex-shrink: 0;
                    margin-right: 0;
                    margin-bottom: 0;
                    padding: 10px 12px;
                    border: 1px solid var(--wrt-card-surface-1-border);
                }
                /* The current ("現在") entry carries an extra corner badge over the
                   timestamp, so give it more room; past entries stay compact. */
                .wifi-channel-panel.compact .timeline .entry.now {
                    width: 176px;
                    min-width: 176px;
                }
                .wifi-channel-panel.compact .timeline .time {
                    font-size: 11px;
                }
                .wifi-channel-panel.compact .timeline .channel {
                    font-size: 12px;
                }
                .wifi-channel-panel.compact .timeline .now-text {
                    font-size: 10px;
                    padding: 2px 6px;
                    top: 6px;
                    right: 8px;
                }
                .wifi-channel-panel.compact .timeline .entry::before,
                .wifi-channel-panel.compact .timeline .entry::after {
                    display: none;
                }
                /* Tidy the band/frequency line above the timeline */
                .wifi-channel-panel.compact .channel_plan {
                    padding: 0 4px 2px;
                    gap: 6px 10px;
                    align-items: center;
                    flex-wrap: wrap;
                }
                .wifi-channel-panel.compact .channel_plan .channel_plan_freq {
                    font-size: 12px;
                    line-height: 1.3;
                }
                .wifi-channel-panel.compact .channel_chart_title {
                    font-size: 15px;
                }
                /* Keep the spectrum / channel-in-use section in the DOM (so genChart()
                   finds all element IDs and Chart.js renders without a 0-size error),
                   but move it off-screen — it lives in the full-screen modal instead. */
                .wifi-channel-panel.compact .wifi-spectrum-offscreen {
                    position: absolute;
                    left: -99999px;
                    top: 0;
                    width: 900px;
                    height: 400px;
                    visibility: hidden;
                    pointer-events: none;
                }
                .wifi-channel-panel.compact #inband_legend {
                    display: none !important;
                }
                .wifi-insight-ops.card-footer,
                .wifi-insight-ops {
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: 8px 12px;
                    padding: 8px 12px;
                    background: transparent;
                    border-top: 1px solid var(--wrt-divider-color, var(--wrt-card-cap-border, rgba(255,255,255,.08)));
                    border-bottom: 0;
                }
                /* 偵測干擾：header 右側（字樣＋開關），expand 左邊 */
                .wifi-insight-card-header-switch {
                    display: inline-flex;
                    align-items: center;
                    gap: 8px;
                    margin: 0;
                }
                .wifi-insight-card-header-switch > label {
                    margin: 0;
                    font-size: 0.8125rem;
                    font-weight: 600;
                    color: var(--text-primary, var(--wrt-card-text-color));
                    white-space: nowrap;
                }
                /* 頻段：header 置中 segmented，不滿寬 */
                .wifi-channel-panel .card-header #band_change.segmented_picker {
                    display: inline-flex;
                    width: fit-content;
                    max-width: 100%;
                    box-sizing: border-box;
                }
                .wifi-channel-panel .card-header #band_change .segmented_picker_option {
                    flex: 0 1 auto;
                    min-width: 0;
                    height: 28px;
                    padding: 0 8px;
                }
                .wifi-channel-panel .card-header #band_change.segmented_picker + .segmented_picker_select,
                .wifi-insight-band-slot > .segmented_picker_select {
                    width: auto;
                    min-width: 88px;
                    height: 28px;
                    font-size: 0.75rem;
                }
                @media (max-width: 767.98px) {
                    .wifi-channel-panel .card-header #band_change.segmented_picker {
                        display: none;
                    }
                }
                @container wifi-insight (max-width: 560px) {
                    .wifi-insight-card-header.card-header #band_change.segmented_picker {
                        width: 100%;
                        max-width: 240px;
                    }
                    .wifi-insight-card-header.card-header #band_change .segmented_picker_option {
                        flex: 1 1 0;
                        min-width: 0;
                        padding: 0 6px;
                    }
                }
                /* footer：只留自動更新 */
                .wifi-insight-time-ops {
                    display: inline-flex;
                    align-items: center;
                    gap: 10px;
                    min-width: 0;
                }
                .wifi-insight-chart-head {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    flex-wrap: wrap;
                }
                .wifi-insight-chart-head-start {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    min-width: 0;
                    flex: 1 1 auto;
                }
                .wifi-insight-range-slot {
                    flex: 0 0 auto;
                    min-width: 0;
                }
                .wifi-insight-scene-toggle {
                    display: inline-flex;
                    align-items: center;
                    gap: 8px;
                }
                .wifi-insight-scene-toggle > label {
                    margin: 0;
                    font-size: var(--font-size-12, 12px);
                    color: var(--text-secondary, var(--wrt-card-text-color));
                    white-space: nowrap;
                }
                .wifi-channel-panel.compact .wifi-compact-footer,
                .wifi-channel-panel.compact .wifi-insight-ops {
                    display: none;
                }
                /* 跟 dashboard.html 的 .aura-rgb-expand-btn 同一套「純圖示按鈕」樣式 */
                .wifi-channel-panel .wifi-expand-btn {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    background: transparent;
                    border: 0;
                    padding: 0;
                    color: var(--text-regular-color);
                    cursor: pointer;
                }
                .wifi-channel-panel .wifi-expand-btn [role="icon"],
                .wifi-channel-panel .wifi-expand-btn .wrt-icon {
                    background-color: currentColor;
                }
                /* END: compact variant */

                /* Expanded modal: the panel's card-header is lifted into the modal
                   header. Neutralise the card chrome so it reads as one header row. */
                .wifi-modal-header {
                    align-items: center;
                    gap: 8px;
                }
                .wifi-modal-header .wifi-modal-cardheader {
                    flex: 1 1 auto;
                    min-width: 0;
                    border: 0;
                    padding: 0;
                    margin: 0;
                    background: transparent;
                }
            </style>
            <div class="card h-100 wrt-card-m3">
                <div class="card-header wrt-card-m3__header wifi-insight-card-header">
                    <div class="wifi-insight-card-title">WiFi Insight<button type="button" class="ai-faq-btn" data-faq="AI_FAQ_WiFiInsight" aria-label="Help"><span class="wrt-icon icon icon-help-hexagon icon-size-18" aria-hidden="true"></span></button>
                    </div>
                    <div class="wifi-insight-band-slot">
                        <div id="band_change" class="segmented_picker" aria-label="Band"></div>
                    </div>
                    <div class="wifi-insight-card-header-switch ${!this.airiq_support && !this.ciscan_monitor_support ? 'd-none' : ''}">
                        <label><#Wifi_Detect_Interference#></label>
                        <div id="interference_toggle" role="button" tabindex="0" class="toggle-button with-text ${this.interferenceEnabled ? 'active' : ''}" aria-label="<#Wifi_Detect_Interference#>">
                            <div class="toggle-button-handle"></div>
                        </div>
                    </div>
                    <div class="d-flex align-items-center gap-2 card-header-actions">
                        ${this.compact ? `
                        <button type="button" class="wifi-expand-btn" id="wifi_expand_btn" title="<#Dashboard_Expand#>" data-bs-toggle="tooltip" data-bs-placement="top">
                            <span class="wrt-icon icon-size-18 icon-expand" aria-hidden="true"></span>
                        </button>` : ``}
                    </div>
                </div>
                <div class="card-body">
                    <div id="router-time-warning" class="card-body-overlay">
                        <div class="card-body-overlay-msg">
                            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" fill="currentColor" viewBox="0 0 16 16" style="flex-shrink:0"><path d="M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14m0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16"/><path d="M7.002 11a1 1 0 1 1 2 0 1 1 0 0 1-2 0M7.1 4.995a.905.905 0 1 1 1.8 0l-.35 3.507a.552.552 0 0 1-1.1 0z"/></svg>
                            <span>The router time differs from your device time by more than 6 hours. Please update the router time.</span>
                        </div>
                    </div>
                    <div class="wrt-card-m3__hero-surface">
                    <div class="row">
                        <div class="col-12 col-lg-3">
                            <div class="wifi-insight-plan-block">
                            <div class="channel_plan">
                                <div class="channel_bar_title channel_plan_title">
                                    <span class="channel_title_band">${this.getBandText(this.showBand)}</span>
                                    <span class="channel_plan_freq">${this.getBandFreqText(this.showBand)}</span>
                                </div>
                            </div>
                            <div class="timeline">
                            </div>
                            </div>
                        </div>
                        <div class="col-12 col-lg-9">
                            <div class="row">
                                <div class="col-12 px-3 py-2 wifi-insight-chart-head">
                                    <div class="wifi-insight-chart-head-start">
                                    <div class="channel_chart_title">
                                        <span class="channel_title_band">${this.getBandText(this.showBand)}</span>
                                        <span class="channel_title_label"><#Wifi_in_ch_Interference#></span>
                                    </div>
                                    <div id="interferenceStatusText" class="wrt-badge interference-status-text d-none ${!this.airiq_support && !this.ciscan_monitor_support ? 'd-none' : ''}" data-variant="solid" data-tone="success" data-shape="pill" data-usage="status" role="status" aria-live="polite">
                                        Interference detecting...
                                    </div>
                                    </div>
                                    <div class="wifi-insight-range-slot">
                                        <div id="range_change" class="btn-group btn-group-sm btn-group-segmented btn-group-segmented--tonal" role="group" aria-label="Time Range">
                                            <input type="radio" class="btn-check" name="${rangeNs}" id="${rangeNs}_10m" value="10m" autocomplete="off">
                                            <label class="btn btn-surface" for="${rangeNs}_10m">10m</label>
                                            <input type="radio" class="btn-check" name="${rangeNs}" id="${rangeNs}_1H" value="1H" autocomplete="off" checked>
                                            <label class="btn btn-surface" for="${rangeNs}_1H">1H</label>
                                            <input type="radio" class="btn-check" name="${rangeNs}" id="${rangeNs}_12H" value="12H" autocomplete="off">
                                            <label class="btn btn-surface" for="${rangeNs}_12H">12H</label>
                                            <input type="radio" class="btn-check" name="${rangeNs}" id="${rangeNs}_1D" value="1D" autocomplete="off">
                                            <label class="btn btn-surface" for="${rangeNs}_1D">1D</label>
                                        </div>
                                    </div>
                                </div>
                                <div class="w-100 d-flex gap-2 align-items-center justify-content-center justify-content-lg-end px-3" id="inband_legend">
                                    </div>
                                <div style="height: 200px;">
                                    <canvas id="inband_chart"></canvas>
                                </div>
                                <div class="w-100 ${this.compact ? 'wifi-spectrum-offscreen' : ''}">
                                <div class="col-12 px-3 py-2">
                                    <div id="bar-chart-title" class="channel_chart_title">
                                        <span class="channel_title_band">${this.getBandText(this.showBand)}</span>
                                        <span class="channel_title_label">${!this.airiq_support && !this.ciscan_monitor_support ? `<#Channel_In_Use#>` : `<#Wifi_specscan_Interference#>`}</span>
                                    </div>
                                </div>
                                <div class="col-12 px-3">
                                    <div class="row">
                                        <div class="col-12 col-xxl-4 d-flex align-items-center mb-1">
                                            <div class="d-flex gap-2 align-items-center w-100 ${!this.airiq_support && !this.ciscan_monitor_support ? `d-none` : ``}" id="interference_info">
                                                <span class="h-100"><#Wifi_Interference#></span>
                                                <div class="d-flex align-items-center" style="width: inherit">
                                                    <div class="range-form">
                                                        <div class="signal-bar" style="background: linear-gradient(to right, 
                                                              rgba(255, 255, 0, 0) 0%,
                                                              rgba(255, 255, 0, 0) 29%,
                                                              var(--color-chart-wifi-interference-medium-1) 30%,
                                                              var(--color-chart-wifi-interference-medium-5) 69%,
                                                              var(--color-chart-wifi-interference-verybad-1) 70%,
                                                              var(--color-chart-wifi-interference-verybad-5) 100%);">
                                                            <input class="signal-bar-pointer" type="range" data-signal="min" min="1" max="99" step="1" value="30">
                                                            <input class="signal-bar-pointer" type="range" data-signal="max" min="1" max="99" step="1" value="70">
                                                        </div>
                                                        <div class="d-flex justify-content-between signal-info">
                                                            <span class="signal-zero">0%</span>
                                                            <span class="signal-min">30%</span>
                                                            <span class="signal-max">70%</span>
                                                            <span class="signal-hundred">100%</span>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                        <div class="col-12 col-xxl-8 d-flex align-items-center justify-content-center justify-content-lg-end gap-2 mb-1" id="interference_legend">
                                        </div>
                                    </div>
                                </div>
                                <div style="height: 400px;">
                                    <canvas id="wifi_inter_chart"></canvas>
                                </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    </div>
                </div>
                ${this.compact ? `` : `
                <div class="card-footer wifi-insight-ops">
                    <div class="wifi-insight-time-ops">
                        <div class="wifi-insight-scene-toggle">
                            <label><#Wifi_Auto_Refresh#></label>
                            <div id="auto_refresh_toggle" role="button" tabindex="0" class="toggle-button with-text">
                                <div class="toggle-button-handle"></div>
                            </div>
                        </div>
                    </div>
                </div>`}
            </div>
        `;
    }

    syncBandScopedTitles() {
        const bandText = this.getBandText(this.showBand);
        const freqText = this.getBandFreqText(this.showBand);
        this.element?.querySelectorAll(".channel_title_band").forEach((el) => {
            el.textContent = bandText;
        });
        const freqElement = this.getCachedElement(".channel_plan_freq")
            || this.element?.querySelector(".channel_plan_freq");
        if (freqElement) freqElement.textContent = freqText;
    }

    // Setup event handlers
    // Build a native <select> mirror of a segmented_picker for the small-screen
    // (<768px) layout. Reuses the existing option click handlers so there is no
    // duplicated selection logic — changing the select just clicks the matching option.
    buildResponsiveSelect(picker) {
        if (!picker || !picker.parentElement) return null;
        if (picker.parentElement.querySelector('.segmented_picker_select')) return null;

        const select = document.createElement('select');
        select.className = 'segmented_picker_select';
        picker.querySelectorAll('.segmented_picker_option').forEach((opt) => {
            const o = document.createElement('option');
            o.value = opt.dataset.value;
            const nameEl = opt.querySelector('.block_filter_name');
            o.textContent = nameEl ? nameEl.textContent : opt.textContent.trim();
            if (opt.classList.contains('active')) o.selected = true;
            select.appendChild(o);
        });

        // select -> segmented: click the matching option (runs the real handler).
        this.addEventHandler(select, 'change', () => {
            const target = picker.querySelector(`.segmented_picker_option[data-value="${select.value}"]`);
            if (target) target.click();
        });
        // segmented -> select: keep the select in sync when an option is chosen directly.
        this.addEventHandler(picker, 'click', (e) => {
            const opt = e.target.closest('.segmented_picker_option');
            if (opt && opt.dataset.value != null) select.value = opt.dataset.value;
        });

        picker.insertAdjacentElement('afterend', select);
        return select;
    }

    setupEventHandlers() {
        // Band change event handlers
        const bandPicker = this.element.querySelector("#band_change");
        const bandOptions = this.element.querySelectorAll("#band_change .segmented_picker_option");
        for (const item of bandOptions) {
            this.addEventHandler(item, 'click', () => {
                for (const option of bandOptions) {
                    option.classList.remove('active');
                }
                item.classList.add('active');
                this.showBand = item.dataset.value;
                this.syncBandScopedTitles();
                this.reGenChart();
            });
        }
        this.buildResponsiveSelect(bandPicker);

        // Range options popup handlers
        const rangeOptionsBtn = this.getCachedElement("#range_options_btn");
        const rangeOptionsPopup = this.getCachedElement("#range_options_popup");
        const popupClose = this.getCachedElement("#popup_close");

        if (rangeOptionsBtn) {
            this.addEventHandler(rangeOptionsBtn, 'click', (e) => {
                e.stopPropagation();
                if (rangeOptionsPopup) {
                    rangeOptionsPopup.style.display = rangeOptionsPopup.style.display === 'none' ? 'block' : 'none';
                }
            });
        }

        if (popupClose) {
            this.addEventHandler(popupClose, 'click', () => {
                if (rangeOptionsPopup) {
                    rangeOptionsPopup.style.display = 'none';
                }
            });
        }

        // Close popup when clicking outside
        this.addEventHandler(document, 'click', (e) => {
            if (rangeOptionsPopup && !rangeOptionsPopup.contains(e.target) && !rangeOptionsBtn?.contains(e.target)) {
                rangeOptionsPopup.style.display = 'none';
            }
        });

        // Range change: CDUI button-group segmented tonal
        const rangeInputs = this.element.querySelectorAll("#range_change .btn-check");
        for (const input of rangeInputs) {
            this.addEventHandler(input, 'change', () => {
                if (!input.checked) return;
                this.currentTimeRange = input.value;
                this.updateTimeRange(input.value);
                this.reGenChart();
            });
        }

        // Interference detection toggle handler
        const interferenceToggle = this.getCachedElement("#interference_toggle");
        if (interferenceToggle) {
            this.addEventHandler(interferenceToggle, 'click', () => {
                this.interferenceEnabled = !this.interferenceEnabled;
                this.applyInterferenceToggleState();
                // Both flags are written so the stored state stays consistent
                // regardless of which one resolveInterferenceEnabled() reads.
                httpApi.nvramSet({
                    "airiq_enable": this.interferenceEnabled ? "1" : "0",
                    "ciscan_enable": this.interferenceEnabled ? "1" : "0",
                    "action_mode": "apply",
                });
                // Push the new state to the other live instance (compact card
                // <-> expanded modal) so it doesn't wait for its own next
                // nvram fetch to catch up — see the `instances` registry note.
                for (const other of WiFiInterferenceChart.instances) {
                    if (other === this) continue;
                    other.interferenceEnabled = this.interferenceEnabled;
                    other.applyInterferenceToggleState();
                }
            });
        }

        // Auto refresh toggle handler
        const autoRefreshToggle = this.getCachedElement("#auto_refresh_toggle");
        if (autoRefreshToggle) {
            // Set initial state from loaded preference
            if (this.autoRefresh) {
                autoRefreshToggle.classList.add("active");
            }

            this.addEventHandler(autoRefreshToggle, 'click', (e) => {
                e.target.classList.toggle("active");
                this.autoRefresh = e.target.classList.contains("active");

                // Save state to localStorage
                this.saveAutoRefreshState(this.autoRefresh);

                if (this.autoRefresh) {
                    this.startAutoRefresh();
                } else {
                    this.stopAutoRefresh();
                }
            });
        }

        // Compact card: expand into a full-screen modal
        if (this.compact) {
            const expandBtn = this.getCachedElement("#wifi_expand_btn");
            if (expandBtn) {
                this.addEventHandler(expandBtn, 'click', () => {
                    this.openFullModal();
                });
            }
        }

    }

    // Update time range based on selection
    updateTimeRange(value, preserveToggleStates = false) {
        const timeRanges = {
            "10m": {
                start: new Date(this.nowTime - 1 * 10 * 60 * 1000),
                end: new Date(this.nowTime - (-1.1 * 60 * 1000)),
            },
            "1H": {
                start: new Date(this.nowTime - 1 * 60 * 60 * 1000),
                end: new Date(this.nowTime - (-3 * 60 * 1000)),
            },
            "12H": {
                start: new Date(this.nowTime - 12 * 60 * 60 * 1000),
                end: new Date(this.nowTime - (-30 * 60 * 1000)),
            },
            "1D": {
                start: new Date(this.nowTime - 24 * 60 * 60 * 1000),
                end: new Date(this.nowTime - (-60 * 60 * 1000)),
            }
        };

        const range = timeRanges[value];
        if (range) {
            this.chartStartTime = range.start;
            this.chartEndTime = range.end;
        }
    }

    // Helper method to find rectanglePlugin in chart instance
    findRectanglePlugin() {
        if (!this.chartInstance || !this.chartInstance.config || !this.chartInstance.config.plugins) {
            return null;
        }

        // Find the rectanglePlugin from the plugins array
        const plugins = this.chartInstance.config.plugins;
        for (const plugin of plugins) {
            if (plugin && plugin.id === 'wifi-rectangles') {
                return plugin;
            }
        }
        return null;
    }

    // Create custom checkboxes in chart_info area
    generateHTMLLegend() {
        const chartInfoDiv = this.getCachedElement('#interference_legend');
        if (!chartInfoDiv) {
            console.warn('chart_info element not found');
            return;
        }

        // Clear existing content
        chartInfoDiv.innerHTML = '';

        // Get the rectanglePlugin instance
        const rectanglePlugin = this.findRectanglePlugin();
        if (!rectanglePlugin) {
            console.warn('rectanglePlugin not found');
            return;
        }

        const self = this;

        const channelLegendButton = this.createLegendButton({
            id: 'channel-in-use-legend-btn',
            label: `<#Channel_In_Use#>`,
            checked: rectanglePlugin.legendStates.channel,
            fill: 'rgba(164, 210, 255, 0.8)',
            border: '1px solid rgba(36, 141, 255, 1)',
            icon: true,
            onChange: (checked) => {
                rectanglePlugin.legendStates.channel = checked;
                self.channelBarShow = checked;
                this.chartInstance.update();
            }
        });
        chartInfoDiv.appendChild(channelLegendButton);

        if (this.showBand.startsWith("5G")) {
            const dfsLegendButton = this.createLegendButton({
                id: 'dfs-channel-legend-btn',
                label: 'DFS',
                checked: rectanglePlugin.legendStates.dfs,
                fill: (ctx) => this.createDiagonalPattern(ctx, '#666666', 2, 1),
                border: '1px solid #666666',
                icon: true,
                onChange: (checked) => {
                    rectanglePlugin.legendStates.dfs = checked;
                    self.dfsShow = checked;
                    this.chartInstance.update();
                }
            });
            chartInfoDiv.appendChild(dfsLegendButton);
        }

        if (this.airiq_support || this.ciscan_monitor_support) {
            const otherWifiLegendButton = this.createLegendButton({
                id: 'otherwifi-legend-btn',
                label: `<#OtherWifi_Interference#>`,
                checked: rectanglePlugin.legendStates.wifi,
                icon: false,
                onChange: (checked) => {
                    rectanglePlugin.legendStates.wifi = checked;
                    self.wifiInterShow = checked;
                    this.chartInstance.update();
                }
            });
            chartInfoDiv.appendChild(otherWifiLegendButton);

            const nonWifiLegendButton = this.createLegendButton({
                id: 'nonwifi-legend-btn',
                label: `<#NonWifi_Interference#>`,
                checked: rectanglePlugin.legendStates.nonwifi,
                icon: false,
                onChange: (checked) => {
                    rectanglePlugin.legendStates.nonwifi = checked;
                    self.nonwifiInterShow = checked;
                    this.chartInstance.update();
                }
            });
            chartInfoDiv.appendChild(nonWifiLegendButton);
        }
    }

    generateInBandHTMLLegend() {
        const chartInfoDiv = this.getCachedElement('#inband_legend');
        if (!chartInfoDiv) {
            console.warn('chart_info element not found');
            return;
        }

        // Clear existing content
        chartInfoDiv.innerHTML = '';

        // Get the rectanglePlugin instance
        const rectanglePlugin = this.findRectanglePlugin();
        if (!rectanglePlugin) {
            console.warn('rectanglePlugin not found');
            return;
        }

        const self = this;


        const otherWifiLegendButton = this.createLegendButton({
            id: 'otherwifi-legend-btn',
            label: `<#OtherWifi_Interference#>`,
            checked: this.inbandWifiShow,
            icon: true,
            fill: 'rgba(238,58,62,0.5)',
            border: '1px solid #ee3a3e',
            onChange: (checked) => {
                this.inbandWifiShow = checked;
                this.inbandChartInstance.data.datasets.forEach(dataset => {
                    if (dataset.label === `<#OtherWifi_Interference#>`) {
                        dataset.hidden = !checked;
                    }
                });
                this.inbandChartInstance.update();
            }
        });

        chartInfoDiv.appendChild(otherWifiLegendButton);
        const nonWifiLegendButton = this.createLegendButton({
            id: 'nonwifi-legend-btn',
            label: `<#NonWifi_Interference#>`,
            checked: this.inbandNonwifiShow,
            icon: true,
            fill: 'rgba(245,176,124, 0.5)',
            border: '1px solid #f5b07c',
            onChange: (checked) => {
                this.inbandNonwifiShow = checked;
                this.inbandChartInstance.data.datasets.forEach(dataset => {
                    if (dataset.label === `<#NonWifi_Interference#>`) {
                        dataset.hidden = !checked;
                    }
                });
                this.inbandChartInstance.update();
            }
        });
        chartInfoDiv.appendChild(nonWifiLegendButton);

        const txopLegendButton = this.createLegendButton({
            id: 'txop-legend-btn',
            label: 'TXOP',
            checked: this.inbandChartInstance.data.datasets.find(dataset => dataset.label === 'TXOP')?.hidden === false,
            fill: 'rgba(124,162,245,0.5)',
            border: '1px solid #7ca2f5',
            showbox: true,
            onChange: (checked) => {
                this.inbandChartInstance.data.datasets.forEach(dataset => {
                    if (dataset.label === 'TXOP') {
                        dataset.hidden = !checked;
                    }
                });
                this.inbandChartInstance.update();
            }
        });
        // chartInfoDiv.appendChild(txopLegendButton);
    }

    // Create a legend button element
    createLegendButton({id, label, checked, icon = true, fill, border, onChange}) {
        const container = document.createElement('div');
        container.className = 'legend-btn';
        if (checked) {
            container.classList.add('active');
        }

        const labelEl = document.createElement('label');
        labelEl.htmlFor = id;
        labelEl.className = 'form-check-label d-flex align-items-center gap-1';

        const labelText = document.createElement('span');
        labelText.textContent = label;
        labelText.style.fontSize = '12px';
        labelEl.appendChild(labelText);

        // Add color indicator
        if (icon) {
            const colorIndicator = document.createElement('div');
            colorIndicator.style.width = '12px';
            colorIndicator.style.height = '12px';
            colorIndicator.style.borderRadius = '0';
            colorIndicator.style.border = border;
            if (typeof fill === 'function') {
                // 創建小 canvas 來顯示圖案
                const canvas = document.createElement('canvas');
                canvas.width = 12;
                canvas.height = 12;
                const ctx = canvas.getContext('2d');

                // 執行函數獲得圖案
                const pattern = fill(ctx);

                // 用圖案填滿整個 canvas
                ctx.fillStyle = pattern;
                ctx.fillRect(0, 0, 12, 12);

                // 將 canvas 轉為圖片並設為背景
                colorIndicator.style.backgroundImage = `url(${canvas.toDataURL()})`;
                colorIndicator.style.backgroundSize = 'cover';
            } else {
                // 如果是顏色字串，直接設為背景色
                colorIndicator.style.backgroundColor = fill;
            }
            labelEl.appendChild(colorIndicator);
        }

        container.appendChild(labelEl);

        container.addEventListener('click', () => {
            checked = !checked;
            if (checked) {
                container.classList.add('active');
            } else {
                container.classList.remove('active');
            }
            onChange(checked);
        });

        return container;
    }

    // Create interference button that cycles through states
    createInterferenceButton(rectanglePlugin) {
        const self = this;
        const container = document.createElement('div');
        container.className = 'd-flex align-items-center gap-2';

        const button = document.createElement('button');
        button.className = 'btn btn-sm text-dark d-flex align-items-center gap-1';
        button.style.fontSize = '12px';
        button.style.padding = '4px 8px';

        // Function to update button appearance based on current state
        const updateButton = () => {
            const state = rectanglePlugin.legendStates.interferenceState;
            let text, color;

            switch (state) {
                case 0: // None
                    text = 'No Interference';
                    color = 'rgba(200, 200, 200, 0.8)';
                    break;
                case 1: // WiFi only
                    text = `<#OtherWifi_Interference#>`;
                    color = '#4CAF50';
                    break;
                case 2: // NonWiFi only
                    text = `<#NonWifi_Interference#>`;
                    color = '#FF9800';
                    break;
                case 3: // Both
                    text = 'Total WiFi Interference';
                    color = '#F44336';
                    break;
                default:
                    text = 'No Interference';
                    color = 'rgba(200, 200, 200, 0.8)';
            }

            // Update button content
            button.innerHTML = '';

            const colorIndicator = document.createElement('div');
            colorIndicator.style.width = '12px';
            colorIndicator.style.height = '4px';
            colorIndicator.style.backgroundColor = color;
            colorIndicator.style.borderRadius = '2px';

            const buttonText = document.createElement('span');
            buttonText.textContent = text;

            button.appendChild(colorIndicator);
            button.appendChild(buttonText);
        };

        // Initial button setup
        updateButton();

        // Add click handler to cycle through states
        button.addEventListener('click', () => {
            // Cycle through interference states: None -> WiFi -> NonWiFi -> Both -> None
            rectanglePlugin.legendStates.interferenceState = (rectanglePlugin.legendStates.interferenceState + 1) % 4;

            // Update individual wifi/nonwifi states based on combined state
            switch (rectanglePlugin.legendStates.interferenceState) {
                case 0: // None
                    rectanglePlugin.legendStates.wifi = false;
                    rectanglePlugin.legendStates.nonwifi = false;
                    self.wifiInterShow = false;
                    self.nonwifiInterShow = false;
                    break;
                case 1: // WiFi only
                    rectanglePlugin.legendStates.wifi = true;
                    rectanglePlugin.legendStates.nonwifi = false;
                    self.wifiInterShow = true;
                    self.nonwifiInterShow = false;
                    break;
                case 2: // NonWiFi only
                    rectanglePlugin.legendStates.wifi = false;
                    rectanglePlugin.legendStates.nonwifi = true;
                    self.wifiInterShow = false;
                    self.nonwifiInterShow = true;
                    break;
                case 3: // Both
                    rectanglePlugin.legendStates.wifi = true;
                    rectanglePlugin.legendStates.nonwifi = true;
                    self.wifiInterShow = true;
                    self.nonwifiInterShow = true;
                    break;
            }

            // Update button appearance
            updateButton();

            // Update chart
            self.chartInstance.update();
        });

        container.appendChild(button);
        return container;
    }

    // Auto refresh methods
    startAutoRefresh() {
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
        }

        // Refresh every 30 seconds
        this.refreshInterval = setInterval(async () => {
            try {
                // Update current time
                this.nowTime = new Date();

                // Update chart time range to maintain sliding window
                this.updateChartTimeRange();

                await this.fetchChannelDB(this.mac);

                // Only update chart data, preserving visual elements like "Channel In Use"
                await this.updateChartData();

            } catch (error) {
                console.error('Auto refresh failed:', error);

                // Fallback to full chart regeneration on error
                try {
                    await this.genChart();
                } catch (fallbackError) {
                    console.error('Fallback chart regeneration failed:', fallbackError);
                }
            }
        }, 5000);
    }

    stopAutoRefresh() {
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
            this.refreshInterval = null;
        }
    }

    // Update chart time range for sliding window effect
    updateChartTimeRange() {
        // Use stored current time range selection and preserve toggle states
        this.updateTimeRange(this.currentTimeRange, true);
    }

    // Update chart data without destroying visual elements like "Channel In Use"
    async updateChartData() {
        try {
            // Check if there's an existing Chart.js instance and destroy it properly
            const chartCanvas = this.getCachedElement('#wifi_inter_chart');
            if (!chartCanvas) {
                console.warn('Chart canvas not found, falling back to full regeneration');
                await this.genChart();
                return;
            }

            // Destroy existing Chart.js instance if it exists
            if (this.chartInstance) {
                try {
                    this.chartInstance.destroy();
                    this.chartInstance = null;
                } catch (destroyError) {
                    console.warn('Error destroying chart instance:', destroyError);
                }
            }

            // Check for any Chart.js instances attached to this canvas
            if (window.Chart && window.Chart.getChart) {
                const existingChart = window.Chart.getChart(chartCanvas);
                if (existingChart) {
                    existingChart.destroy();
                }
            }

            // Clear the canvas manually to ensure clean state
            const ctx = chartCanvas.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, chartCanvas.width, chartCanvas.height);
            }

            // Regenerate the chart with clean canvas
            await this.genChart();
        } catch (error) {
            console.error('Failed to update chart data:', error);
            // Fallback to full chart regeneration only on critical errors
            await this.genChart();
        }
    }

    async init() {
        if (this.isInitialized) return;

        // Ensure DOM element is ready
        if (!this.element) {
            console.error('DOM element not ready for initialization');
            return;
        }

        // 顯示loading狀態
        this.showLoadingState();

        try {
            await this.fetchChannelData(this.mac);
            await this.genChart();
            this.isInitialized = true;
            // this.checkRouterTimeDrift();

            // Start auto refresh if enabled
            if (this.autoRefresh) {
                this.startAutoRefresh();
            }
        } catch (error) {
            console.error('Failed to initialize WiFi interference chart:', error);
            this.showError(`We’re preparing the latest chart for you...`);
        } finally {
            this.hideLoadingState();
        }
    }

    // 顯示loading狀態
    showLoadingState() {
        const chartCanvas = this.getCachedElement('#wifi_inter_chart');
        if (chartCanvas && chartCanvas.getContext) {
            try {
                const ctx = chartCanvas.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, chartCanvas.width, chartCanvas.height);
                    ctx.font = '16px sans-serif';
                    ctx.fillStyle = '#666';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText('Loading WiFi interference chart...', chartCanvas.width / 2, chartCanvas.height / 2);
                }
            } catch (error) {
                console.warn('Error showing loading state:', error);
            }
        }
    }

    // 隱藏loading狀態
    hideLoadingState() {
        // loading會被chart渲染覆蓋，無需特別處理
    }

    // Check if router time drifts >= 6 hours from browser time and show warning
    checkRouterTimeDrift() {
        const warningEl = this.getCachedElement('#router-time-warning');
        if (!warningEl) return;

        const routerTs = typeof system !== 'undefined' && system.time && system.time.timestamp;
        if (!routerTs) return;

        const diffSec = Math.abs(routerTs - Date.now()) / 1000;
        warningEl.style.display = diffSec >= 6 * 3600 ? 'flex' : '';
    }

    // Show error message
    showError(message) {
        console.error('WiFiInterferenceChart Error:', message);

        const chartCanvas = this.getCachedElement('#wifi_inter_chart');
        if (chartCanvas && chartCanvas.getContext) {
            try {
                const ctx = chartCanvas.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, chartCanvas.width, chartCanvas.height);
                    ctx.font = '16px sans-serif';
                    ctx.fillStyle = '#ff0000';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(message, chartCanvas.width / 2, chartCanvas.height / 2);
                }
            } catch (error) {
                console.error('Failed to show error on canvas:', error);
            }
        }
    }

    getChannelFrequencyRange(band, controlChannel, bandwidth) {
        // 基礎頻率
        let baseFreq;
        if (band.startsWith("2G")) {
            baseFreq = 2407;
        } else if (band.startsWith("5G")) {
            baseFreq = 5000;
        } else if (band.startsWith("6G")) {
            baseFreq = 5950;
        } else {
            return {error: "Not Support"};
        }

        // 計算控制頻道的中心頻率
        let controlFreq;
        if (band.startsWith("2G")) {
            controlFreq = controlChannel === 14 ? 2484 : 2412 + (controlChannel - 1) * 5;
        } else {
            controlFreq = baseFreq + controlChannel * 5;
        }

        // 20MHz - 直接返回
        if (bandwidth === 20) {
            return {
                band,
                controlChannel,
                centerFreqMHz: controlFreq,
                startMHz: controlFreq - 10,
                endMHz: controlFreq + 10,
                bandwidthMHz: 20
            };
        }

        // 2.4GHz 40MHz 簡化處理
        if (band.startsWith("2G")) {
            const offset = controlChannel <= 7 ? 10 : -10;
            const centerFreq = controlFreq + offset;
            return {
                band,
                controlChannel,
                centerFreqMHz: centerFreq,
                startMHz: centerFreq - 20,
                endMHz: centerFreq + 20,
                bandwidthMHz: 40
            };
        }

        // 5GHz 和 6GHz 的 40MHz 及以上
        const channelsPerGroup = bandwidth / 20;

        let centerChannel;

        if (band.startsWith("5G")) {
            // 5GHz 頻段定義 (不連續)
            const UNII_BANDS = [
                {start: 36, end: 48},   // UNII-1
                {start: 52, end: 64},   // UNII-2
                {start: 100, end: 144}, // UNII-2e
                {start: 149, end: 165}  // UNII-3
            ];

            // 找到控制頻道所屬的頻段
            const band = UNII_BANDS.find(b => controlChannel >= b.start && controlChannel <= b.end);
            if (!band) {
                return {error: `無效的 5GHz 頻道: ${controlChannel}`};
            }

            // 在該頻段內計算組起始
            const channelStep = 4;
            const offsetInBand = controlChannel - band.start;
            const groupStartOffset = Math.floor(offsetInBand / (channelsPerGroup * channelStep)) * (channelsPerGroup * channelStep);
            const groupStart = band.start + groupStartOffset;

            // 計算中心頻道
            centerChannel = groupStart + (channelsPerGroup - 1) * channelStep / 2;

            // 檢查是否超出頻段範圍
            const groupEnd = groupStart + (channelsPerGroup - 1) * channelStep;
            if (groupEnd > band.end) {
                return {error: `頻道 ${controlChannel} 無法組成 ${bandwidth}MHz (超出頻段範圍)`};
            }

        } else if (band.startsWith("6G")) {
            // 6GHz 頻道是連續的
            const channelStep = 4;
            const groupStart = Math.floor((controlChannel - 1) / (channelsPerGroup * channelStep)) * (channelsPerGroup * channelStep) + 1;
            centerChannel = groupStart + (channelsPerGroup - 1) * channelStep / 2;
        }

        const centerFreq = baseFreq + centerChannel * 5;
        const halfBandwidth = bandwidth / 2;

        return {
            band,
            controlChannel,
            centerChannel,
            centerFreqMHz: centerFreq,
            startMHz: centerFreq - halfBandwidth,
            endMHz: centerFreq + halfBandwidth,
            bandwidthMHz: bandwidth
        };
    }


    // Utility function for drawing rounded rectangles
    drawRoundedRect(ctx, x, y, width, height, leftRadius, rightRadius) {
        const rL = Math.min(leftRadius, width / 2, height / 2);
        const rR = Math.min(rightRadius, width / 2, height / 2);

        ctx.beginPath();
        ctx.moveTo(x + rL, y);

        // Top edge
        ctx.lineTo(x + width - rR, y);
        ctx.quadraticCurveTo(x + width, y, x + width, y + rR);

        // Right edge
        ctx.lineTo(x + width, y + height - rR);
        ctx.quadraticCurveTo(x + width, y + height, x + width - rR, y + height);

        // Bottom edge
        ctx.lineTo(x + rL, y + height);
        ctx.quadraticCurveTo(x, y + height, x, y + height - rL);

        // Left edge
        ctx.lineTo(x, y + rL);
        ctx.quadraticCurveTo(x, y, x + rL, y);

        ctx.closePath();
    }

    bindMousemoveEvents() {
        const wifi_inter_chart = this.getCachedElement('#wifi_inter_chart');
        if (!wifi_inter_chart) return;

        // Remove existing mousemove listeners to prevent duplicates
        const existingHandler = wifi_inter_chart._mousemoveHandler;
        if (existingHandler) {
            wifi_inter_chart.removeEventListener('mousemove', existingHandler);
        }

        // Remove existing mouseleave listeners to prevent duplicates
        const existingLeaveHandler = wifi_inter_chart._mouseleaveHandler;
        if (existingLeaveHandler) {
            wifi_inter_chart.removeEventListener('mouseleave', existingLeaveHandler);
        }

        const self = this;
        const barData = this.barData;
        const dfsChartData = this.dfsChartData;
        const showBand = this.showBand;
        const yOffsets = this.yOffsets;

        // Create tooltip element if it doesn't exist
        let tooltipEl = this.element.querySelector('.chart-tooltip');
        if (!tooltipEl) {
            tooltipEl = document.createElement('div');
            tooltipEl.className = 'chart-tooltip';
            tooltipEl.style.position = 'absolute';
            tooltipEl.style.background = 'rgba(0, 0, 0, 0.8)';
            tooltipEl.style.color = 'white';
            tooltipEl.style.padding = '8px';
            tooltipEl.style.borderRadius = '3px';
            tooltipEl.style.pointerEvents = 'none';
            tooltipEl.style.opacity = '0';
            tooltipEl.style.transition = 'opacity 0.3s ease';
            tooltipEl.style.zIndex = '1000';
            tooltipEl.style.left = '0';
            tooltipEl.style.top = '0';
            this.element.appendChild(tooltipEl);
        }

        // Create new mousemove handler
        const mousemoveHandler = (event) => {
            // Chart created on detached canvas won't have scales until ResizeObserver fires.
            // Silently skip until both x and y scales are fully initialized.
            if (!this.chartInstance?.ctx || !this.chartInstance?.scales?.x || !this.chartInstance?.scales?.y) {
                return;
            }

            // Helper function to position tooltip intelligently
            const positionTooltip = (event, tooltipEl) => {
                const offset = 10;

                // Set content first to get accurate dimensions
                tooltipEl.style.opacity = '1';

                // Get tooltip dimensions after content is set
                const tooltipWidth = tooltipEl.offsetWidth;

                // `left`/`top` are resolved against the tooltip's offsetParent (the
                // nearest positioned ancestor — the .card, or the modal when expanded),
                // not the page. Convert the viewport cursor position into that parent's
                // coordinate space; using pageX/pageY misplaces the tooltip whenever the
                // chart sits inside a positioned/scrolled container (e.g. the modal).
                const parent = tooltipEl.offsetParent || document.body;
                const prect = parent.getBoundingClientRect();
                const localX = event.clientX - prect.left;
                const localY = event.clientY - prect.top;

                // Flip to the left of the cursor if it would overflow the viewport.
                if (event.clientX + offset + tooltipWidth > window.innerWidth) {
                    tooltipEl.style.left = (localX - tooltipWidth - offset) + 'px';
                } else {
                    tooltipEl.style.left = (localX + offset) + 'px';
                }

                tooltipEl.style.top = (localY + offset) + 'px';
            };

            const canvasPosition = Chart.helpers.getRelativePosition(event, this.chartInstance);
            const x = canvasPosition.x;
            const y = canvasPosition.y;

            const {ctx, scales} = this.chartInstance;
            const xScale = scales.x;
            const yScale = scales.y;

            // 確保 scales 和它們的方法存在
            if (typeof xScale.getPixelForValue !== 'function' || typeof yScale.getPixelForValue !== 'function') {
                console.error('Chart scales are not properly initialized');
                return;
            }

            const unitHeight = Math.abs(yScale.getPixelForValue(1) - yScale.getPixelForValue(0));

            // Channel-in-use, DFS and interference each hit-test their own bars at
            // the same cursor position and can legitimately overlap (a DFS event or
            // an interference sample both live within the wider channel-in-use bar
            // for that channel). They used to each call `tooltipEl.innerHTML = ...`
            // directly, so whichever section matched last silently discarded what an
            // earlier section had already shown. Each section now fills its own
            // named slot instead, and the slots are joined — channel-in-use first,
            // then interference, then DFS — once all three have run, regardless of
            // which one happened to hit-test last.
            let found = false;
            let channelPart = null;
            let interferencePart = null;
            let dfsPart = null;
            const legendStates = this.rectanglePlugin?.legendStates || {};
            if (legendStates.wifi || legendStates.nonwifi) {
                let interferenceData = [];
                if (this.airiq_support) {
                    interferenceData = this.interferenceData;
                } else if (this.ciscan_monitor_support) {
                    interferenceData = this.interferenceCiscanData;
                }
                if (showBand.startsWith("6G")) {
                    if (this.ciscan_monitor_support) {
                        interferenceData = this.interferenceCiscanData;
                    }
                }
                if (Array.isArray(interferenceData)) {
                    for (const d of interferenceData) {
                        if (self.chartStartTime < d.timeStart) {
                            const xStart = xScale.getPixelForValue(d.timeStart);
                            const xEnd = xScale.getPixelForValue(d.timeEnd);
                            // Interference channels are keyed by frequency class,
                            // so normalise; the exact-match list this used to
                            // carry ('2G1'/'5G1') left '5G2', '6G1' and '6G2'
                            // unmapped, so d.channels[...] was undefined and the
                            // whole hover tooltip went dead on those bands.
                            const band = self.getBandClass(showBand);
                            const channelData = d.channels[band];
                            // Channel lists live per radio, so this one keeps the
                            // raw showBand value.
                            const max_ch = self.getBandMaxChannel(showBand.toUpperCase());
                            if (channelData) {
                                for (const c of channelData) {
                                    const yCenter = yScale.getPixelForValue(yOffsets[c.channel]?.center);
                                    const barHeight = yOffsets[c.channel]?.height || 4;
                                    let yTop = yCenter - (barHeight / 2) * unitHeight;
                                    let yBottom = yCenter + (barHeight / 2) * unitHeight;
                                    if (c.channel == '1') {
                                        yTop = yCenter - (barHeight / 2) * unitHeight;
                                        yBottom = yCenter + (barHeight * 2.5) * unitHeight;
                                    } else if (c.channel == max_ch) { //max channel
                                        yTop = yCenter - (barHeight * 2) * unitHeight;
                                        yBottom = yCenter + (barHeight / 2) * unitHeight;
                                    }


                                    if (x >= xStart && x <= xEnd && y >= yTop && y <= yBottom) {
                                        const first_wlan_util = c.first_wlan_util || 0;
                                        const first_nonwlan_util = c.first_nonwlan_util || 0;

                                        let tooltipContent = `
                                            ${new Date(d.timeStart).toLocaleString()} - ${new Date(d.timeEnd).toLocaleString()}<br/>
                                            <#Channel#> ${c.channel}<br/>
                                        `;

                                        // legendStates.wifi/nonwifi are two independent checkboxes
                                        // (generateHTMLLegend()), so both can be on at once — check them
                                        // independently rather than through an if/else-if chain. This used
                                        // to gate the "show both" case on legendStates.interferenceState
                                        // === 3, but that field is only computed once when the chart is
                                        // built and the checkbox onChange handlers never recompute it, so
                                        // after any single toggle it went stale and the else-if chain below
                                        // it could only ever add one of the two lines.
                                        let matched = false;
                                        if (first_wlan_util >= this.signalRange.min.value && legendStates.wifi) {
                                            tooltipContent += `<#OtherWifi_Interference#>: ${first_wlan_util.toFixed(0)}%<br/>`;
                                            matched = true;
                                        }
                                        if (first_nonwlan_util >= this.signalRange.min.value && legendStates.nonwifi) {
                                            tooltipContent += `<#NonWifi_Interference#>: ${first_nonwlan_util.toFixed(0)}%<br/>`;
                                            matched = true;
                                        }

                                        if (matched) {
                                            interferencePart = tooltipContent;
                                            found = true;
                                        }
                                        break;
                                    }
                                }
                            }
                        }
                        if (found) break;
                    }
                }
            }

            // Check for DFS data hover — no longer gated on `!found`, so it can add
            // its own fragment alongside whatever the interference section above
            // already pushed for the same cursor position.
            if (legendStates.dfs && Array.isArray(dfsChartData)) {
                for (const d of dfsChartData) {
                    if (!d || !Array.isArray(d.x) || d.x.length < 2 || typeof d.y === 'undefined') {
                        continue;
                    }

                    const xStart = xScale.getPixelForValue(d.x[0]);
                    const xEnd = xScale.getPixelForValue(d.x[1]);
                    const yCenter = yScale.getPixelForValue(yOffsets[d.ch]?.center || d.y);
                    const barHeight = yOffsets[d.ch]?.height || 4;
                    const yTop = yCenter - (barHeight / 2) * unitHeight;
                    const yBottom = yCenter + (barHeight / 2) * unitHeight;

                    if (x >= xStart && x <= xEnd && y >= yTop && y <= yBottom) {
                        // 顯示 DFS tooltip
                        dfsPart = `
                            ${new Date(d.x[0]).toLocaleString()} - ${new Date(d.x[1]).toLocaleString()}<br/>
                            <#Channel#>: ${d.ch}<br/>
                            DFS
                        `;
                        found = true;
                        break;
                    }
                }
            }

            // 確保 barData 存在且是一個數組
            if (!Array.isArray(barData)) {
                console.error('barData is not an array or is undefined');
                return;
            }

            // Channel-in-use — same treatment: append rather than replace, so it
            // combines with interference/DFS fragments already pushed above.
            if (legendStates.channel) {
                for (const d of barData) {
                    if (!d || !Array.isArray(d.x) || d.x.length < 2 || typeof d.y === 'undefined') {
                        console.error('Invalid data point:', d);
                        continue;
                    }

                    const xStart = xScale.getPixelForValue(d.x[0]);
                    const xEnd = xScale.getPixelForValue(d.x[1]);
                    const yCenter = yScale.getPixelForValue(yOffsets[d.ch]?.center || d.y);
                    const barHeight = yOffsets[d.ch]?.height || 4;
                    const yTop = yCenter - (barHeight / 2) * unitHeight;
                    const yBottom = yCenter + (barHeight / 2) * unitHeight;

                    if (x >= xStart && x <= xEnd && y >= yTop && y <= yBottom) {
                        // 顯示 tooltip
                        if (d.radio_status === "1") {

                            // 確保 showBand 和 getChannelFrequencyRange 存在
                            if (typeof showBand !== 'undefined' && typeof getChannelFrequencyRange === 'function') {
                                const freq_result = getChannelFrequencyRange(showBand, d.controlChannel, d.bw);
                                channelPart = `
                                ${d.x[0].toLocaleString()}<br/>
                                <#WiFi_Control_Channel#> ${d.controlChannel} / ${d.bw}MHz<br/>
                                <#WiFi_Center_Channel#> ${d.centerChannel || '未知'}<br/>
                                <#diskUtility_frenqucy#>: ${freq_result ? freq_result.startMHz : '未知'}MHz - ${freq_result ? freq_result.endMHz : '未知'}MHz<br/>
                            `;
                            } else {
                                channelPart = `
                                ${d.x[0].toLocaleString()}<br/>
                                <#WiFi_Control_Channel#> ${d.controlChannel || '未知'} / ${d.bw || '未知'}MHz<br/>
                                <#WiFi_Center_Channel#> ${d.centerChannel || '未知'}<br/>
                            `;
                            }
                        } else {
                            channelPart = `
                                ${d.x[0].toLocaleString()}<br/>
                                <#WiFi_OFF#>
                            `;
                        }

                        found = true;
                        break;
                    }
                }
            }

            if (found) {
                tooltipEl.innerHTML = [channelPart, interferencePart, dfsPart].filter(Boolean).join('');
                positionTooltip(event, tooltipEl);
            } else {
                tooltipEl.style.opacity = '0';
            }
        };

        // Create mouseleave handler to hide tooltip when mouse leaves chart
        const mouseleaveHandler = () => {
            tooltipEl.style.opacity = '0';
        };

        // Store the handler references for later removal
        wifi_inter_chart._mousemoveHandler = mousemoveHandler;
        wifi_inter_chart._mouseleaveHandler = mouseleaveHandler;

        wifi_inter_chart.addEventListener('mousemove', mousemoveHandler);
        wifi_inter_chart.addEventListener('mouseleave', mouseleaveHandler);
    }

    createDiagonalPattern(ctx, color = '#999999', spacing = 8, lineWidth = 1) {
        // 創建一個小的 canvas 作為圖案
        const patternCanvas = document.createElement('canvas');
        const patternCtx = patternCanvas.getContext('2d');

        patternCanvas.width = spacing * 2;
        patternCanvas.height = spacing * 2;

        patternCtx.strokeStyle = color;
        patternCtx.lineWidth = lineWidth;
        patternCtx.beginPath();
        // 畫斜線
        patternCtx.moveTo(0, 0);
        patternCtx.lineTo(spacing * 2, spacing * 2);
        patternCtx.moveTo(-spacing, spacing);
        patternCtx.lineTo(spacing, spacing * 3);
        patternCtx.stroke();

        return ctx.createPattern(patternCanvas, 'repeat');
    }

    async genChart() {
        // Validate that we have necessary data and elements
        if (!this.element) {
            throw new Error('DOM element not initialized');
        }

        if (!this.controlChannelList || this.controlChannelList.length === 0) {
            throw new Error('Control channel list not initialized');
        }

        const self = this;

        const style = getComputedStyle(document.documentElement);
        const gridRectangleFill = (() => {
            const v = style.getPropertyValue('--grid-rectangle-rgb').trim();
            return v || 'rgba(204, 204, 204, 0.2)';
        })();
        const wifiInsightColor =
            {
                'verygood': style.getPropertyValue('--color-chart-wifi-interference-verygood').trim(),
                'medium_1': style.getPropertyValue('--color-chart-wifi-interference-medium-1').trim(),
                'medium_2': style.getPropertyValue('--color-chart-wifi-interference-medium-2').trim(),
                'medium_3': style.getPropertyValue('--color-chart-wifi-interference-medium-3').trim(),
                'medium_4': style.getPropertyValue('--color-chart-wifi-interference-medium-4').trim(),
                'medium_5': style.getPropertyValue('--color-chart-wifi-interference-medium-5').trim(),
                'verybad_1': style.getPropertyValue('--color-chart-wifi-interference-verybad-1').trim(),
                'verybad_2': style.getPropertyValue('--color-chart-wifi-interference-verybad-2').trim(),
                'verybad_3': style.getPropertyValue('--color-chart-wifi-interference-verybad-3').trim(),
                'verybad_4': style.getPropertyValue('--color-chart-wifi-interference-verybad-4').trim(),
                'verybad_5': style.getPropertyValue('--color-chart-wifi-interference-verybad-5').trim(),
            };

        function getWifiInsightColor(value) {
            const min = self.signalRange.min.value;
            const max = self.signalRange.max.value;
            if (value < min) return wifiInsightColor.verygood;
            if (value < (max - min) / 5 * 1) return wifiInsightColor.medium_1;
            if (value < (max - min) / 5 * 2) return wifiInsightColor.medium_2;
            if (value < (max - min) / 5 * 3) return wifiInsightColor.medium_3;
            if (value < (max - min) / 5 * 4) return wifiInsightColor.medium_4;
            if (value < max) return wifiInsightColor.medium_5;
            if (value < (100 - max) / 5 * 1) return wifiInsightColor.verybad_1;
            if (value < (100 - max) / 5 * 2) return wifiInsightColor.verybad_2;
            if (value < (100 - max) / 5 * 3) return wifiInsightColor.verybad_3;
            if (value < (100 - max) / 5 * 4) return wifiInsightColor.verybad_4;
            if (value <= 100) return wifiInsightColor.verybad_5;
            return wifiInsightColor.verygood;
        }

        const chartData = this.chartData.filter(d => d.band.startsWith(this.showBand) || this.showBand.startsWith(d.band));
        const dfsData = this.dfsData.filter(d => d.band.startsWith(this.showBand) || this.showBand.startsWith(d.band));
        const showBand = this.showBand;
        let interferenceData = [];
        if (this.airiq_support) {
            interferenceData = this.interferenceData;
        } else if (this.ciscan_monitor_support) {
            interferenceData = this.interferenceCiscanData;
        }
        if (showBand.startsWith("6G")) {
            if (this.ciscan_monitor_support) {
                interferenceData = this.interferenceCiscanData;
            }
        }
        const getChannelFrequencyRange = this.getChannelFrequencyRange;

        const wifi_inter_chart = this.getCachedElement('#wifi_inter_chart');

        if (!wifi_inter_chart) {
            throw new Error('Chart canvas element not found');
        }

        if (wifi_inter_chart) {
            const ctx = wifi_inter_chart.getContext('2d');

            const label = [
                // {band: [], ch: 'bottom'},
                ...this.supportedBand.find(item => item.band.toUpperCase() === this.showBand)?.channel.map(ch => ({
                    band: [this.showBand],
                    ch: ch.toString()
                })) || [],
                {band: [], ch: 'Ch.'},
            ];

            if (this.showBand.startsWith("2G")) {
                label.unshift({band: [], ch: 'bottom', height: 6});
                //插在Ch之前
                label.splice(label.length - 1, 0, {band: [], ch: 'top', height: 6});
            }

            // 過濾 label 陣列，只保留 ch 有出現在 wifiData 裡的項目
            const filteredLabel = label.filter(item => (item.band.includes(this.showBand)) || item.ch === 'Ch.' || item.ch === 'bottom' || item.ch === 'top');
            this.filteredLabel = filteredLabel;
            let scale = 1;
            if (this.filteredLabel.length > 20) {
                scale = 0.8;
            }
            const chartElement = this.getCachedElement("#wifi_inter_chart");
            if (chartElement && chartElement.parentElement) {
                chartElement.parentElement.style.height = `${this.filteredLabel.length * 30 * scale}px`;
            }

            // 計算每個 channel 的實際位置
            const yOffsets = {}; // { "36": { center: xx, height: xx }, ... }
            let currentOffset = 0;
            filteredLabel.forEach(item => {
                const ch = `${item.ch}`;
                const height = item.height || 4; // 預設高度為 4，如果有指定則使用指定的高度
                yOffsets[ch] = {
                    center: currentOffset + height / 2,
                    height: height
                };
                item.center = currentOffset + height / 2;
                currentOffset += height; // 含 spacing
            });

            function toDateISO(str) {
                return new Date(str.replace(/\//g, '-').replace(' ', 'T'));
            }

            function calculateChannelInfo(centerChannel, bandwidth) {
                if (centerChannel === 0) {
                    return {center: 0, height: 0};
                }
                // Convert all numeric keys to numbers for comparison
                const numericChannels = Object.keys(yOffsets)
                    .filter(key => !isNaN(key))
                    .map(key => parseInt(key))
                    .sort((a, b) => a - b);

                // Find the two channels closest to centerChannel
                let lowerChannel = null;
                let upperChannel = null;

                for (let i = 0; i < numericChannels.length; i++) {
                    const channel = numericChannels[i];

                    if (channel <= centerChannel) {
                        lowerChannel = channel;
                    }
                    if (channel >= centerChannel && upperChannel === null) {
                        upperChannel = channel;
                        break;
                    }
                }

                // If centerChannel exactly matches a channel, use that channel's value directly
                if (lowerChannel === upperChannel) {
                    const centerY = yOffsets[centerChannel.toString()]?.center;
                    if (centerY !== undefined) {
                        return {
                            center: centerY,
                            height: (bandwidth / 20) * 4
                        };
                    }
                }

                // Check if lowerChannel and upperChannel are valid
                if (lowerChannel === null || upperChannel === null) {
                    console.warn('Invalid channel configuration:', {
                        lowerChannel,
                        upperChannel,
                        centerChannel,
                        availableChannels: numericChannels
                    });
                    return {center: 0, height: 0};
                }

                // Calculate center (sum of two centers divided by 2)
                const lowerCenter = yOffsets[lowerChannel.toString()].center;
                const upperCenter = yOffsets[upperChannel.toString()].center;
                const calculatedCenter = (lowerCenter + upperCenter) / 2;

                // 計算 height (bandwidth / 20 * 4)
                const calculatedHeight = (bandwidth / 20) * 4;

                return {
                    center: calculatedCenter,
                    height: calculatedHeight,
                };
            }


            const barData = chartData.map(d => {
                const ch = `${d.controlChannel}`;
                let centerInfo = (this.showBand.includes("2G")) ?
                    {
                        center: yOffsets[d.centerChannel]?.center ?? 0,
                        height: d.bandwidth / 5 * 4,
                    } :
                    calculateChannelInfo(d.centerChannel, d.bandwidth);
                return {
                    x: [toDateISO(d.timeStart), toDateISO(d.timeEnd)],
                    y: yOffsets[ch]?.center ?? 0,
                    height: yOffsets[ch]?.height ?? 4,
                    ch: ch,

                    controlChannel: d.controlChannel,
                    centerChannel: d.centerChannel,
                    bw: d.bandwidth,
                    centerInfo: centerInfo,

                    radio_status: d.radio_status,
                };
            });

            const airtime_data = [];

            for (const ch_bar of barData) {
                const channel = String(ch_bar.ch);
                const channel_start_time = ch_bar.x[0];
                const channel_end_time = ch_bar.x[1];
                const band = this.showBand.includes("2G")
                    ? "2G"
                    : this.showBand.includes("5G")
                        ? "5G"
                        : this.showBand.includes("6G")
                            ? "6G"
                            : "";

                for (const d of interferenceData) {
                    if (d.timeEnd >= channel_start_time && d.timeEnd <= channel_end_time) {
                        for (const ch of d.channels[band]) {
                            if (String(ch.channel) === channel) {
                                for (const item of ch.items) {
                                    airtime_data.push(item);
                                }
                            }
                        }
                    }
                }
            }

            this.genInBandChart(airtime_data);

            const dfsChartData = dfsData.map(d => {
                const ch = `${d.channel}`;
                return {
                    x: [toDateISO(d.timeStart), toDateISO(d.timeEnd)],
                    y: yOffsets[ch]?.center ?? 0,
                    height: yOffsets[ch]?.height ?? 4,
                    ch: ch
                };
            })

            function controlChannelToFrequency(band, controlChannel) {
                if (band.includes('2G') || band.includes('2G1')) {
                    if (controlChannel >= 1 && controlChannel <= 14) {
                        // 2.4GHz 頻段：每個 channel 間隔 5MHz，從 2412MHz 開始
                        return 2407 + controlChannel * 5;
                    } else {
                        throw new Error('Invalid 2.4GHz control channel: ' + controlChannel);
                    }
                } else if (band.includes('5G') || band.includes('5G1') || band.includes('5G2')) {
                    if (controlChannel >= 1 && controlChannel <= 233) {
                        // 5GHz 頻段：不同區段有不同起點，但一般計算方式是 channel × 5 + 5000
                        return controlChannel * 5 + 5000 - 10;
                    } else {
                        throw new Error('Invalid 5GHz control channel: ' + controlChannel);
                    }
                } else if (band.includes('6G') || band.includes('6G1') || band.includes('6G2')) {
                    if (controlChannel >= 1 && controlChannel <= 233) {
                        // 6GHz 頻段（Wi-Fi 6E）：channel × 5 + 5940
                        return controlChannel * 5 + 5940;
                    } else {
                        throw new Error('Invalid 6GHz control channel: ' + controlChannel);
                    }
                } else {
                    throw new Error('Unknown band: ' + band);
                }
            }

            // Capture the drawRoundedRect function in closure scope
            const drawRoundedRect = this.drawRoundedRect.bind(this);

            const rectanglePlugin = {
                id: 'wifi-rectangles',
                legendStates: {
                    channel: self.channelBarShow,
                    wifi: self.wifiInterShow,
                    nonwifi: self.nonwifiInterShow,
                    interferenceState: (() => {
                        // Initialize interference state based on current wifi/nonwifi states
                        if (self.wifiInterShow && self.nonwifiInterShow) return 3; // Both
                        if (self.wifiInterShow) return 1; // WiFi only
                        if (self.nonwifiInterShow) return 2; // NonWiFi only
                        return 0; // None
                    })(),
                    dfs: self.dfsShow,
                },
                afterDraw(chart) {
                    const {ctx, scales} = chart;
                    const xScale = scales.x;
                    const yScale = scales.y;
                    const bgXStart = xScale.getPixelForValue(xScale.min);
                    const bgXEnd = xScale.getPixelForValue(xScale.max);
                    const unitHeight = Math.abs(yScale.getPixelForValue(1) - yScale.getPixelForValue(0));

                    const yUpperCenter = yScale.getPixelForValue(yOffsets['Ch.']?.center);

                    const nowTime = chart.options.nowTime;

                    // each yOffsets
                    Object.keys(yOffsets).forEach((key) => {
                        if (key.toString() === "Ch." || key.toString() === "bottom" || key.toString() === "top") return;
                        const yCenter = yScale.getPixelForValue(yOffsets[key]?.center);
                        const barHeight = yOffsets[key]?.height || 4;
                        ctx.save();
                        ctx.fillStyle = gridRectangleFill;
                        ctx.fillRect(bgXStart - 4, yCenter - (barHeight / 2) * unitHeight + 2, bgXEnd - bgXStart, barHeight * unitHeight - 4);
                        ctx.restore();

                        ctx.save();
                        ctx.strokeStyle = 'rgba(97, 173, 255, 1)';
                        ctx.lineWidth = 3;
                        ctx.beginPath();
                        ctx.moveTo(xScale.getPixelForValue(xScale.min) - 2, yCenter - (barHeight / 2) * unitHeight + 1);
                        ctx.lineTo(xScale.getPixelForValue(xScale.min) - 2, yCenter + (barHeight / 2) * unitHeight - 1);
                        ctx.stroke();
                        ctx.restore();
                    })

                    //Interference
                    const min = self.signalRange.min.value;
                    const max = self.signalRange.max.value;
                    interferenceData.forEach((d) => {
                        if (self.chartStartTime - 1 * 60 * 1000 < d.timeStart) {
                            const xStart = xScale.getPixelForValue(d.timeStart);
                            // Draw the block over its own sampling window only,
                            // trimmed at "now" so it never runs past the Now
                            // marker. The last block used to be stretched to
                            // nowTime unconditionally, which painted invented
                            // interference across the whole gap after the last
                            // sample (and disagreed with the tooltip, which has
                            // always hit-tested against d.timeEnd).
                            const xEnd = xScale.getPixelForValue(nowTime < d.timeEnd ? nowTime : d.timeEnd);
                            const band = self.getBandClass(showBand);
                            if (d.channels?.[band] != null) {
                                const channelData = d.channels[band];
                                // Channel lists are per radio ('5G2'), unlike the
                                // interference channels above which are per class.
                                const max_ch = self.getBandMaxChannel(showBand.toUpperCase());
                                channelData.forEach(c => {

                                    const yCenter = yScale.getPixelForValue(yOffsets[c.channel]?.center);
                                    const barHeight = yOffsets[c.channel]?.height || 4;
                                    const first_wlan_util = c.first_wlan_util || 0;
                                    const first_nonwlan_util = c.first_nonwlan_util || 0;
                                    let insightValue = 0;
                                    if (first_nonwlan_util > 0 && this.legendStates.nonwifi) {
                                        insightValue += first_nonwlan_util;
                                    }
                                    if (first_wlan_util > 0 && this.legendStates.wifi) {
                                        insightValue += first_wlan_util;
                                    }
                                    if (this.legendStates.nonwifi || this.legendStates.wifi) {
                                        if (band.startsWith("2G")) {
                                            ctx.save();
                                            ctx.fillStyle = getWifiInsightColor(insightValue);
                                            if (c.channel == '1') {
                                                drawRoundedRect(ctx, xStart, yCenter - (barHeight / 2) * unitHeight, xEnd - xStart, barHeight * unitHeight * 2.5, 0, 0);
                                            } else if (c.channel == max_ch) { //max channel
                                                drawRoundedRect(ctx, xStart, yCenter - barHeight * 2 * unitHeight, xEnd - xStart, barHeight * unitHeight * 2.5, 0, 0);
                                            } else {
                                                drawRoundedRect(ctx, xStart, yCenter - (barHeight / 2) * unitHeight, xEnd - xStart, barHeight * unitHeight, 0, 0);
                                            }
                                            if (insightValue >= min) {
                                                ctx.fill();
                                            }
                                            ctx.restore();
                                        } else {
                                            ctx.save();
                                            ctx.fillStyle = getWifiInsightColor(insightValue);
                                            drawRoundedRect(ctx, xStart, yCenter - (barHeight / 2) * unitHeight, xEnd - xStart, barHeight * unitHeight, 0, 0);
                                            if (insightValue >= min) {
                                                ctx.fill();
                                            }
                                            ctx.restore();
                                        }
                                    }
                                })
                            }
                        }
                    })

                    if (this.legendStates.dfs) {
                        dfsChartData.forEach(d => {
                            if (d.x[1] < scales.x.min || d.channel == 0) return;
                            const ch = d.ch;
                            const xStart = (scales.x.min > d.x[0]) ? xScale.getPixelForValue(scales.x.min) : xScale.getPixelForValue(d.x[0]);
                            const xEnd = (nowTime < d.x[1]) ? xScale.getPixelForValue(nowTime) : xScale.getPixelForValue(d.x[1]);
                            const yCenter = yScale.getPixelForValue(d.y);
                            const barHeight = yOffsets[ch]?.height || 4;

                            const rectX = xStart;
                            const rectY = yCenter - (barHeight / 2) * unitHeight + 2;
                            const rectWidth = xEnd - xStart;
                            const rectHeight = barHeight * unitHeight - 4;

                            ctx.save();
                            // 先畫背景色
                            ctx.fillStyle = '#E9E9E966';
                            drawRoundedRect(ctx, rectX, rectY, rectWidth, rectHeight, 0, 0);
                            ctx.fill();
                            // 設定裁切區域為圓角矩形
                            drawRoundedRect(ctx, rectX, rectY, rectWidth, rectHeight, 0, 0);
                            ctx.clip();
                            // 畫斜線圖案
                            const diagonalPattern = self.createDiagonalPattern(ctx, '#666666', 6, 1);
                            ctx.fillStyle = diagonalPattern;
                            ctx.fillRect(rectX, rectY, rectWidth, rectHeight);
                            ctx.restore();

                            // 最後畫邊框
                            ctx.save();
                            ctx.strokeStyle = '#666666';
                            drawRoundedRect(ctx, rectX, rectY, rectWidth, rectHeight, 0, 0);
                            ctx.stroke();
                            ctx.restore();
                        });
                    }

                    barData.forEach((d, index) => {

                        if (d.x[1] < scales.x.min || d.controlChannel == 0) return;
                        const ch = d.ch;
                        const xStart = (scales.x.min > d.x[0]) ? xScale.getPixelForValue(scales.x.min) : xScale.getPixelForValue(d.x[0]);
                        const xEnd = xScale.getPixelForValue(d.x[1]);
                        const yCenter = yScale.getPixelForValue(d.y);
                        const barHeight = yOffsets[ch]?.height || 4;
                        const leftRadius = (scales.x.min > d.x[0]) ? 0 : 4;
                        if (d.radio_status === "1") { // wifi on

                            if (this.legendStates.channel) {

                                const controlFlagWidth = 5;
                                const yCenterChannelCenter = yScale.getPixelForValue(d.centerInfo.center) || 0;
                                const centerHeight = d.centerInfo.height || 4;

                                // head
                                ctx.save();
                                ctx.fillStyle = 'rgba(164, 210, 255, 0.8)';
                                drawRoundedRect(ctx, xStart, yCenterChannelCenter - (centerHeight / 2) * unitHeight + 2, (xEnd - xStart < controlFlagWidth) ? xEnd - xStart : controlFlagWidth, centerHeight * unitHeight - 4, leftRadius, 0);
                                ctx.fill();
                                ctx.restore();
                                // // head Control Flag
                                ctx.save();
                                ctx.fillStyle = 'rgba(97, 173, 255, 1)';
                                drawRoundedRect(ctx, xStart, yCenter - (barHeight / 2) * unitHeight + 2, (xEnd - xStart < controlFlagWidth) ? xEnd - xStart : controlFlagWidth, barHeight * unitHeight - 4, 0, 0);
                                ctx.fill();
                                ctx.restore();

                                // Control Flag
                                // ctx.save();
                                // ctx.fillStyle = 'rgba(97, 173, 255, 0.5)';
                                // drawRoundedRect(ctx, xStart, yCenter - (barHeight / 2) * unitHeight + 2, xEnd ? xEnd - xStart : controlFlagWidth, barHeight * unitHeight - 4, 0, 0);
                                // ctx.fill();
                                // ctx.restore();

                                // tail
                                if (xEnd - xStart > controlFlagWidth) {
                                    ctx.save();
                                    ctx.fillStyle = 'rgba(164, 210, 255, 0.8)';
                                    drawRoundedRect(ctx, xEnd - controlFlagWidth, yCenterChannelCenter - (centerHeight / 2) * unitHeight + 2, controlFlagWidth, centerHeight * unitHeight - 4, 0, 4);
                                    ctx.fill();
                                    ctx.restore();
                                    // // tail Control Flag
                                    ctx.save();
                                    ctx.fillStyle = 'rgba(97, 173, 255, 1)';
                                    drawRoundedRect(ctx, xEnd - controlFlagWidth, yCenter - (barHeight / 2) * unitHeight + 2, controlFlagWidth, barHeight * unitHeight - 4, 0, 0);
                                    ctx.fill();
                                    ctx.restore();
                                }


                                // bandwidth data
                                ctx.save();
                                ctx.fillStyle = 'rgba(97, 173, 255, 0.1)';
                                if (index === barData.length - 1) {
                                    ctx.strokeStyle = 'rgb(21,132,255)';
                                    ctx.shadowColor = 'rgba(21,132,255, 0.7)'; // 光暈顏色，建議跟描邊顏色相近或相同
                                    ctx.shadowBlur = 100;                      // 光暈模糊程度，數字越大越擴散
                                    ctx.shadowOffsetX = 0;                    // 水平位移，0 表示正中央
                                    ctx.shadowOffsetY = 0;                    // 垂直位移，0 表示正中央
                                } else {
                                    ctx.strokeStyle = 'rgba(97, 173, 255, 0.5)';
                                }
                                drawRoundedRect(ctx, xStart, yCenterChannelCenter - (centerHeight / 2) * unitHeight + 2, xEnd - xStart, centerHeight * unitHeight - 4, leftRadius, 4);
                                ctx.fill();
                                ctx.stroke();
                                ctx.shadowColor = 'transparent';
                                ctx.shadowBlur = 0;
                                ctx.shadowOffsetX = 0;
                                ctx.shadowOffsetY = 0;
                                ctx.restore();

                            }

                            // Time Line
                            ctx.save();
                            ctx.strokeStyle = 'rgba(153,202,255,0.5)';
                            ctx.lineWidth = 1;
                            ctx.beginPath();
                            ctx.moveTo(xStart, yUpperCenter - 4 * unitHeight + 5);
                            ctx.lineTo(xStart, yScale.getPixelForValue(0) + 10);
                            ctx.stroke();
                            ctx.restore();

                            // // 加上Time文字
                            // let timeText = d.x[0];
                            // if (timeText < self.chartStartTime) {
                            //     timeText = self.chartStartTime;
                            // }
                            // ctx.font = '10px sans-serif';
                            // ctx.fillStyle = 'rgba(0, 108, 225, 1)';
                            // ctx.textBaseline = 'top';
                            // ctx.fillText(timeText.toLocaleTimeString([], {
                            //     hour: '2-digit',
                            //     minute: '2-digit',
                            //     hour12: false
                            // }), xStart + 2, yScale.getPixelForValue(0) - unitHeight * 4 + 5);
                            // ctx.restore();

                            let scale = 1;
                            // if (showBand === "2G" || showBand === "2G1" || showBand === "5G1" || showBand === "5G2") {
                            //     scale = 1;
                            // } else if (showBand === "5G") {
                            //     scale = 1.5;
                            // } else if (showBand === "6G") {
                            //     scale = 1.5;
                            // }

                            // Upper Bar
                            ctx.save();
                            drawRoundedRect(ctx, xStart, yUpperCenter - 2 * unitHeight * scale + 2, xEnd - xStart, 4 * unitHeight * scale - 8, leftRadius, 4);
                            ctx.strokeStyle = 'rgba(0, 180, 113, 1)';
                            if (index === barData.length - 1) {
                                ctx.fillStyle = 'rgba(0, 219, 144, 0.2)';
                                ctx.fill();
                            }
                            ctx.stroke();
                            // 加上文字
                            const label = `${ch.split('-')[0]}`;
                            const centerX = (xStart + xEnd) / 2;
                            const centerY = yUpperCenter;
                            ctx.font = '12px sans-serif';
                            ctx.fillStyle = 'rgba(0, 180, 113, 1)';
                            ctx.textAlign = 'center';
                            ctx.textBaseline = 'middle';
                            ctx.fillText(label, centerX, centerY);
                            ctx.restore();
                        } else { // wifi off
                            // Upper Bar
                            let scale = 1;
                            ctx.save();
                            drawRoundedRect(ctx, xStart, yUpperCenter - 2 * unitHeight * scale + 2, xEnd - xStart, 4 * unitHeight * scale - 8, leftRadius, 4);
                            ctx.strokeStyle = 'rgba(204, 204, 204, 1)';
                            ctx.fillStyle = 'rgba(220, 220, 220, 0.6)';
                            ctx.stroke();

                            // data
                            ctx.save();
                            ctx.fillStyle = 'rgba(220, 220, 220, 0.6)';
                            ctx.strokeStyle = 'rgba(204, 204, 204, 1)';
                            drawRoundedRect(ctx, xStart, yCenter - (barHeight / 2) * unitHeight + 2, xEnd - xStart, barHeight * unitHeight - 4, leftRadius, 4);
                            ctx.fill();
                            ctx.stroke();
                            ctx.restore();
                        }
                    });


                    // Now Time Line
                    ctx.save();
                    ctx.strokeStyle = 'rgba(36, 141, 255, 1)';
                    ctx.lineWidth = 1;
                    ctx.setLineDash([5, 5]);
                    ctx.beginPath();
                    ctx.moveTo(xScale.getPixelForValue(nowTime), yUpperCenter - 4 * unitHeight + 16);
                    ctx.lineTo(xScale.getPixelForValue(nowTime), yScale.getPixelForValue(0) + 8);
                    ctx.stroke();
                    ctx.restore();

                    // 加上Time文字
                    ctx.save();
                    ctx.font = '10px sans-serif';
                    ctx.fillStyle = 'rgba(0, 108, 225, 1)';
                    ctx.textBaseline = 'top';
                    ctx.fillText(`<#Now#>`, xScale.getPixelForValue(nowTime) + 2, yScale.getPixelForValue(0));
                    ctx.restore();

                    // Frequency Line
                    let targets = [];
                    let result = [];
                    if (showBand === "2G" || showBand === "2G1") {
                        targets = [1, 3, 5, 7, 9, 11, 13];
                    } else if (showBand === "5G") {
                        targets = [36, 52, 100, 132, 149, 165];
                    } else if (showBand === "5G1") {
                        targets = [36, 52];
                    } else if (showBand === "5G2") {
                        targets = [100, 132, 149, 165];
                    } else if (showBand === "6G") {
                        targets = [1, 33, 65, 97, 129, 161, 193, 225];
                    } else if (showBand === "6G1") {
                        targets = [1, 33, 65];
                    } else if (showBand === "6G2") {
                        targets = [129, 161, 193, 225];
                    }
                    for (const target of targets) {
                        const filtered = filteredLabel.find(item => item.ch == target.toString());
                        if (filtered) {
                            result.push(filtered);
                        }
                    }

                    const dashLineXEnd = bgXEnd;
                    // Hz Text
                    ctx.save();
                    ctx.font = 'italic 13px sans-serif';
                    ctx.fillStyle = 'rgba(179, 179, 179, 1)';
                    ctx.textAlign = 'right';
                    ctx.textBaseline = 'middle';
                    ctx.fillText("Hz", bgXEnd, yUpperCenter - unitHeight * 2);
                    ctx.restore();

                    const filtered = filteredLabel.filter(item => item.ch !== 'Ch.' && item.ch !== 'bottom' && item.ch !== 'top');

                    if (showBand.startsWith("2G")) {
                        const baseFreq2gMin = controlChannelToFrequency(filtered[0].band, filtered[0].ch) - 10;
                        const baseFreqYMin = yScale.getPixelForValue(filtered[0].center - 8);
                        ctx.save();
                        ctx.strokeStyle = 'rgba(129, 129, 129, 1)';
                        ctx.lineWidth = .5;
                        ctx.setLineDash([5, 5]);
                        ctx.beginPath();
                        ctx.moveTo(bgXStart, baseFreqYMin);
                        ctx.lineTo(dashLineXEnd, baseFreqYMin);
                        ctx.stroke();
                        ctx.restore();

                        ctx.font = 'italic 13px sans-serif';
                        ctx.fillStyle = 'rgba(179, 179, 179, 1)';
                        ctx.textAlign = 'right';
                        ctx.textBaseline = 'bottom';
                        ctx.fillText(baseFreq2gMin.toFixed(0), bgXEnd, baseFreqYMin - (1 / 2) * unitHeight + 4);
                        ctx.restore();

                        //找出ch最大值
                        const baseFreq2gMax = controlChannelToFrequency(filtered[filtered.length - 1].band, filtered[filtered.length - 1].ch) + 10;
                        const baseFreqYMax = yScale.getPixelForValue(filtered[filtered.length - 1].center + 8);
                        ctx.save();
                        ctx.strokeStyle = 'rgba(129, 129, 129, 1)';
                        ctx.lineWidth = .5;
                        ctx.setLineDash([5, 5]);
                        ctx.beginPath();
                        ctx.moveTo(bgXStart, baseFreqYMax);
                        ctx.lineTo(dashLineXEnd, baseFreqYMax);
                        ctx.stroke();
                        ctx.restore();

                        ctx.font = 'italic 13px sans-serif';
                        ctx.fillStyle = 'rgba(179, 179, 179, 1)';
                        ctx.textAlign = 'right';
                        ctx.textBaseline = 'bottom';
                        ctx.fillText(baseFreq2gMax.toFixed(0), bgXEnd, baseFreqYMax - (1 / 2) * unitHeight + 4);
                        ctx.restore();
                    }

                    result.forEach((d, index) => {
                        let yCenter = yScale.getPixelForValue(d.center);
                        if (!showBand.startsWith("2G")) {
                            yCenter = yScale.getPixelForValue(d.center) + 2 * unitHeight;
                        }

                        ctx.save();
                        ctx.strokeStyle = 'rgba(129, 129, 129, 1)';
                        ctx.lineWidth = .5;
                        ctx.setLineDash([5, 5]);
                        ctx.beginPath();
                        ctx.moveTo(bgXStart, yCenter);
                        ctx.lineTo(dashLineXEnd, yCenter);
                        ctx.stroke();
                        ctx.restore();
                        // 加上文字

                        const freqLabel = controlChannelToFrequency(d.band, d.ch);
                        const label = freqLabel.toFixed(0);
                        const centerX = bgXEnd;
                        const centerY = yCenter - (1 / 2) * unitHeight + 4;
                        ctx.font = 'italic 13px sans-serif';
                        ctx.fillStyle = 'rgba(179, 179, 179, 1)';
                        ctx.textAlign = 'right';
                        ctx.textBaseline = 'bottom';
                        ctx.fillText(label, centerX, centerY);
                        ctx.restore();
                    })
                    if (!showBand.startsWith("2G")) {
                        const filtered = filteredLabel.filter(item => item.ch !== 'Ch.' && item.ch !== 'bottom' && item.ch !== 'top');
                        const maxChItem = filtered.reduce((maxItem, item) =>
                            Number(item.ch) > Number(maxItem.ch) ? item : maxItem
                        );

                        ctx.save();
                        ctx.strokeStyle = 'rgba(129, 129, 129, 1)';
                        ctx.lineWidth = .5;
                        ctx.setLineDash([5, 5]);
                        ctx.beginPath();
                        ctx.moveTo(bgXStart, yScale.getPixelForValue(maxChItem.center + 2));
                        ctx.lineTo(bgXEnd, yScale.getPixelForValue(maxChItem.center + 2));
                        ctx.stroke();
                        ctx.restore();

                        // 加上文字
                        const freqLabel = getChannelFrequencyRange(showBand, parseInt(maxChItem.ch), 20).endMHz;
                        const label = freqLabel;
                        const centerX = bgXEnd;
                        const centerY = yScale.getPixelForValue(maxChItem.center + 2) - (1 / 2) * unitHeight + 4;
                        ctx.font = 'italic 13px sans-serif';
                        ctx.fillStyle = 'rgba(179, 179, 179, 1)';
                        ctx.textAlign = 'right';
                        ctx.textBaseline = 'bottom';
                        ctx.fillText(label, centerX, centerY);
                    }

                }
            };

            const colorNonWifi = style.getPropertyValue('--color-chart-nonwifi-interference').trim();
            const colorWifi = style.getPropertyValue('--color-chart-wifi-interference').trim();

            // Store the chart instance for proper management during auto-refresh
            this.chartInstance = new Chart(ctx, {
                type: 'scatter',
                data: {
                    datasets: [{
                        label: '',
                        data: []
                    }]
                },
                options: {
                    nowTime: this.nowTime,
                    maintainAspectRatio: false,
                    responsive: true,
                    plugins: {
                        legend: {
                            display: false,
                        }
                    },
                    scales: {
                        x: {
                            border: {
                                display: false
                            },
                            type: 'time',
                            time: {
                                unit: (() => {
                                    if (self.currentTimeRange === '12H' || self.currentTimeRange === '1D') {
                                        return 'hour';
                                    }
                                    return 'minute';
                                })(),
                                stepSize: (() => {
                                    if (self.currentTimeRange === '12H') {
                                        return 2; // 每2小時
                                    } else if (self.currentTimeRange === '1D') {
                                        return 4; // 每4小時
                                    }
                                    return 15; // 每15分鐘
                                })(),
                                round: 'minute',   // 保證 tick 從整分鐘開始
                                displayFormats: {
                                    minute: 'HH:mm',
                                    hour: 'HH:mm'
                                }
                            },
                            title: {
                                display: false,
                                text: `<#diskUtility_time#>`
                            },
                            grid: {
                                display: true,
                                color: (() => {
                                    const v = getComputedStyle(document.documentElement).getPropertyValue('--chart-grid-rgb').trim();
                                    return v ? `rgba(${v}, 0.30)` : 'rgba(139, 139, 139, 0.5)';
                                })(),
                                drawBorder: false
                            },
                            min: this.chartStartTime,
                            max: this.chartEndTime
                        },
                        y: {
                            border: {
                                display: false
                            },
                            type: 'linear',
                            min: 0,
                            max: currentOffset,
                            ticks: {
                                stepSize: 2,
                                autoSkip: false,
                                callback: function (value) {
                                    for (let ch_bw in yOffsets) {
                                        if (ch_bw.toString() === "bottom" || ch_bw.toString() === "top") continue;
                                        if (Math.abs(yOffsets[ch_bw].center - value) < 2) {
                                            return ch_bw.split('-')[0];
                                        }
                                    }
                                    return '';
                                }
                            },
                            title: {
                                display: false,
                                text: `<#Channel#>`
                            },
                            grid: {
                                display: true,
                                color: (() => {
                                    const v = getComputedStyle(document.documentElement).getPropertyValue('--chart-grid-rgb').trim();
                                    return v ? `rgba(${v}, 0.30)` : 'rgba(139, 139, 139, 0.5)';
                                })(),
                                drawBorder: false
                            },
                            stack: "channel",
                            afterFit: function (scale) {
                                scale.width = 50; // 固定 Y 軸寬度為 60px
                            }
                        },
                    },
                    parsing: false
                },
                plugins: [rectanglePlugin]
            });

            // Create custom checkboxes in chart_info area
            this.generateHTMLLegend();
            this.generateInBandHTMLLegend();

            // 自定義 hover tooltip element
            let tooltipEl = document.getElementById('chartTooltip');
            if (!tooltipEl) {
                tooltipEl = document.createElement('div');
                tooltipEl.id = 'chartTooltip';
                tooltipEl.style.position = 'absolute';
                tooltipEl.style.background = 'rgba(0, 0, 0, 0.7)';
                tooltipEl.style.color = 'white';
                tooltipEl.style.padding = '5px';
                tooltipEl.style.borderRadius = '3px';
                tooltipEl.style.pointerEvents = 'none';
                tooltipEl.style.opacity = '0';
                tooltipEl.style.transition = 'opacity 0.3s ease';
                tooltipEl.style.zIndex = '1000';
                tooltipEl.style.left = '0';
                tooltipEl.style.top = '0';
                this.element.appendChild(tooltipEl);
            }

            // Store data for mousemove events
            this.barData = barData;
            this.dfsChartData = dfsChartData;
            this.yOffsets = yOffsets;
            this.rectanglePlugin = rectanglePlugin;

            // Bind mousemove events
            this.bindMousemoveEvents();

            // Chart instance is already stored as this.chartInstance above

        }

        function groupByTimeStart(data) {
            const grouped = data.reduce((acc, item) => {
                const key = item.timeStart;

                if (!acc[key]) {
                    acc[key] = {
                        dfsTimeStart: item.timeStart,
                        dfsTimeEnd: item.timeEnd,
                        dfsBand: item.band,
                        dfsChannels: [],
                        dfs: true
                    };
                }

                acc[key].dfsChannels.push(item.channel);
                return acc;
            }, {});

            return Object.values(grouped);
        }

        function merge5GWithDFS(data) {
            // 建立 DFS 資料的時間索引
            const dfsMap = new Map();
            data.filter(item => item.dfsTimeStart)
                .forEach(item => dfsMap.set(item.dfsTimeStart, item));

            // 處理所有有 timeStart 的資料
            return data.filter(item => item.timeStart).map(item => {
                const matchingDfs = dfsMap.get(item.timeStart);

                // 如果找到匹配的 DFS 資料，則合併
                if (matchingDfs) {
                    return {
                        ...item,  // 保留原始的 5G1 資料
                        ...matchingDfs  // 加入 DFS 資料
                    };
                }

                // 沒有匹配的 DFS 資料，直接返回原資料
                return item;
            });
        }


        const groupDfsData = groupByTimeStart(this.dfsData);
        let timeLineData = [];
        if (this.showBand.includes("5G")) {
            timeLineData = merge5GWithDFS([...chartData, ...groupDfsData]);
        } else {
            timeLineData = chartData;
        }

        function mergeData(data) {
            const groupMap = new Map();

            data.forEach(item => {
                const key = `${item.timeStart}|${item.timeEnd}|${item.band}`;

                if (!groupMap.has(key)) {
                    groupMap.set(key, []);
                }
                groupMap.get(key).push(item);
            });

            const result = [];

            groupMap.forEach((group, key) => {
                if (group.length === 1) {
                    result.push(group[0]);
                } else {
                    const mergedItem = {...group[0]};

                    const events = group
                        .map(item => item.event)
                        .filter(event => event && event.trim() !== ''); // 過濾空字符串

                    if (events.length > 1) {
                        mergedItem.event = events;
                    } else if (events.length === 1) {
                        mergedItem.event = events[0];
                    } else {
                        mergedItem.event = "";
                    }

                    result.push(mergedItem);
                }
            });

            return result;
        }

        const inverseWifiData = mergeData(timeLineData.slice().reverse());
        const timeline = this.element.querySelector('.timeline');
        timeline.innerHTML = '';
        inverseWifiData.forEach((d, index) => {
            const div = document.createElement('div');
            let text = '';

            if (d.controlChannel == 0) return;

            div.classList.add('entry');
            if (index === 0) {
                div.classList.add('now');
            }

            if (d.radio_status === "1") {
                text = `<#Channel#> ${d.controlChannel} / ${d.bandwidth}MHz`;
            } else {
                text = `<#WiFi_OFF#>`;
            }

            if (this.sysData.find(data => data.timestamp === d.timeStart)) {
                d.event = `<#WiFi_Boot#>`;
            }

            const event_desc_array = [];
            (d.event || '').split(',').forEach((e, i) => {
                let event = '';
                switch (e) {
                    case 'HTTPD_CH_AUTO':
                        event = `<#WiFi_Insight_eCH_AUTO#>`;
                        break
                    case 'HTTPD_CH_FIXED':
                        event = `<#WiFi_Insight_eCH_FIXED#>`;
                        break
                    case 'HTTPD_BW_AUTO':
                        event = `<#WiFi_Insight_eBW_AUTO#>`;
                        break
                    case 'HTTPD_BW_FIXED':
                        event = `<#WiFi_Insight_eBW_FIXED#>`;
                        break
                    case 'TXOP':
                        event = `<#Wifi_Interference#>`;
                        break
                    case 'TXFAIL':
                        event = `<#Wifi_Interference#>(${d.event})`;
                        break
                    case 'RADAR':
                        event = `<#Wifi_Interference#>(${d.event})`;
                        break
                    case 'EDCRS_HI':
                        event = `<#WiFi_Regulatory#>(<#WiFi_ch_conflict#>)`;
                        break
                    case 'TIMER':
                    case 'NONACS':
                    case 'IOCTL':
                        event = `<#WiFi_Optimized_auto#>`;
                        break
                    case 'DFS-REENTRY':
                        event = `<#WiFi_Optimized#>(<#WiFi_DFS_REENTRY#>)`;
                        break
                    case 'INIT':
                        event = `<#WiFi_INIT#>`;
                        break
                    case 'Boot':
                        event = `<#WiFi_After_Boot#>`;
                        break
                    case 'CSA':
                        if (d.oldBandwidth < d.bandwidth) {
                            event = `<#WiFi_Adaptive_bw#>: <#WiFi_CSA_Expand#>`;
                        } else {
                            event = `<#WiFi_Adaptive_bw#>: <#WiFi_CSA_Reduce#>`;
                        }
                        break
                    default:
                        event = e;
                        break
                }
                if (event !== '') {
                    event_desc_array.push(event)
                }
            })
            div.innerHTML = `
                <div class="time">${d.timeStart}${(index === 0) ? `<div class="now-text"><#Now#></div>` : ``}</div>
                <div class="channel">${text}</div>
                <div class="d-flex flex-column gap-1">
                ${event_desc_array.length > 0 ? event_desc_array.map(e => {
                return `<div class="info" role="alert">${e}</div>`;
            }).join('') : ''}
                </div>
                ${(this.showBand.includes("5G") && d.dfs) ? `<div class="dfs">DFS</div>` : ``}
            `;
            timeline.appendChild(div);

        })
    }

    async genInBandChart(airtime_data) {
        const inband_chart = this.getCachedElement('#inband_chart');
        if (!inband_chart) {
            console.warn('InBand chart canvas not found');
            return;
        }

        // Resolve the db key per radio, not per frequency class: collapsing
        // '5G1'/'5G2' to '5G' made both radios read the same bucket, so their
        // InBand charts were identical.
        const wifiDetectBand = this.getWifiDetectBandKey(this.showBand);
        const rawWifiDetectData = this.wifiDetect[wifiDetectBand]?.txop_changes || [];

        // ciscan samples roughly every 180s (vs airiq's 60s), so use a wider
        // 5-minute line-break threshold for ciscan; otherwise every normal sample
        // exceeds the gap and the txop lines (esp. NonWifi) break into invisible
        // isolated points.
        let durationMinutes = (!this.airiq_support && this.ciscan_monitor_support) ? 5 : 2;

        // const txopData = (() => {
        //     const validData = rawWifiDetectData.map(item => {
        //         // Convert timestamp string back to Date object
        //         const dateObj = new Date(item.timestamp.replace(/\//g, '-').replace(' ', 'T'));
        //         return {
        //             x: dateObj,
        //             y: parseFloat(item.txop) || 0
        //         };
        //     }).filter(item => !isNaN(item.y) && item.x instanceof Date && !isNaN(item.x.getTime()))
        //         .sort((a, b) => a.x.getTime() - b.x.getTime()); // Sort by time
        //
        //     if (validData.length === 0) return [];
        //
        //     const result = [];
        //     for (let i = 0; i < validData.length; i++) {
        //         if (i > 0) {
        //             const timeDiff = validData[i].x.getTime() - validData[i - 1].x.getTime();
        //             // If gap is more than 120 seconds (2 minutes), insert null to break the line
        //             if (timeDiff > durationMinutes * 60 * 1000) {
        //                 result.push({x: new Date(validData[i - 1].x.getTime() + 60000), y: null});
        //             }
        //         }
        //         result.push(validData[i]);
        //     }
        //     return result;
        // })();

        const obssData = (() => {
            const validData = rawWifiDetectData.map(item => {
                // Convert timestamp string back to Date object
                const dateObj = new Date(item.timestamp.replace(/\//g, '-').replace(' ', 'T'));
                return {
                    x: dateObj,
                    y: parseFloat(item.obss) || 0
                };
            }).filter(item => !isNaN(item.y) && item.x instanceof Date && !isNaN(item.x.getTime()))
                .sort((a, b) => a.x.getTime() - b.x.getTime()); // Sort by time

            if (validData.length === 0) return [];

            const result = [];
            for (let i = 0; i < validData.length; i++) {
                if (i > 0) {
                    const timeDiff = validData[i].x.getTime() - validData[i - 1].x.getTime();
                    // If gap is more than 120 seconds (2 minutes), insert null to break the line
                    if (timeDiff > durationMinutes * 60 * 1000) {
                        result.push({x: new Date(validData[i - 1].x.getTime() + 60000), y: null});
                    }
                }
                result.push(validData[i]);
            }
            return result;
        })();

        const nopktnocatData = (() => {
            const validData = rawWifiDetectData.map(item => {
                // Convert timestamp string back to Date object
                const dateObj = new Date(item.timestamp.replace(/\//g, '-').replace(' ', 'T'));
                return {
                    x: dateObj,
                    y: parseFloat(item.nopkt) + parseFloat(item.nocat) || 0
                };
            }).filter(item => !isNaN(item.y) && item.x instanceof Date && !isNaN(item.x.getTime()))
                .sort((a, b) => a.x.getTime() - b.x.getTime()); // Sort by time

            if (validData.length === 0) return [];

            const result = [];
            for (let i = 0; i < validData.length; i++) {
                if (i > 0) {
                    const timeDiff = validData[i].x.getTime() - validData[i - 1].x.getTime();
                    // If gap is more than 120 seconds (2 minutes), insert null to break the line
                    if (timeDiff > durationMinutes * 60 * 1000) {
                        result.push({x: new Date(validData[i - 1].x.getTime() + 60000), y: null});
                    }
                }
                result.push(validData[i]);
            }
            return result;
        })();

        // const rawChannelData = airtime_data || [];
        //
        // const processDataWithGaps = (data, valueField) => {
        //     const validData = data.map(item => {
        //         return {
        //             x: item.event_time,
        //             y: parseFloat(item[valueField]) || 0
        //         };
        //     }).filter(item => !isNaN(item.y) && item.x instanceof Date && !isNaN(item.x.getTime()))
        //         .sort((a, b) => a.x.getTime() - b.x.getTime()); // Sort by time
        //
        //     if (validData.length === 0) return [];
        //
        //     const result = [];
        //     for (let i = 0; i < validData.length; i++) {
        //         if (i > 0) {
        //             const timeDiff = validData[i].x.getTime() - validData[i - 1].x.getTime();
        //             // If gap is more than 120 seconds (2 minutes), insert null to break the line
        //             if (timeDiff > durationMinutes * 60 * 1000) {
        //                 result.push({x: new Date(validData[i - 1].x.getTime() + 60000), y: null});
        //             }
        //         }
        //         result.push(validData[i]);
        //     }
        //     return result;
        // };

        // const wifiData = processDataWithGaps(rawChannelData, 'wlan_util');
        // const nonWifiData = processDataWithGaps(rawChannelData, 'nonwlan_util');

        // Destroy existing InBand chart instance if it exists
        if (this.inbandChartInstance) {
            try {
                this.inbandChartInstance.destroy();
                this.inbandChartInstance = null;
            } catch (error) {
                console.warn('Error destroying InBand chart instance:', error);
            }
        }

        const ctx = inband_chart.getContext('2d');
        /* 對齊 Traffic Analyzer app_line_chart 軸／格線色 */
        const axisLabelColor = (() => {
            const v = getComputedStyle(document.documentElement).getPropertyValue('--text-regular-color').trim();
            return v || '#8b8e93';
        })();
        const gridColor = (() => {
            const v = getComputedStyle(document.documentElement).getPropertyValue('--chart-grid-rgb').trim();
            return v ? `rgba(${v}, 0.30)` : 'rgba(139, 139, 139, 0.5)';
        })();

        // Vertical crosshair at the hovered x — Chart.js has no built-in line for
        // this, so draw one on top of whatever `interaction.mode: 'index'` below
        // has picked as the active column. getActiveElements() is populated by
        // that same interaction mode, so the line always lines up with the point(s)
        // the tooltip is currently describing.
        const txopCrosshairPlugin = {
            id: 'txop-crosshair',
            afterDraw: (chart) => {
                const active = chart.getActiveElements();
                if (!active.length) return;
                const {top, bottom} = chart.chartArea;
                const x = active[0].element.x;
                const c = chart.ctx;
                c.save();
                c.beginPath();
                c.moveTo(x, top);
                c.lineTo(x, bottom);
                c.lineWidth = 1;
                c.strokeStyle = axisLabelColor;
                c.stroke();
                c.restore();
            }
        };

        this.inbandChartInstance = new Chart(ctx, {
            type: 'line',
            data: {
                datasets: [
                    {
                        label: `<#OtherWifi_Interference#>`,
                        data: obssData,
                        borderColor: '#ee3a3e',
                        backgroundColor: 'rgba(238,58,62,0.1)',
                        borderWidth: 1,
                        pointRadius: 0,
                        hidden: !this.inbandWifiShow,
                        fill: true,
                        tension: 0.2,
                        yAxisID: 'stacked-y',
                    }, {
                        label: `<#NonWifi_Interference#>`,
                        data: nopktnocatData,
                        borderColor: '#f5b07c',
                        backgroundColor: 'rgb(245,176,124, 0.1)',
                        borderWidth: 1,
                        pointRadius: 0,
                        hidden: !this.inbandNonwifiShow,
                        fill: true,
                        tension: 0.2,
                        yAxisID: 'stacked-y',
                    },
                    // {
                    //     label: 'TXOP',
                    //     data: [], //txopData,
                    //     borderColor: '#7ca2f5',
                    //     backgroundColor: 'rgb(124,162,245,0.1)',
                    //     borderWidth: 1,
                    //     pointRadius: 0,
                    //     hidden: false,
                    //     fill: true,
                    //     tension: 0.2,
                    //     yAxisID: 'normal-y',
                    // }
                ]
            },
            plugins: [txopCrosshairPlugin],
            options: {
                animation: false,
                maintainAspectRatio: false,
                responsive: true,
                // 'x' (was 'nearest') matches every dataset whose point falls at
                // the hovered x (time) value, instead of only whichever single
                // point is closest to the cursor — so TXOP/OtherWifi/NonWifi all
                // show together for the same timestamp. 'index' looks tempting
                // for this but matches by ARRAY POSITION, not time value; TXOP,
                // OtherWifi and NonWifi are independently gap-filled and end up
                // with different lengths (e.g. 1441 vs 472 points), so 'index'
                // silently activated only one dataset. 'x' compares actual x
                // values on the time scale, so mismatched array lengths don't
                // matter.
                interaction: {
                    mode: 'x',
                    intersect: false,
                },
                plugins: {
                    legend: {
                        display: false,
                    },
                    tooltip: {
                        mode: 'x',
                        intersect: false,
                        callbacks: {
                            title: function (context) {
                                const date = new Date(context[0].parsed.x);
                                return date.toLocaleString();
                            },
                            label: function (context) {
                                const datasetLabel = context.dataset.label;
                                const value = context.parsed.y.toFixed(0);
                                return `${datasetLabel}: ${value}%`;
                            }
                        }
                    }
                },
                hover: {
                    mode: 'x',
                    intersect: false
                },
                scales: {
                    x: {
                        type: 'time',
                        time: {
                            unit: (() => {
                                if (self.currentTimeRange === '12H' || self.currentTimeRange === '1D') {
                                    return 'hour';
                                }
                                return 'minute';
                            })(),
                            stepSize: (() => {
                                if (self.currentTimeRange === '12H') {
                                    return 2; // 每2小時
                                } else if (self.currentTimeRange === '1D') {
                                    return 4; // 每4小時
                                }
                                return 15; // 每15分鐘
                            })(),
                            round: 'minute',   // 保證 tick 從整分鐘開始
                            displayFormats: {
                                minute: 'HH:mm',
                                hour: 'HH:mm'
                            }
                        },
                        min: this.chartStartTime,
                        max: this.chartEndTime,
                        ticks: {
                            color: axisLabelColor
                        },
                        grid: {
                            color: gridColor
                        },
                    },
                    'stacked-y': {
                        stacked: true,
                        position: 'left',
                        beginAtZero: true,
                        max: 100,
                        title: {
                            display: false,
                        },
                        grid: {
                            display: true,
                            color: gridColor
                        },
                        ticks: {
                            display: true,
                            maxTicksLimit: 5,
                            stepSize: 25,
                            color: axisLabelColor,
                            callback: function (value) {
                                return value + '%';
                            }
                        },
                        afterFit: function (scale) {
                            scale.width = 50; // 固定 Y 軸寬度為 60px
                        }
                    },
                    'normal-y': {
                        type: 'linear',
                        position: 'right',
                        stacked: false, // 普通 y 轴不堆叠,
                        beginAtZero: true,
                        ticks: {
                            display: true,
                            maxTicksLimit: 5,
                            stepSize: 25,
                        },
                        max: 100,
                        display: false
                    }
                }
            }
        });
    }

    async reGenChart() {
        try {
            // Destroy existing Chart.js instance if it exists
            if (this.chartInstance) {
                try {
                    this.chartInstance.destroy();
                    this.chartInstance = null;
                } catch (destroyError) {
                    console.warn('Error destroying chart instance:', destroyError);
                }
            }

            // Destroy existing InBand chart instance if it exists
            if (this.inbandChartInstance) {
                try {
                    this.inbandChartInstance.destroy();
                    this.inbandChartInstance = null;
                } catch (destroyError) {
                    console.warn('Error destroying InBand chart instance:', destroyError);
                }
            }

            // Check for any Chart.js instances attached to canvases
            const chartCanvas = this.getCachedElement('#wifi_inter_chart');
            const inbandCanvas = this.getCachedElement('#inband_chart');

            if (chartCanvas && window.Chart && window.Chart.getChart) {
                const existingChart = window.Chart.getChart(chartCanvas);
                if (existingChart) {
                    existingChart.destroy();
                }
            }

            if (inbandCanvas && window.Chart && window.Chart.getChart) {
                const existingInBandChart = window.Chart.getChart(inbandCanvas);
                if (existingInBandChart) {
                    existingInBandChart.destroy();
                }
            }

            await this.genChart();
        } catch (error) {
            console.error('Failed to regenerate chart:', error);
            this.showError(`We’re preparing the latest chart for you...`);
        }
    }

    async fetchChannelDB(mac) {
        try {
            await this.fetchChannelData(mac);
        } catch (error) {
            console.error('Failed to fetch channel data:', error);
            throw error;
        }
    }

    async fetchChannelData(mac) {
        function formatDate(date) {
            const pad = n => String(n).padStart(2, '0');
            const year = date.getFullYear();
            const month = pad(date.getMonth() + 1);
            const day = pad(date.getDate());
            const hour = pad(date.getHours());
            const minute = pad(date.getMinutes());
            const second = pad(date.getSeconds());

            return `${year}/${month}/${day} ${hour}:${minute}:${second}`;
        }

        // 取得現在的時間
        const now = new Date();
        const nowTimestamp = Math.floor(now.getTime() / 1000) - 60; // 減60秒避免時間誤差

        const fetchConnectData = async () => {
            let allProcessedData = []; // 儲存所有取得的資料
            const payload = ['node_type', 'band', 'old_control_chan', 'old_center_chan', 'old_bw', 'new_control_chan', 'new_center_chan', 'new_bw', 'old_rclass', 'new_rclass', 'data_time', 'event'];
            const fetchData = async (timeStamp) => {
                const queryParams = {
                    db: "channel_change",
                    starttime: nowTimestamp - 60 * 60 * 24,
                    endtime: nowTimestamp,
                    content: payload.join(';'),
                    filter: `node_mac>txt>${mac}>0`,
                };
                const queryString = new URLSearchParams(queryParams).toString();

                try {
                    const response = await fetch(`/get_diag_raw_data.cgi?${queryString}`);
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    const text = await response.text();
                    if (!text.trim()) {
                        return {contents: []};
                    }
                    try {
                        return JSON.parse(text);
                    } catch (e) {
                        console.warn('Invalid JSON response:', text);
                        return {contents: []};
                    }
                } catch (error) {
                    console.warn('Error fetching channel data:', error);
                    return {contents: []};
                }
            };

            const fetchLatestData = async (band) => {
                const queryParams = {
                    db: "channel_change",
                    content: payload.join(';'),
                    filter: `node_mac>txt>${mac}>0;band>txt>${band}>0`,
                };
                const queryString = new URLSearchParams(queryParams).toString();

                try {
                    const response = await fetch(`/get_diag_latest_content_data.cgi?${queryString}`);
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    const text = await response.text();
                    if (!text.trim()) {
                        return {contents: []};
                    }
                    return JSON.parse(text);
                } catch (error) {
                    console.warn('Error fetching latest channel data:', error);
                    return {contents: []};
                }
            };

            const data = await fetchData(nowTimestamp);

            // 如果有資料，處理並儲存
            if (typeof data.contents !== 'undefined' && data.contents.length > 0) {
                const processedData = data.contents.map((entry, index) => {
                    return {
                        'node_type': entry[0],
                        'band': entry[1],
                        'old_control_chan': entry[2],
                        'old_center_chan': entry[3],
                        'old_bw': entry[4],
                        'new_control_chan': entry[5],
                        'new_center_chan': entry[6],
                        'new_bw': entry[7],
                        'old_rclass': entry[8],
                        'new_rclass': entry[9],
                        'data_time': new Date(Number(entry[10]) * 1000),
                        'event': entry[11],
                    };
                });

                // 將這次取得的資料加入到總資料中
                allProcessedData = allProcessedData.concat(processedData);
            }

            const receivedBands = new Set(allProcessedData.map(d => d.band.toUpperCase()));
            const supportedBandNames = this.supportedBand.map(b => b.bandName.toUpperCase());
            const missingBands = supportedBandNames.filter(band => !receivedBands.has(band));
            // 都沒有資料取最後一筆 對每個 supportedBand 發送請求
            for (const band of missingBands) {
                const data = await fetchLatestData(band);

                if (typeof data.contents !== 'undefined' && data.contents.length > 0) {
                    const processedData = data.contents.map((entry, index) => {
                        return {
                            'node_type': entry[0],
                            'band': entry[1],
                            'old_control_chan': entry[2],
                            'old_center_chan': entry[3],
                            'old_bw': entry[4],
                            'new_control_chan': entry[5],
                            'new_center_chan': entry[6],
                            'new_bw': entry[7],
                            'old_rclass': entry[8],
                            'new_rclass': entry[9],
                            'data_time': new Date(Number(entry[10]) * 1000),
                            'event': entry[11],
                        };
                    });
                    allProcessedData = allProcessedData.concat(processedData);
                }
            }

            // 處理所有收集到的資料
            if (allProcessedData.length > 0) {
                // 後續的資料處理邏輯
                const groupedByBand = {};

                for (const entry of allProcessedData) {
                    if (!groupedByBand[entry.band]) {
                        groupedByBand[entry.band] = [];
                    }
                    groupedByBand[entry.band].push(entry);
                }

                const results = [];

                for (const band in groupedByBand) {
                    const bandData = groupedByBand[band].sort((a, b) => new Date(a.data_time) - new Date(b.data_time));

                    for (let i = 0; i < bandData.length; i++) {
                        const current = bandData[i];
                        const curTime = new Date(current.data_time);
                        const prevTime = (i === 0)
                            ? this.chartStartTime
                            : bandData[i - 1].data_time;
                        const nextTime = (i === bandData.length - 1)
                            ? this.nowTime
                            : new Date(bandData[i + 1].data_time);

                        if (i === 0) {
                            results.push({
                                timeStart: formatDate(prevTime),
                                timeEnd: formatDate(curTime),
                                centerChannel: parseInt(current.old_center_chan),
                                controlChannel: parseInt(current.old_control_chan),
                                bandwidth: parseInt(current.old_bw),
                                oldCenterChannel: 0,
                                oldControlChannel: 0,
                                oldBandwidth: 0,
                                band: current.band,
                                event: current.event,
                                radio_status: "1"
                            });
                        }

                        results.push({
                            timeStart: formatDate(curTime),
                            timeEnd: formatDate(nextTime),
                            centerChannel: parseInt(current.new_center_chan),
                            controlChannel: parseInt(current.new_control_chan),
                            bandwidth: parseInt(current.new_bw),
                            oldCenterChannel: parseInt(current.old_center_chan),
                            oldControlChannel: parseInt(current.old_control_chan),
                            oldBandwidth: parseInt(current.old_bw),
                            band: current.band,
                            event: current.event,
                            radio_status: "1"
                        });
                    }
                }

                // 優化資料：合併連續且相同的資料條目
                const optimizedResults = [];
                for (let i = 0; i < results.length; i++) {
                    const current = results[i];

                    // 檢查是否可以與前一個條目合併
                    if (optimizedResults.length > 0) {
                        const previous = optimizedResults[optimizedResults.length - 1];

                        // 檢查所有關鍵屬性是否相同，且時間連續
                        if (previous.centerChannel === current.centerChannel &&
                            previous.controlChannel === current.controlChannel &&
                            previous.bandwidth === current.bandwidth &&
                            previous.band === current.band &&
                            previous.event === current.event &&
                            previous.timeEnd === current.timeStart) {

                            // 合併：延長前一個條目的timeEnd
                            previous.timeEnd = current.timeEnd;
                            continue;
                        }
                    }

                    // 無法合併，添加新條目
                    optimizedResults.push(current);
                }

                return optimizedResults;
            }

            return [];
        };

        const wifiDetectPayload = ['node_type', 'band', 'radio_status', 'txop', 'ifname', 'data_time', 'obss', 'is_mainfh', 'nopkt', 'nocat'];
        const wifiDetectQueryParams = {
            db: "wifi_detect",
            starttime: nowTimestamp - 60 * 60 * 24,
            endtime: nowTimestamp,
            content: wifiDetectPayload.join(';'),
            filter: `node_mac>txt>${mac}>0`,
        };
        const wifiDetectQueryString = new URLSearchParams(wifiDetectQueryParams).toString();
        const fetchWifiDetectData = fetch(`/get_diag_raw_data.cgi?${wifiDetectQueryString}`)
            .then(res => res.text())
            .then(text => { try { return JSON.parse(text); } catch(e) { console.warn('Invalid JSON (wifiDetect):', text); return {contents: []}; } })
            .then(data => {
                if (typeof data.contents !== 'undefined' && data.contents.length > 0) {
                    return data.contents.map((entry, index) => {
                        return {
                            'node_type': entry[wifiDetectPayload.indexOf('node_type')],
                            'band': entry[wifiDetectPayload.indexOf('band')],
                            'radio_status': entry[wifiDetectPayload.indexOf('radio_status')],
                            'txop': entry[wifiDetectPayload.indexOf('txop')],
                            'ifname': entry[wifiDetectPayload.indexOf('ifname')],
                            'data_time': new Date(Number(entry[wifiDetectPayload.indexOf('data_time')]) * 1000),
                            'obss': entry[wifiDetectPayload.indexOf('obss')],
                            'is_mainfh': entry[wifiDetectPayload.indexOf('is_mainfh')] === "1",
                            'nopkt': entry[wifiDetectPayload.indexOf('nopkt')],
                            'nocat': entry[wifiDetectPayload.indexOf('nocat')],
                        };
                    });
                } else {
                    return []
                }
            })
            .then(data => {
                if (data.length === 0) return data;
                const groupedByBand = {};

                const bands = [...new Set(data.map(item => item.band))];
                const filteredData = [];
                for (const band of bands) {
                    const bandData = data.filter(item => item.band === band);
                    const matched = bandData.filter(item => item.is_mainfh);
                    if (matched.length > 0) {
                        filteredData.push(...matched);
                    } else {
                        // fallback：該 band 沒有 is_mainfh 的資料，取 ifname 無 . 後綴的 base interface
                        filteredData.push(...bandData.filter(item => !item.ifname.includes('.')));
                    }
                }

                // 按頻段分組
                // db band keys are per radio: the first radio of a frequency
                // class uses the bare class ("5G") and each extra radio gets an
                // ordinal suffix ("5G1" = second 5G radio). getWifiDetectBandKey()
                // is what turns a showBand value into the matching key.
                for (const entry of filteredData) {
                    if (!groupedByBand[entry.band]) {
                        groupedByBand[entry.band] = [];
                    }
                    groupedByBand[entry.band].push(entry);
                }

                const result = {};

                for (const band in groupedByBand) {
                    const sortedData = groupedByBand[band].sort((a, b) => new Date(a.data_time) - new Date(b.data_time));

                    // 處理 radio_status 變化
                    const radioStatusSummaries = [];
                    if (sortedData.length > 0) {
                        let currentRadioStatus = sortedData[0].radio_status;
                        let radioStartTime = sortedData[0].data_time;

                        for (let i = 1; i < sortedData.length; i++) {
                            const {radio_status, data_time} = sortedData[i];
                            if (radio_status !== currentRadioStatus) {
                                // 狀態改變，記錄前一個狀態段（結束時間是當前資料的時間）
                                radioStatusSummaries.push({
                                    radio_status: currentRadioStatus,
                                    start_time: formatDate(radioStartTime),
                                    end_time: formatDate(data_time)  // 使用下一筆資料的時間作為結束時間
                                });
                                currentRadioStatus = radio_status;
                                radioStartTime = data_time;
                            }
                        }
                        // 添加最後一個狀態段（結束時間是最後一筆資料的時間）
                        radioStatusSummaries.push({
                            radio_status: currentRadioStatus,
                            start_time: formatDate(radioStartTime),
                            end_time: formatDate(sortedData[sortedData.length - 1].data_time)
                        });
                    }

                    // 過濾掉重複的 timestamp，只保留每個 timestamp 的第一筆資料
                    const uniqueTimestamps = new Map();
                    sortedData.forEach(entry => {
                        const timestamp = formatDate(entry.data_time);
                        if (!uniqueTimestamps.has(timestamp)) {
                            uniqueTimestamps.set(timestamp, {
                                txop: entry.txop,
                                obss: entry.obss,
                                nopkt: entry.nopkt,
                                nocat: entry.nocat,
                                timestamp: timestamp,
                            });
                        }
                    });

                    const txopSummaries = Array.from(uniqueTimestamps.values());

                    // 將兩種狀態分別存儲
                    result[band] = {
                        radio_status_changes: radioStatusSummaries,
                        txop_changes: txopSummaries
                    };
                }
                return result;
            })


        const groupBySampling = (data, samplingMs) => {
            const grouped = data.reduce((acc, item) => {
                const time = item.event_time;
                const samplingKey = Math.floor(time.getTime() / samplingMs) * samplingMs;

                if (!acc[samplingKey]) {
                    acc[samplingKey] = [];
                }
                acc[samplingKey].push(item);
                return acc;
            }, {});

            return Object.entries(grouped).map(([samplingKey, items]) => {
                const bandGroups = items.reduce((bandAcc, item) => {
                    const band = item.band || 'Unknown';
                    if (!bandAcc[band]) {
                        bandAcc[band] = [];
                    }
                    bandAcc[band].push(item);
                    return bandAcc;
                }, {});

                const channelsByBand = {};
                Object.entries(bandGroups).forEach(([band, bandItems]) => {
                    const channelGroups = bandItems.reduce((channelAcc, item) => {
                        const channel = item.channel;
                        if (!channelAcc[channel]) {
                            channelAcc[channel] = [];
                        }
                        channelAcc[channel].push(item);
                        return channelAcc;
                    }, {});

                    channelsByBand[band] = Object.entries(channelGroups).map(([channel, channelItems]) => {
                        const wlanUtilValues = channelItems.map(item => parseFloat(item.wlan_util)).filter(val => !isNaN(val));
                        const nonwlanUtilValues = channelItems.map(item => parseFloat(item.nonwlan_util)).filter(val => !isNaN(val));
                        const totalUtilValues = channelItems.map(item => parseFloat(item.total_util)).filter(val => !isNaN(val));
                        const interfererTypes = channelItems.map(item => item.interferer_type).filter(type => type !== "-1");
                        const interfererUtils = channelItems.map(item => item.interferer_util).filter(type => type !== "-1");

                        return {
                            channel: channel,
                            band: band,
                            first_wlan_util: wlanUtilValues.length > 0 ? wlanUtilValues[0] : 0,
                            first_nonwlan_util: nonwlanUtilValues.length > 0 ? nonwlanUtilValues[0] : 0,
                            first_total_util: totalUtilValues.length > 0 ? totalUtilValues[0] : 0,
                            interferer_type: interfererTypes,
                            interferer_utils: interfererUtils,
                            items: channelItems,
                            count: channelItems.length
                        };
                    }).sort((a, b) => parseInt(a.channel) - parseInt(b.channel));
                });

                if (!channelsByBand['2G']) channelsByBand['2G'] = [];
                if (!channelsByBand['5G']) channelsByBand['5G'] = [];
                if (!channelsByBand['6G']) channelsByBand['6G'] = [];

                return {
                    timeStart: new Date(parseInt(samplingKey)),
                    timeEnd: new Date(parseInt(samplingKey) + samplingMs),
                    channels: channelsByBand,
                    total_count: items.length
                };
            }).sort((a, b) => a.timeStart - b.timeStart);
        };

        const fetchInterferenceDataGeneric = async (dbType) => {
            const isAiriq = dbType === 'airiq';
            const sampling = isAiriq ? 60 : 60 * 3;
            const allInterferenceData = [];

            const basePayload = ['event_time', 'channel', 'wlan_util', 'nonwlan_util', 'total_util'];
            const interferencePayload = isAiriq
                ? [...basePayload, 'interferer_type', 'interferer_util']
                : [...basePayload, 'band'];

            const interferenceQueryParams = {
                db: `${dbType}_event`,
                ts: nowTimestamp,
                duration: sampling,
                point: 60 * 24,
                duration_column_name: "event_time",
                content: interferencePayload.join(';'),
                filter: `node_mac>txt>${mac}>0`,
            };

            const interferenceQueryString = new URLSearchParams(interferenceQueryParams).toString();
            const url = `/get_diag_content_data.cgi?${interferenceQueryString}`;

            try {
                const response = await fetch(url);
                const text = await response.text();
                let data;
                try {
                    data = JSON.parse(text);
                } catch(e) {
                    console.warn(`Invalid JSON (${dbType}):`, text);
                    data = {contents: []};
                }

                if (data.contents && data.contents.length > 0) {
                    const processedData = data.contents.map(entry => ({
                        event_time: new Date(entry[interferencePayload.indexOf("event_time")] * 1000),
                        channel: entry[interferencePayload.indexOf("channel")],
                        wlan_util: entry[interferencePayload.indexOf("wlan_util")],
                        nonwlan_util: entry[interferencePayload.indexOf("nonwlan_util")],
                        total_util: entry[interferencePayload.indexOf("total_util")],
                        interferer_type: entry[interferencePayload.indexOf("interferer_type")] || "-1",
                        interferer_util: entry[interferencePayload.indexOf("interferer_util")] || "-1",
                        band: entry[interferencePayload.indexOf("band")] ?
                            entry[interferencePayload.indexOf("band")] :
                            entry[interferencePayload.indexOf("channel")] <= 14 ? '2G' :
                                (entry[interferencePayload.indexOf("channel")] >= 32 ? '5G' : 'Unknown'),
                    }));
                    allInterferenceData.push(...processedData);
                }
            } catch (err) {
                console.error("fetch error:", err);
            }

            return groupBySampling(allInterferenceData, sampling * 1000);
        };

        const fetchInterferenceData = () => fetchInterferenceDataGeneric('airiq');
        const fetchInterferenceCiscanData = () => fetchInterferenceDataGeneric('ciscan');

        const dfsPayload = ['node_type', 'dfs_info', 'data_time'];
        const dfsQueryParams = {
            db: "wifi_dfs",
            starttime: nowTimestamp - 60 * 60 * 24,
            endtime: nowTimestamp,
            content: dfsPayload.join(';'),
            filter: `node_mac>txt>${mac}>0`,
        };
        const dfsQueryString = new URLSearchParams(dfsQueryParams).toString();
        const fetchDfsData = fetch(`/get_diag_raw_data.cgi?${dfsQueryString}`)
            .then(res => res.text())
            .then(text => { try { return JSON.parse(text); } catch(e) { console.warn('Invalid JSON (dfs):', text); return {contents: []}; } })
            .then(data => {
                if (typeof data.contents !== 'undefined' && data.contents.length > 0) {
                    return data.contents.map((entry, index) => {
                        return {
                            'node_type': entry[0],
                            'dfs_info': entry[1],
                            'data_time': new Date(Number(entry[2]) * 1000),
                        };
                    });
                } else {
                    return []
                }
            }).then(data => {
                function parseDataSafely(str) {
                    try {
                        return str.split(':').map((item, index) => {
                            const parts = item.split(',');
                            if (parts.length !== 3) {
                                return null;
                            }
                            return {
                                channel: parseInt(parts[0]) || parts[0],
                                action: parts[1],
                                minute: parseInt(parts[2])
                            };
                        }).filter(item => item !== null);
                    } catch (error) {
                        console.error('parse error:', error);
                        return [];
                    }
                }

                const results = [];
                for (const entry of data) {
                    const dfsInfoParsed = parseDataSafely(entry.dfs_info);
                    for (const dfs of dfsInfoParsed) {
                        if (dfs.action == "inactive") {
                            results.push({
                                timeStart: formatDate(entry.data_time),
                                timeEnd: formatDate(new Date(entry.data_time.getTime() + dfs.minute * 60 * 1000)),
                                channel: dfs.channel,
                                band: '5G',
                            });
                        }
                    }
                }
                return results;
            })

        const sysPayload = ['node_type', 'data_time'];
        const sysQueryParams = {
            db: "sys_setting",
            starttime: nowTimestamp - 60 * 60 * 24,
            endtime: nowTimestamp,
            content: sysPayload.join(';'),
            filter: `node_mac>txt>${mac}>0`,
        };
        const sysQueryString = new URLSearchParams(sysQueryParams).toString();
        const fetchSysData = fetch(`/get_diag_raw_data.cgi?${sysQueryString}`)
            .then(res => res.text())
            .then(text => { try { return JSON.parse(text); } catch(e) { console.warn('Invalid JSON (sys):', text); return {contents: []}; } })
            .then(data => {
                if (typeof data.contents !== 'undefined' && data.contents.length > 0) {
                    return data.contents.map((entry, index) => {
                        return {
                            'node_type': entry[0],
                            'data_time': new Date(Number(entry[1]) * 1000),
                            'timestamp': formatDate(new Date(Number(entry[1]) * 1000)),
                        };
                    });
                } else {
                    return []
                }
            })

        const _nvram = async () => {
            const data = await httpApi.nvramGet(["airiq_enable", "ciscan_enable"], true);
            return {
                airiq_enable: data.airiq_enable === "1",
                ciscan_enable: data.ciscan_enable === "1",
            }
        }


        await Promise.all([
            fetchConnectData(),
            fetchWifiDetectData,
            fetchDfsData,
            fetchSysData,
            _nvram(),
            this.airiq_support ? fetchInterferenceData() : Promise.resolve(undefined),
            this.ciscan_monitor_support ? fetchInterferenceCiscanData() : Promise.resolve(undefined),
        ]).then(values => {
            const [chartData, wifiDetect, dfsData, sysData, _nvram, interferenceData = [], interferenceCiscanData = []] = values;

            this.dfsData = dfsData;
            this.sysData = sysData;

            this.interferenceEnabled = this.resolveInterferenceEnabled(_nvram);
            this.applyInterferenceToggleState();
            this.wifiDetect = wifiDetect;

            const result = [];

            function toDateISO(str) {
                return new Date(str.replace(/\//g, '-').replace(' ', 'T'));
            }

            for (const entry of chartData) {
                let band = entry.band;
                if (band.toUpperCase().startsWith("5G")) {
                    band = '5G'
                } else if (band.toUpperCase().startsWith("6G")) {
                    band = '6G'
                }
                const aStart = toDateISO(entry.timeStart);
                const aEnd = toDateISO(entry.timeEnd);
                const slices = wifiDetect[band]?.radio_status_changes || [];
                let currentStart = aStart;

                for (const slice of slices) {
                    if (slice.radio_status !== '1') {
                        const bStart = toDateISO(slice.start_time);
                        const bEnd = toDateISO(slice.end_time);

                        if (bEnd <= aStart || bStart >= aEnd) continue; // 無交集

                        // 前段
                        if (bStart > currentStart) {
                            result.push({
                                ...entry,
                                timeStart: formatDate(currentStart),
                                timeEnd: formatDate(bStart)
                            });
                        }

                        // 插入 B 段
                        result.push({
                            ...entry,
                            radio_status: slice.radio_status,
                            timeStart: formatDate(bStart),
                            timeEnd: formatDate(bEnd)
                        });

                        currentStart = bEnd;
                    }
                }

                // 後段
                if (currentStart < aEnd) {
                    result.push({
                        ...entry,
                        timeStart: formatDate(currentStart),
                        timeEnd: formatDate(aEnd)
                    });
                }
            }
            this.chartData = result;
            this.interferenceData = interferenceData;
            this.interferenceCiscanData = interferenceCiscanData;
        });
    }

    // Compact card → open the full WiFi Insight view in a full-screen modal.
    // Creates a fresh, full (non-compact) instance each time, mirroring the
    // dashboard's native Bootstrap modal pattern (showSpeedTest / addCard).
    openFullModal() {
        const modalEl = document.createElement('div');
        modalEl.className = 'modal fade';
        modalEl.innerHTML = `
            <div class="modal-dialog modal-xl modal-xxl modal-fullscreen-lg-down">
                <div class="modal-content">
                    <div class="modal-header wifi-channel-panel wifi-modal-header">
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
                    </div>
                    <div class="modal-body"></div>
                </div>
            </div>`;
        document.body.appendChild(modalEl);

        const full = new WiFiInterferenceChart(this.mac);
        const body = modalEl.querySelector('.modal-body');
        const modal = new bootstrap.Modal(modalEl);

        // Mount the element first so it is in the DOM, but defer init() (which
        // builds the Chart.js charts) until the modal has finished animating in —
        // otherwise the charts are created while the container is hidden/0-width
        // and Chart.js locks them to 0x0.
        body.append(full.render());

        // Lift the panel's own card-header up into the modal header so the title,
        // centered band picker, and detect toggle read as the modal header.
        // Ops stay in card-footer. The moved node keeps its bound handlers;
        // modal-header carries `wifi-channel-panel` for scoped styles.
        const modalHeader = modalEl.querySelector('.modal-header');
        const cardHeader = full.element.querySelector('.card-header');
        if (cardHeader && modalHeader) {
            cardHeader.classList.add('wifi-modal-cardheader');
            modalHeader.insertBefore(cardHeader, modalHeader.querySelector('.btn-close'));
            // init() runs later (on shown.bs.modal) and resolves header children
            // such as #interference_toggle through getCachedElement(), which
            // scopes to full.element — the header is no longer in there.
            full.liftedHeader = cardHeader;
        }

        modalEl.addEventListener('shown.bs.modal', () => {
            full.init().catch(error => {
                console.error('Failed to initialize full WiFi interference chart:', error);
                body.textContent = 'Failed to load WiFi Insight';
            });
        }, { once: true });

        modalEl.addEventListener('hidden.bs.modal', () => {
            try { full.close(); } catch (e) { /* already cleaned up */ }
            modal.dispose();
            modalEl.remove();
        });

        modal.show();
    }

    render() {
        return this.element
    }

    // Clean up all event handlers
    cleanupEventHandlers() {
        for (const [key, {element, event, handler}] of this.eventHandlers) {
            element.removeEventListener(event, handler);
        }
        this.eventHandlers.clear();
        this.domCache.clear();
    }

    close() {
        // Stop auto refresh
        this.stopAutoRefresh();

        // Clean up chart instance
        if (this.chartInstance) {
            try {
                this.chartInstance.destroy();
            } catch (error) {
                console.warn('Error destroying chart instance:', error);
            }
            this.chartInstance = null;
        }

        // Clean up Inband chart instance
        if (this.inbandChartInstance) {
            try {
                this.inbandChartInstance.destroy();
            } catch (error) {
                console.warn('Error destroying InBand chart instance:', error);
            }
            this.inbandChartInstance = null;
        }

        // Clean up event handlers and cache
        this.cleanupEventHandlers();

        // Remove DOM element
        this.element.remove();

        // Reset initialization flag
        this.isInitialized = false;

        WiFiInterferenceChart.instances.delete(this);
    }
}

/**
 * Ethernet ports status view — replaces the legacy iframe to router_status.asp.
 * Re-renders the same DOM structure that was rendered inside #phy_ports there,
 * so existing networkMap.css styles (.port_status_bg / .port_icon / ...) apply
 * unchanged. Polls httpApi.get_port_status_array every `pollInterval` ms.
 *
 * Usage:
 *   const view = new EthernetPortsView('#phy_ports', { onHint: showFn });
 *   view.start();
 *   // later: view.stop();
 */
export class EthernetPortsView {
    constructor(target, options = {}) {
        this.target = (typeof target === 'string') ? document.querySelector(target) : target;
        this.onHint = options.onHint || null;
        this.pollInterval = options.pollInterval || 3000;
        // autoRefresh:false → 只在 start()/refresh() 被呼叫時抓一次，不自我重排輪詢。
        // 供 dashboard 改成「手動 reload 按鈕才更新」使用；預設 true 維持舊行為。
        this.autoRefresh = options.autoRefresh !== false;
        this.timer = null;
        this._stopped = false;
    }

    start() {
        this._stopped = false;
        this._tick();
    }

    // 手動抓一次並重繪（autoRefresh 關閉時給 reload 按鈕呼叫）。
    // onDone：可選；reload 完成態綁定用。
    refresh(onDone) {
        this._stopped = false;
        this._onRefreshDone = typeof onDone === 'function' ? onDone : null;
        this._tick();
    }

    stop() {
        this._stopped = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this._finishRefresh();
    }

    _finishRefresh() {
        if (typeof this._onRefreshDone === 'function') {
            const cb = this._onRefreshDone;
            this._onRefreshDone = null;
            try {
                cb();
            } catch (e) {}
        }
    }

    _tick() {
        if (this._stopped || !this.target) {
            this._finishRefresh();
            return;
        }
        const api = window.httpApi;
        if (!api || typeof api.get_port_status_array !== 'function') {
            this._scheduleNext();
            this._finishRefresh();
            return;
        }
        if (typeof window.isSupport === 'function' && !window.isSupport('NEW_PHYMAP')) {
            this.target.style.display = 'none';
            this._finishRefresh();
            return;
        }
        const capMac = api.hookGet && api.hookGet('get_lan_hwaddr') ? api.hookGet('get_lan_hwaddr') : '';
        api.get_port_status_array(capMac, (port_info) => {
            if (this._stopped) {
                this._finishRefresh();
                return;
            }
            this._render(port_info || {});
            this._scheduleNext();
            this._finishRefresh();
        });
    }

    _scheduleNext() {
        if (this._stopped || !this.autoRefresh) return;
        this.timer = setTimeout(() => this._tick(), this.pollInterval);
    }

    _render(port_info) {
        const target = this.target;
        if (!target) return;
        if (!port_info || Object.keys(port_info).length === 0) {
            target.style.display = 'none';
            return;
        }
        target.style.display = '';
        target.innerHTML = '';

        const errorPortList = [];
        let showPoeStatusDesc = false;

        // Flatten WAN + LAN preserving original order so the tiles read
        // left-to-right top-to-bottom in firmware port order.
        const allPorts = [];
        ['WAN', 'LAN'].forEach((label) => {
            const arr = port_info[label];
            if (!Array.isArray(arr)) return;
            arr.forEach((p) => allPorts.push({ label, port: p }));
        });


        allPorts.forEach(({ label, port }) => {
            const cap = port.cap_support || {};
            if (cap.INTRAMODULE) return;
            let allCapFalse = true;
            for (const k in cap) { if (cap[k]) { allCapFalse = false; break; } }
            if (allCapFalse) return;

            // Determine port state.
            let state = 'unplug';
            if (port.is_on == '1') {
                state = port.link_rate_status == '1' ? 'conn' : 'warn';
            } else if (port.is_on == '0' && cap.USB && port.devices) {
                state = 'conn';
            }

            // Label text: prefer ui_display, otherwise compose from speed + port name.
            const speedTag = (port.special_port_name && port.special_port_name !== '') ? port.special_port_name : '';
            const portName = port.label_port_name || '';
            let labelText = '';
            if (port.ui_display && port.ui_display !== '') {
                labelText = port.ui_display;
            } else if (cap.USB) {
                // For USB: prefer max_rate_text like "USB3.0"
                labelText = port.max_rate_text || speedTag || portName;
            } else {
                labelText = (speedTag && portName) ? `${speedTag} ${portName}` : (speedTag || portName);
            }

            // Tile DOM
            const tile = document.createElement('div');
            tile.className = 'eth-port-tile';
            tile.dataset.state = state;
            tile.dataset.cap = cap.USB ? 'usb' : 'eth';
            if (port.link_rate_text) tile.title = port.link_rate_text;

            const iconWrap = document.createElement('div');
            iconWrap.className = 'eth-port-tile-icon-wrap';

            const icon = document.createElement('span');
            icon.className = 'wrt-icon icon-size-24 ' + (cap.USB ? 'icon-usb-port' : 'icon-ethernet-port');
            icon.setAttribute('aria-hidden', 'true');
            iconWrap.appendChild(icon);

            // Link-active dot (top-right) — only when fully connected.
            if (state === 'conn') {
                const dot = document.createElement('span');
                dot.className = 'eth-port-tile-dot';
                iconWrap.appendChild(dot);
            }

            // PoE bottom-right marker
            if (cap.POE) {
                showPoeStatusDesc = true;
                const poeDot = document.createElement('span');
                const poeLink = port.poe_info && port.poe_info.poe_link;
                poeDot.className = 'eth-port-tile-poe-dot ' + (poeLink == '1' ? 'poe_en' : 'poe_dis');
                iconWrap.appendChild(poeDot);
            }

            // WAN globe overlay (bottom-right) — for any port capable of WAN duty.
            if (cap.WAN || cap.WANAUTO) {
                const globeWrap = document.createElement('span');
                globeWrap.className = 'eth-port-tile-wan-globe';
                const globe = document.createElement('span');
                globe.className = 'eth-port-tile-wan-globe-icon';
                globeWrap.appendChild(globe);
                iconWrap.appendChild(globeWrap);
            }

            tile.appendChild(iconWrap);

            const labelEl = document.createElement('div');
            labelEl.className = 'eth-port-tile-label';
            labelEl.textContent = labelText;
            tile.appendChild(labelEl);

            target.appendChild(tile);

            if (port.link_rate_status != '1' && port.is_on == '1') {
                errorPortList.push(port);
            }
        });

        // Toggle PoE legend rows.
        document.querySelectorAll('.poe_status_desc_cntr').forEach((el) => {
            if (showPoeStatusDesc) el.removeAttribute('hidden');
            else el.setAttribute('hidden', '');
        });

        // Trigger external hint handler when any port is in error state.
        if (errorPortList.length > 0 && typeof this.onHint === 'function') {
            this.onHint(errorPortList);
        }
    }
}
