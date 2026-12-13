(function () {
	const root = document.querySelector(".card-network-map-root");
	if (!root || root.dataset.nmMapInteractiveBound === "1") return;
	root.dataset.nmMapInteractiveBound = "1";

	root.addEventListener("click", function (e) {
		const a = e.target.closest("a.nm-panel-footer-link, a.nm-list-stack__action");
		if (!a || !root.contains(a)) return;
		const href = (a.getAttribute("href") || "").trim();
		if (href === "#" || href === "") e.preventDefault();
	});

	function readSplitGapPx(split) {
		if (!split) return 17;
		const cs = window.getComputedStyle(split);
		let g = parseFloat(cs.columnGap);
		if (!isNaN(g)) return g;
		g = parseFloat(cs.gap);
		if (!isNaN(g)) return g;
		return 17;
	}

	function isNmSplitUnifiedStacked(split) {
		if (!split) return false;
		try {
			return window.getComputedStyle(split).flexDirection === "column";
		} catch (e) {
			return false;
		}
	}

	function refreshTopologyPipeFill(host) {
		if (!host) return;
		const fill = host.querySelector(".nm-join-pipe__fill");
		if (!fill || typeof fill.getTotalLength !== "function") return;
		let len = 0;
		try {
			len = fill.getTotalLength();
		} catch (e) {
			return;
		}
		if (len < 0.5) return;
		const st = host.getAttribute("data-nm-link-status") || "idle";
		const dashLen = len.toFixed(2);
		if (st === "connecting") {
			fill.style.transition = "none";
			fill.style.strokeDasharray = "22 " + Math.max(len * 2, 100).toFixed(2);
			fill.style.strokeDashoffset = "0";
		} else {
			fill.style.transition = "stroke-dashoffset 0.95s cubic-bezier(0.22, 1, 0.32, 1), stroke 0.42s ease";
			fill.style.strokeDasharray = dashLen;
			fill.style.strokeDashoffset = st === "success" || st === "error" ? "0" : dashLen;
		}
	}

	function updateNmVerticalPipe(host) {
		if (!host) return;
		const paths = host.querySelectorAll(".nm-join-pipe__path");
		if (!paths.length) return;
		const W = host.clientWidth;
		const H = host.clientHeight;
		if (W < 1 || H < 1) return;
		const cx = W / 2;
		const d = "M " + cx + " 0 L " + cx + " " + H;
		paths.forEach(function (p) {
			p.setAttribute("d", d);
		});
		window.requestAnimationFrame(function () {
			refreshTopologyPipeFill(host);
		});
	}

	function updateNmDualWanMergeHub(rootEl) {
		if (!rootEl) return;
		const host = rootEl.querySelector(".nm-demo-wan-uplink-hub");
		if (!host) return;
		const base = host.querySelector(".nm-demo-wan-merge-base");
		const branches = host.querySelectorAll(".nm-demo-wan-merge-branch");
		const hostRect = host.getBoundingClientRect();
		if (hostRect.width < 1 || hostRect.height < 1) return;

		const centerX = hostRect.width / 2;
		const endY = hostRect.height;
		const samplePaths = host.querySelectorAll(".nm-join-pipe__path");
		let maxStroke = 0;
		samplePaths.forEach(function (p) {
			const sw = parseFloat(window.getComputedStyle(p).strokeWidth);
			if (!isNaN(sw) && sw > maxStroke) maxStroke = sw;
		});
		if (maxStroke <= 0) maxStroke = 8;
		const capInsetTop = maxStroke / 2;
		const capInsetBottom = maxStroke / 2;
		const startY = capInsetTop;
		const finishY = endY - capInsetBottom;
		const mergeY = Math.max(12, Math.min(endY - 1, (startY + finishY) / 2));

		const primaryCard = rootEl.querySelector("#nm_internet_section");
		const secondaryCard = rootEl.querySelector("#nm_internet_section_secondary");
		const sourceXOf = function (card) {
			if (!card) return centerX;
			const r = card.getBoundingClientRect();
			return (r.left - hostRect.left) + (r.width / 2);
		};
		const primaryX = sourceXOf(primaryCard);
		const secondaryX = sourceXOf(secondaryCard);
		const isSingle = rootEl.getAttribute("data-nm-wan-layout") === "single";

		const primaryBranch = host.querySelector('.nm-demo-wan-merge-branch[data-nm-wan-merge-role="primary"]');
		const secondaryBranch = host.querySelector('.nm-demo-wan-merge-branch[data-nm-wan-merge-role="secondary"]');
		const liveStates = ["success", "connecting"];
		const primaryStatus = primaryBranch ? primaryBranch.getAttribute("data-nm-link-status") : "idle";
		const secondaryStatus = secondaryBranch ? secondaryBranch.getAttribute("data-nm-link-status") : "idle";
		const secondaryOwnsStem = !isSingle
			&& liveStates.indexOf(primaryStatus) === -1
			&& liveStates.indexOf(secondaryStatus) !== -1;

		if (base) {
			const baseSubpaths = [
				"M " + primaryX + " " + startY + " L " + primaryX + " " + mergeY + " L " + centerX + " " + mergeY
			];
			if (!isSingle) {
				baseSubpaths.push("M " + secondaryX + " " + startY + " L " + secondaryX + " " + mergeY + " L " + centerX + " " + mergeY);
			}
			baseSubpaths.push("M " + centerX + " " + mergeY + " L " + centerX + " " + finishY);
			const baseD = baseSubpaths.join(" ");
			base.querySelectorAll(".nm-join-pipe__path").forEach(function (path) {
				path.setAttribute("d", baseD);
			});
		}

		branches.forEach(function (branch) {
			const role = branch.getAttribute("data-nm-wan-merge-role") || "primary";
			const sourceX = role === "secondary" ? secondaryX : primaryX;
			const ownsStem = role === "secondary" ? secondaryOwnsStem : !secondaryOwnsStem;
			const parts = [
				"M " + sourceX + " " + startY,
				"L " + sourceX + " " + mergeY,
				"L " + centerX + " " + mergeY
			];
			if (ownsStem) {
				parts.push("L " + centerX + " " + finishY);
			}
			const branchD = parts.join(" ");
			branch.querySelectorAll(".nm-join-pipe__path").forEach(function (path) {
				path.setAttribute("d", branchD);
			});
			window.requestAnimationFrame(function () {
				refreshTopologyPipeFill(branch);
			});
		});
	}

	function bindNmVerticalJoinPipes(rootEl) {
		const wan = rootEl.querySelector('[data-nm-topology-segment="wan-uplink"]:not(.nm-demo-wan-merge-branch)');
		const stem = rootEl.querySelector('[data-nm-topology-leg="router-stem"]');
		[wan, stem].forEach(function (el) {
			if (!el) return;
			updateNmVerticalPipe(el);
			if (typeof ResizeObserver !== "undefined") {
				const ro = new ResizeObserver(function () {
					updateNmVerticalPipe(el);
				});
				ro.observe(el);
			}
		});

		const mergeHub = rootEl.querySelector(".nm-demo-wan-uplink-hub");
		if (mergeHub) {
			updateNmDualWanMergeHub(rootEl);
			rootEl.nmRefreshDualWanMerge = function () {
				updateNmDualWanMergeHub(rootEl);
			};
			if (typeof ResizeObserver !== "undefined") {
				const ro = new ResizeObserver(function () {
					updateNmDualWanMergeHub(rootEl);
				});
				ro.observe(mergeHub);
				const primary = rootEl.querySelector("#nm_internet_section");
				const secondary = rootEl.querySelector("#nm_internet_section_secondary");
				if (primary) ro.observe(primary);
				if (secondary) ro.observe(secondary);
			}
		}
	}

	function updateNmJoinBranchPipe(split) {
		if (!split || !split.classList.contains("nm-split--unified-btns")) return;
		const branch = split.querySelector(":scope > .nm-join-branch");
		if (!branch) return;
		const paths = branch.querySelectorAll(".nm-join-pipe__path");
		const W = branch.clientWidth;
		const H = branch.clientHeight;
		if (W < 1 || H < 1) return;
		const mapRoot = split.closest(".card-network-map-root");
		const rs = mapRoot ? window.getComputedStyle(mapRoot) : window.getComputedStyle(document.documentElement);
		let stemV = parseFloat(rs.getPropertyValue("--nm-join-stem-v"));
		if (isNaN(stemV)) stemV = 16;
		const cx = W / 2;
		const j = stemV;
		let d;
		if (isNmSplitUnifiedStacked(split)) {
			d = "M " + cx + " " + j + " L " + cx + " " + H;
		} else {
			const mainPx = parseFloat(split.style.getPropertyValue("--nm-tree-main-px"));
			const gapPx = parseFloat(split.style.getPropertyValue("--nm-tree-gap-px"));
			const sidePx = parseFloat(split.style.getPropertyValue("--nm-tree-side-px"));
			const gap = readSplitGapPx(split);
			const sideDefault = 86;
			let lx = (W - gap - sideDefault) / 2;
			let rx = W - sideDefault / 2;
			if (!isNaN(mainPx) && mainPx > 0 && !isNaN(gapPx) && !isNaN(sidePx) && sidePx > 0) {
				lx = mainPx / 2;
				rx = mainPx + gapPx + sidePx / 2;
			}
			d =
				"M " + cx + " " + j +
				" L " + lx + " " + j + " L " + lx + " " + H +
				" M " + cx + " " + j +
				" L " + rx + " " + j + " L " + rx + " " + H;
		}
		paths.forEach(function (p) {
			p.setAttribute("d", d);
		});
		window.requestAnimationFrame(function () {
			refreshTopologyPipeFill(branch);
		});
	}

	function syncNmUnifiedJoinBranch(split) {
		if (!split || !split.classList.contains("nm-split--unified-btns")) return;
		const main = split.querySelector(":scope > .nm-col-main");
		const side = split.querySelector(":scope > .nm-col-side");
		if (!main || !side) return;
		const gap = readSplitGapPx(split);
		split.style.setProperty("--nm-tree-main-px", main.offsetWidth + "px");
		split.style.setProperty("--nm-tree-side-px", side.offsetWidth + "px");
		split.style.setProperty("--nm-tree-gap-px", gap + "px");
		split.setAttribute("data-nm-join-measured", "1");
		updateNmJoinBranchPipe(split);
	}

	function scheduleNmUnifiedJoinBranch(split) {
		if (!split) return;
		if (split._nmJoinRaf) cancelAnimationFrame(split._nmJoinRaf);
		split._nmJoinRaf = requestAnimationFrame(function () {
			split._nmJoinRaf = 0;
			syncNmUnifiedJoinBranch(split);
			requestAnimationFrame(function () {
				syncNmUnifiedJoinBranch(split);
			});
		});
	}

	function bindNmUnifiedJoinBranch(split) {
		if (!split || split.dataset.nmJoinBranchBound === "1") return;
		split.dataset.nmJoinBranchBound = "1";
		split.nmScheduleJoinBranch = function () {
			scheduleNmUnifiedJoinBranch(split);
		};
		const main = split.querySelector(":scope > .nm-col-main");
		const side = split.querySelector(":scope > .nm-col-side");
		if (!main || !side) return;
		syncNmUnifiedJoinBranch(split);
		if (typeof ResizeObserver !== "undefined") {
			const ro = new ResizeObserver(function () {
				scheduleNmUnifiedJoinBranch(split);
			});
			ro.observe(split);
			ro.observe(main);
			ro.observe(side);
		}
	}

	function nmTopologySetLinkStatus(el, status) {
		if (!el || !status) return;
		el.setAttribute("data-nm-link-status", status);
		if (el.querySelector && el.querySelector(".nm-join-pipe__fill")) {
			window.requestAnimationFrame(function () {
				refreshTopologyPipeFill(el);
			});
		}
	}

	function collectNmTopologySegments(rootEl) {
		const list = [];
		const wanGroup = [];
		rootEl.querySelectorAll('[data-nm-topology-segment="wan-uplink"]').forEach(function (wan) {
			wanGroup.push(wan);
		});
		if (wanGroup.length) list.push(wanGroup);
		const stem = rootEl.querySelector('[data-nm-topology-leg="router-stem"]');
		if (stem) list.push([stem]);
		const branch = rootEl.querySelector('[data-nm-topology-segment="lan-split"]');
		if (branch) list.push([branch]);
		return list;
	}

	function initNmTopologyLinks(rootEl) {
		if (!rootEl || rootEl.dataset.nmTopologyLinksBound === "1") return;
		rootEl.dataset.nmTopologyLinksBound = "1";

		const segments = collectNmTopologySegments(rootEl);
		if (!segments.length) return;

		rootEl.nmTopologySetStatus = function (key, status) {
			let el = null;
			if (key === "wan" || key === "wan-uplink") {
				rootEl.querySelectorAll('[data-nm-topology-segment="wan-uplink"]').forEach(function (wanEl) {
					nmTopologySetLinkStatus(wanEl, status);
				});
				return;
			} else if (
				key === "lan-left-v" ||
				key === "lan-left-h" ||
				key === "lan-right-v" ||
				key === "lan-right-h"
			) {
				el = rootEl.querySelector('[data-nm-topology-leg="lan-split"]');
			} else {
				el = rootEl.querySelector('[data-nm-topology-leg="' + key + '"]');
			}
			nmTopologySetLinkStatus(el, status);
		};

		if (rootEl.getAttribute("data-nm-topology-animate") === "0") return;

		const reduceMotion =
			window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (reduceMotion) {
			segments.forEach(function (group) {
				group.forEach(function (seg) {
					nmTopologySetLinkStatus(seg, "success");
				});
			});
			return;
		}

		const connectMs = 540;
		const gapMs = 80;

		/* Each step checks data-nm-topology-animate: if an external caller (e.g.
		 * updateNmTopologyConnectionStatus detecting RE/MB idle or WAN error) sets it
		 * to "0", abort animation immediately so later setTimeout callbacks don't
		 * overwrite the real state (idle/error) back to success. */
		function runSegment(i) {
			if (i >= segments.length) return;
			if (rootEl.getAttribute("data-nm-topology-animate") === "0") return;
			const group = segments[i];
			group.forEach(function (seg) {
				nmTopologySetLinkStatus(seg, "connecting");
			});
			window.setTimeout(function () {
				if (rootEl.getAttribute("data-nm-topology-animate") === "0") return;
				group.forEach(function (seg) {
					nmTopologySetLinkStatus(seg, "success");
				});
				window.setTimeout(function () {
					runSegment(i + 1);
				}, gapMs);
			}, connectMs);
		}

		requestAnimationFrame(function () {
			runSegment(0);
		});
	}

	function syncInteractiveGroupExpandedSlot(group, activeEl) {
		let pills;
		if (group.hasAttribute("data-nm-map-unified-panels")) {
			pills = Array.prototype.slice.call(group.querySelectorAll("[data-nm-map-toolbar] > .nm-pill"));
		} else {
			pills = Array.prototype.filter.call(group.children, function (el) {
				return el && el.classList && el.classList.contains("nm-pill");
			});
		}
		if (pills.length !== 2) {
			group.removeAttribute("data-expanded-slot");
			return;
		}
		let idx = pills.indexOf(activeEl);
		if (idx < 0) idx = 0;
		group.setAttribute("data-expanded-slot", idx === 1 ? "2" : "1");
	}

	function pillsInNmToolbar(bar) {
		if (!bar) return [];
		return Array.prototype.filter.call(bar.children, function (el) {
			return el && el.classList && (el.classList.contains("nm-pill") || el.classList.contains("nm-round-60"));
		});
	}

	function isNmUnifiedStacked(splitEl) {
		try {
			return window.getComputedStyle(splitEl).flexDirection === "column";
		} catch (e) {
			return false;
		}
	}

	function bindUnifiedDevicesPluginGroup(group) {
		const devicesBar = group.querySelector('[data-nm-map-toolbar="devices"]');
		const pluginBar = group.querySelector('[data-nm-map-toolbar="plugin"]');
		const devicesItems = pillsInNmToolbar(devicesBar);
		const pluginItems = pillsInNmToolbar(pluginBar);
		if (!devicesItems.length || !pluginItems.length) return;

		const devicesPanelWrap = devicesBar && devicesBar.parentElement
			? devicesBar.parentElement.querySelector("[data-group-panels]")
			: null;
		const pluginPanelWrap = pluginBar && pluginBar.parentElement
			? pluginBar.parentElement.querySelector("[data-group-panels]")
			: null;

		const allItems = devicesItems.concat(pluginItems);
		let prevStacked = null;

		function setRowModeActive(activeEl) {
			allItems.forEach(function (item) { item.classList.remove("nm-overview-lead"); });
			allItems.forEach(function (item) {
				const active = item === activeEl;
				item.classList.toggle("is-active", active);
				item.classList.toggle("is-compact", !active);
				item.setAttribute("aria-expanded", active ? "true" : "false");
			});
			syncInteractiveGroupExpandedSlot(group, activeEl);
			const activePanelId = activeEl && activeEl.dataset ? activeEl.dataset.panel : "";
			group.querySelectorAll("[data-group-panels] .nm-group-panel[data-panel-id]").forEach(function (panel) {
				panel.classList.toggle("is-open", panel.dataset.panelId === activePanelId);
			});
			scheduleNmUnifiedJoinBranch(group);
		}

		function collapseRowMode() {
			allItems.forEach(function (item) {
				item.classList.remove("is-active");
				item.classList.add("is-compact");
				item.classList.remove("nm-overview-lead");
				item.setAttribute("aria-expanded", "false");
			});
			group.removeAttribute("data-expanded-slot");
			group.querySelectorAll("[data-group-panels] .nm-group-panel[data-panel-id]").forEach(function (panel) {
				panel.classList.remove("is-open");
			});
			scheduleNmUnifiedJoinBranch(group);
		}

		function setZoneActive(activeEl, zoneItems, panelWrap) {
			zoneItems.forEach(function (item) { item.classList.remove("nm-overview-lead"); });
			zoneItems.forEach(function (item) {
				const active = item === activeEl;
				item.classList.toggle("is-active", active);
				item.classList.toggle("is-compact", !active);
				item.setAttribute("aria-expanded", active ? "true" : "false");
			});
			group.removeAttribute("data-expanded-slot");
			if (panelWrap) {
				const activePanelId = activeEl && activeEl.dataset ? activeEl.dataset.panel : "";
				panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]").forEach(function (panel) {
					panel.classList.toggle("is-open", panel.dataset.panelId === activePanelId);
				});
			}
			scheduleNmUnifiedJoinBranch(group);
		}

		function collapseZone(zoneItems, panelWrap) {
			zoneItems.forEach(function (item) {
				item.classList.remove("is-active");
				item.classList.add("is-compact");
				item.classList.remove("nm-overview-lead");
				item.setAttribute("aria-expanded", "false");
			});
			group.removeAttribute("data-expanded-slot");
			if (panelWrap) {
				panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]").forEach(function (panel) {
					panel.classList.remove("is-open");
				});
			}
			scheduleNmUnifiedJoinBranch(group);
		}

		function syncUnifiedLayout() {
			const stacked = isNmUnifiedStacked(group);
			if (prevStacked === stacked && prevStacked !== null) return;
			prevStacked = stacked;
			if (stacked) {
				const global = allItems.find(function (x) { return x.classList.contains("is-active"); });
				const da = global && devicesItems.indexOf(global) >= 0 ? global : devicesItems[0];
				const pa = global && pluginItems.indexOf(global) >= 0 ? global : pluginItems[0];
				setZoneActive(da, devicesItems, devicesPanelWrap);
				setZoneActive(pa, pluginItems, pluginPanelWrap);
			} else {
				const da = devicesItems.find(function (x) { return x.classList.contains("is-active"); });
				const pa = pluginItems.find(function (x) { return x.classList.contains("is-active"); });
				setRowModeActive(da || pa || devicesItems[0]);
			}
			scheduleNmUnifiedJoinBranch(group);
		}

		function onPillActivate(item) {
			const isActive = item && item.classList && item.classList.contains("is-active");
			if (isNmUnifiedStacked(group)) {
				if (devicesItems.indexOf(item) >= 0) {
					if (isActive) collapseZone(devicesItems, devicesPanelWrap);
					else setZoneActive(item, devicesItems, devicesPanelWrap);
				} else if (pluginItems.indexOf(item) >= 0) {
					if (isActive) collapseZone(pluginItems, pluginPanelWrap);
					else setZoneActive(item, pluginItems, pluginPanelWrap);
				}
			} else {
				if (isActive) collapseRowMode();
				else setRowModeActive(item);
			}
			if (item && typeof item.scrollIntoView === "function") {
				try {
					if (isNmUnifiedStacked(group)) {
						requestAnimationFrame(function () {
							item.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
						});
					} else if (window.matchMedia && window.matchMedia("(max-width: 400px)").matches) {
						const routerShell = item.closest(".nm-map-node--router-tree > section.nm-card-shell");
						const btnRow = item.closest(".nm-map-btn-row");
						if (routerShell && btnRow && routerShell.contains(btnRow) && btnRow.parentElement === routerShell) {
							requestAnimationFrame(function () {
								item.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
							});
						}
					}
				} catch (e) { /* noop */ }
			}
		}

		requestAnimationFrame(function () {
			requestAnimationFrame(function () {
				prevStacked = null;
				syncUnifiedLayout();
			});
		});

		if (typeof ResizeObserver !== "undefined") {
			const ro = new ResizeObserver(function () {
				syncUnifiedLayout();
			});
			ro.observe(group);
		}

		allItems.forEach(function (item) {
			item.setAttribute("role", "button");
			item.setAttribute("tabindex", "0");
			item.addEventListener("click", function () { onPillActivate(item); });
			item.addEventListener("keydown", function (e) {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onPillActivate(item);
				}
			});
		});
	}

	function bindInteractiveGroup(group) {
		if (!group || group.dataset.groupBound === "1") return;
		group.dataset.groupBound = "1";

		if (group.hasAttribute("data-nm-map-unified-panels")) {
			bindUnifiedDevicesPluginGroup(group);
			return;
		}

		const items = Array.prototype.filter.call(group.children, function (el) {
			return el && el.classList && (el.classList.contains("nm-pill") || el.classList.contains("nm-round-60"));
		});
		if (items.length < 2) return;

		const unifiedRoot = group.closest("[data-nm-map-unified-panels]");
		let panels = [];
		if (unifiedRoot) {
			unifiedRoot.querySelectorAll("[data-group-panels]").forEach(function (wrap) {
				Array.prototype.forEach.call(wrap.querySelectorAll(".nm-group-panel[data-panel-id]"), function (p) {
					panels.push(p);
				});
			});
		} else {
			const panelWrap = group.parentElement ? group.parentElement.querySelector("[data-group-panels]") : null;
			panels = panelWrap ? Array.prototype.slice.call(panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]")) : [];
		}

		function setActive(activeEl) {
			const mapRootG = group.closest(".card-network-map-root");
			const wideOvPair = nmWideOverviewDesktopPair(mapRootG, group);
			items.forEach(function (item) { item.classList.remove("nm-overview-lead"); });
			items.forEach(function (item) {
				const active = item === activeEl;
				item.classList.toggle("is-active", active);
				if (wideOvPair) {
					item.classList.remove("is-compact");
				} else {
					item.classList.toggle("is-compact", !active);
				}
				item.setAttribute("aria-expanded", active ? "true" : "false");
			});
			syncInteractiveGroupExpandedSlot(group, activeEl);
			if (panels.length) {
				const activePanelId = activeEl && activeEl.dataset ? activeEl.dataset.panel : "";
				panels.forEach(function (panel) {
					panel.classList.toggle("is-open", panel.dataset.panelId === activePanelId);
				});
			}
			if (activeEl && typeof activeEl.scrollIntoView === "function" && window.matchMedia) {
				try {
					if (window.matchMedia("(max-width: 400px)").matches) {
						const routerShell = activeEl.closest(".nm-map-node--router-tree > section.nm-card-shell");
						const btnRow = activeEl.closest(".nm-map-btn-row");
						if (routerShell && btnRow && routerShell.contains(btnRow) && btnRow.parentElement === routerShell) {
							requestAnimationFrame(function () {
								activeEl.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
							});
						}
					}
				} catch (e) { /* noop */ }
			}
		}

		function collapseAll() {
			const mapRootC = group.closest(".card-network-map-root");
			const wideOvPairC = nmWideOverviewDesktopPair(mapRootC, group);
			items.forEach(function (item) {
				item.classList.remove("is-active");
				if (wideOvPairC) {
					item.classList.remove("is-compact");
				} else {
					item.classList.add("is-compact");
				}
				item.classList.remove("nm-overview-lead");
				item.setAttribute("aria-expanded", "false");
			});
			group.removeAttribute("data-expanded-slot");
			panels.forEach(function (panel) {
				panel.classList.remove("is-open");
			});
		}

		const initial = items.find(function (item) { return item.classList.contains("is-active"); });
		if (initial) {
			setActive(initial);
		} else if (!isNmDesktopPairRowGroup(group)) {
			setActive(items[0]);
		} else {
			const mapRootI = group.closest(".card-network-map-root");
			const keepCollapsedVisual = mapRootI && mapRootI.getAttribute("data-nm-overview-collapsed") === "1";
			items.forEach(function (item, idx) {
				item.classList.remove("is-active");
				if (keepCollapsedVisual) {
					item.classList.toggle("is-compact", idx !== 0);
					item.classList.toggle("nm-overview-lead", idx === 0);
				} else {
					item.classList.remove("is-compact", "nm-overview-lead");
				}
				item.setAttribute("aria-expanded", "false");
			});
			group.removeAttribute("data-expanded-slot");
			panels.forEach(function (panel) { panel.classList.remove("is-open"); });
		}

		items.forEach(function (item) {
			item.addEventListener("click", function () {
				if (item.classList.contains("is-active")) collapseAll();
				else setActive(item);
				const mapRoot = group.closest(".card-network-map-root");
				if (mapRoot) syncNmDesktopInfoMode(mapRoot);
			});
			item.addEventListener("keydown", function (e) {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					if (item.classList.contains("is-active")) collapseAll();
					else setActive(item);
					const mapRootK = group.closest(".card-network-map-root");
					if (mapRootK) syncNmDesktopInfoMode(mapRootK);
				}
			});
		});
	}

	function isNmRouterMainGroup(group) {
		if (!group || !group.classList || !group.classList.contains("nm-interactive-group")) return false;
		if (group.hasAttribute("data-nm-map-unified-panels")) return false;
		return !!group.closest(".nm-map-node--router-tree");
	}

	function setNmGroupCollapsed(group, collapsed) {
		if (!group || group.hasAttribute("data-nm-map-unified-panels")) return;
		const items = Array.prototype.filter.call(group.children, function (el) {
			return el && el.classList && (el.classList.contains("nm-pill") || el.classList.contains("nm-round-60"));
		});
		const panelWrap = group.parentElement ? group.parentElement.querySelector("[data-group-panels]") : null;
		const panels = panelWrap ? Array.prototype.slice.call(panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]")) : [];
		if (!items.length) return;
		if (collapsed) {
			items.forEach(function (item) {
				item.classList.remove("is-active");
				item.classList.add("is-compact");
				item.setAttribute("aria-expanded", "false");
			});
			panels.forEach(function (panel) { panel.classList.remove("is-open"); });
			return;
		}
		const initial = items.find(function (item) { return item.classList.contains("is-active"); }) || items[0];
		items.forEach(function (item) {
			const active = item === initial;
			item.classList.toggle("is-active", active);
			item.classList.toggle("is-compact", !active);
			item.setAttribute("aria-expanded", active ? "true" : "false");
		});
		if (panels.length) {
			const pid = initial && initial.dataset ? initial.dataset.panel : "";
			panels.forEach(function (panel) { panel.classList.toggle("is-open", panel.dataset.panelId === pid); });
		}
	}

	function applyNmOverviewLayout(rootEl) {
		if (!rootEl) return;
		rootEl.querySelectorAll(".nm-interactive-group").forEach(function (group) {
			if (group.hasAttribute("data-nm-map-unified-panels")) {
				const bars = Array.prototype.slice.call(group.querySelectorAll("[data-nm-map-toolbar]"));
				const allPanels = Array.prototype.slice.call(group.querySelectorAll("[data-group-panels] .nm-group-panel[data-panel-id]"));
				bars.forEach(function (bar) {
					const items = Array.prototype.slice.call(bar.querySelectorAll(":scope > .nm-pill"));
					items.forEach(function (item, idx) {
						item.classList.remove("is-active");
						item.classList.toggle("is-compact", idx !== 0);
						item.classList.toggle("nm-overview-lead", idx === 0);
						item.setAttribute("aria-expanded", "false");
					});
				});
				allPanels.forEach(function (panel) { panel.classList.remove("is-open"); });
			} else {
				const items = Array.prototype.filter.call(group.children, function (el) {
					return el && el.classList && (el.classList.contains("nm-pill") || el.classList.contains("nm-round-60"));
				});
				const panelWrap = group.parentElement ? group.parentElement.querySelector("[data-group-panels]") : null;
				const panels = panelWrap ? Array.prototype.slice.call(panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]")) : [];
				const widePairOv = isNmRootWide(rootEl) && isNmDesktopPairRowGroup(group);
				items.forEach(function (item, idx) {
					item.classList.remove("is-active");
					if (widePairOv) {
						item.classList.remove("is-compact", "nm-overview-lead");
					} else {
						item.classList.toggle("is-compact", idx !== 0);
						item.classList.toggle("nm-overview-lead", idx === 0);
					}
					item.setAttribute("aria-expanded", "false");
				});
				panels.forEach(function (panel) { panel.classList.remove("is-open"); });
			}
		});
		rootEl.querySelectorAll(".nm-split--unified-btns").forEach(scheduleNmUnifiedJoinBranch);
	}

	function applyNmReleaseLayout(rootEl) {
		if (!rootEl) return;
		rootEl.querySelectorAll(".nm-interactive-group").forEach(function (group) {
			if (group.hasAttribute("data-nm-map-unified-panels")) {
				const bars = Array.prototype.slice.call(group.querySelectorAll("[data-nm-map-toolbar]"));
				bars.forEach(function (bar) {
					const items = Array.prototype.slice.call(bar.querySelectorAll(":scope > .nm-pill"));
					if (!items.length) return;
					const active = items.find(function (x) { return x.classList.contains("is-active"); }) || items[0];
					items.forEach(function (item) {
						const on = item === active;
						item.classList.remove("nm-overview-lead");
						item.classList.toggle("is-active", on);
						item.classList.toggle("is-compact", !on);
						item.setAttribute("aria-expanded", on ? "true" : "false");
					});
					const panelWrap = bar.parentElement ? bar.parentElement.querySelector("[data-group-panels]") : null;
					if (panelWrap) {
						const pid = active && active.dataset ? active.dataset.panel : "";
						panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]").forEach(function (panel) {
							panel.classList.toggle("is-open", panel.dataset.panelId === pid);
						});
					}
				});
			} else {
				const items = Array.prototype.filter.call(group.children, function (el) {
					return el && el.classList && (el.classList.contains("nm-pill") || el.classList.contains("nm-round-60"));
				});
				if (!items.length) return;
				const panelWrap = group.parentElement ? group.parentElement.querySelector("[data-group-panels]") : null;
				const widePair = isNmRootWide(rootEl) && isNmDesktopPairRowGroup(group);
				if (widePair) {
					items.forEach(function (item) {
						item.classList.remove("nm-overview-lead", "is-active");
						item.classList.remove("is-compact");
						item.setAttribute("aria-expanded", "true");
					});
					if (panelWrap) {
						panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]").forEach(function (panel) {
							panel.classList.add("is-open");
						});
					}
				} else {
					const active = items.find(function (x) { return x.classList.contains("is-active"); }) || items[0];
					items.forEach(function (item) {
						const on = item === active;
						item.classList.remove("nm-overview-lead");
						item.classList.toggle("is-active", on);
						item.classList.toggle("is-compact", !on);
						item.setAttribute("aria-expanded", on ? "true" : "false");
					});
					if (panelWrap) {
						const pid = active && active.dataset ? active.dataset.panel : "";
						panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]").forEach(function (panel) {
							panel.classList.toggle("is-open", panel.dataset.panelId === pid);
						});
					}
				}
			}
		});
		rootEl.querySelectorAll(".nm-split--unified-btns").forEach(scheduleNmUnifiedJoinBranch);
	}

	function isNmDesktopPairRowGroup(group) {
		if (!group) return false;
		return group.hasAttribute("data-nm-map-pair-toggle");
	}

	function isNmRootWide(r) { return r ? r.clientWidth >= 575 : false; }

	function nmWideOverviewDesktopPair(rootEl, group) {
		if (!rootEl || !group) return false;
		return (
			rootEl.getAttribute("data-nm-overview-collapsed") === "1" &&
			isNmRootWide(rootEl) &&
			isNmDesktopPairRowGroup(group)
		);
	}

	function syncNmDesktopInfoMode(rootEl) {
		if (!rootEl) return;
		const wide = isNmRootWide(rootEl);
		const collapsed = rootEl.getAttribute("data-nm-overview-collapsed") === "1";
		const groups = [
			rootEl.querySelector("#nm_preview_internet_pair_row"),
			rootEl.querySelector("#nm_preview_router_pair_row")
		];
		groups.forEach(function (group) {
			if (!group) return;
			const items = Array.prototype.filter.call(group.children, function (el) {
				return el && el.classList && el.classList.contains("nm-pill");
			});
			if (items.length < 2) return;
			const panelWrap = group.parentElement ? group.parentElement.querySelector(":scope > .nm-group-panels") : null;
			const panels = panelWrap ? Array.prototype.slice.call(panelWrap.querySelectorAll(".nm-group-panel[data-panel-id]")) : [];

			if (collapsed) {
				const openPanel = panels.some(function (p) { return p.classList.contains("is-open"); });
				const activePill = items.find(function (x) { return x.classList.contains("is-active"); });
				if (openPanel && activePill) {
					items.forEach(function (item) {
						item.setAttribute("role", "button");
						item.setAttribute("tabindex", "0");
						const on = item === activePill;
						item.classList.toggle("is-active", on);
						if (wide) {
							item.classList.remove("is-compact");
						} else {
							item.classList.toggle("is-compact", !on);
						}
						item.classList.remove("nm-overview-lead");
						item.setAttribute("aria-expanded", on ? "true" : "false");
					});
					const pid = activePill && activePill.dataset ? activePill.dataset.panel : "";
					panels.forEach(function (panel) {
						panel.classList.toggle("is-open", panel.dataset.panelId === pid);
					});
					syncInteractiveGroupExpandedSlot(group, activePill);
				} else {
					items.forEach(function (item, idx) {
						item.classList.remove("is-active");
						if (wide && isNmDesktopPairRowGroup(group)) {
							item.classList.remove("is-compact", "nm-overview-lead");
						} else {
							item.classList.toggle("is-compact", idx !== 0);
							item.classList.toggle("nm-overview-lead", idx === 0);
						}
						item.setAttribute("aria-expanded", "false");
						item.setAttribute("role", "button");
						item.setAttribute("tabindex", "0");
					});
					panels.forEach(function (panel) { panel.classList.remove("is-open"); });
					group.removeAttribute("data-expanded-slot");
				}
				return;
			}

			items.forEach(function (item) {
				item.setAttribute("role", "button");
				item.setAttribute("tabindex", "0");
			});
			if (wide) {
				const openP = panels.some(function (p) { return p.classList.contains("is-open"); });
				const act = items.find(function (x) { return x.classList.contains("is-active"); });
				const allPanelsOpen =
					panels.length >= 2 &&
					panels.every(function (p) { return p.classList.contains("is-open"); });
				if (allPanelsOpen && !act) {
					group.removeAttribute("data-expanded-slot");
					items.forEach(function (item) {
						item.classList.remove("is-active", "nm-overview-lead", "is-compact");
						item.setAttribute("aria-expanded", "true");
					});
				} else if (!openP || !act) {
					group.removeAttribute("data-expanded-slot");
					items.forEach(function (item) {
						item.classList.remove("is-active", "nm-overview-lead");
						item.classList.remove("is-compact");
						item.setAttribute("aria-expanded", "false");
					});
					panels.forEach(function (panel) { panel.classList.remove("is-open"); });
				} else {
					items.forEach(function (item) {
						const on = item === act;
						item.classList.toggle("is-active", on);
						item.classList.remove("is-compact", "nm-overview-lead");
						item.setAttribute("aria-expanded", on ? "true" : "false");
					});
					const pida = act && act.dataset ? act.dataset.panel : "";
					panels.forEach(function (panel) {
						panel.classList.toggle("is-open", panel.dataset.panelId === pida);
					});
					syncInteractiveGroupExpandedSlot(group, act);
				}
			} else {
				let activeN = items.find(function (x) { return x.classList.contains("is-active"); });
				if (!activeN && isNmDesktopPairRowGroup(group)) {
					items.forEach(function (item) {
						item.classList.remove("is-active", "is-compact", "nm-overview-lead");
						item.setAttribute("aria-expanded", "false");
					});
					panels.forEach(function (panel) { panel.classList.remove("is-open"); });
					group.removeAttribute("data-expanded-slot");
				} else {
					if (!activeN) activeN = items[0];
					items.forEach(function (item) {
						const on = item === activeN;
						item.classList.toggle("is-active", on);
						item.classList.toggle("is-compact", !on);
						item.classList.remove("nm-overview-lead");
						item.setAttribute("aria-expanded", on ? "true" : "false");
					});
					const pidn = activeN && activeN.dataset ? activeN.dataset.panel : "";
					panels.forEach(function (panel) {
						panel.classList.toggle("is-open", panel.dataset.panelId === pidn);
					});
					syncInteractiveGroupExpandedSlot(group, activeN);
				}
			}
		});
	}

	const nmToggleHost = root.closest(".hybrid-networkmap-shell, .card, #networkmap_field");
	const viewToggleBtn = root.querySelector("[data-nm-view-toggle]") ||
		(nmToggleHost && nmToggleHost.querySelector("[data-nm-view-toggle]"));
	function syncNmViewToggleLabel() {
		if (!viewToggleBtn) return;
		const collapsed = root.getAttribute("data-nm-overview-collapsed") === "1";
		viewToggleBtn.textContent = collapsed ? `<#Expand_All#>` : `<#Collapse_All#>`;
	}
	if (viewToggleBtn) {
		viewToggleBtn.addEventListener("click", function () {
			const collapsed = root.getAttribute("data-nm-overview-collapsed") === "1";
			if (collapsed) {
				root.removeAttribute("data-nm-overview-collapsed");
				applyNmReleaseLayout(root);
			} else {
				root.setAttribute("data-nm-overview-collapsed", "1");
				applyNmOverviewLayout(root);
			}
			syncNmDesktopInfoMode(root);
			syncNmViewToggleLabel();
		});
	}

	root.querySelectorAll(".nm-interactive-group").forEach(bindInteractiveGroup);

	applyNmOverviewLayout(root);
	root.setAttribute("data-nm-overview-collapsed", "1");

	syncNmDesktopInfoMode(root);
	syncNmViewToggleLabel();

	if (typeof ResizeObserver !== "undefined") {
		const roWide = new ResizeObserver(function () { syncNmDesktopInfoMode(root); });
		roWide.observe(root);
	}

	bindNmVerticalJoinPipes(root);
	root.querySelectorAll(".nm-split--unified-btns").forEach(bindNmUnifiedJoinBranch);
	requestAnimationFrame(function () {
		initNmTopologyLinks(root);
	});
})();