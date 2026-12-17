/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const PANEL = 'section[class*="panels_"]';
const PLACEMENTS = [
    {
        setting: "showNearbyConnectionStatus",
        selector: `${PANEL} [class*="rtcConnectionStatus_"] [class*="default_"]`,
        attribute: "data-vc-panel-ping-status",
        className: "vc-panel-connection-ping vc-panel-connection-ping-status",
    },
    {
        setting: "showUnderConnectionIcon",
        selector: `${PANEL} [class*="clickablePing_"]:not(svg, svg *)`,
        attribute: "data-vc-panel-ping-icon",
        className: "vc-panel-connection-ping vc-panel-connection-ping-icon",
    }
] as const;

type PingPlacementSettings = Record<typeof PLACEMENTS[number]["setting"], boolean>;

export function formatPingValue(ping?: number) {
    const rounded = typeof ping === "number" && Number.isFinite(ping) ? Math.round(ping) : 0;
    return rounded > 0 ? `${rounded} ms` : "-- ms";
}

export const CONNECTION_PING_PANELS_SELECTOR = 'section[class*="panels_"]';
const CONNECTION_TARGETS = '[class*="rtcConnectionStatus_"] [class*="default_"], [class*="clickablePing_"]';

function nodeContainsConnectionTarget(node: Node) {
    if (node.nodeType !== 1) return false;
    const element = node as Element;
    return element.matches(CONNECTION_TARGETS) || element.querySelector(CONNECTION_TARGETS) !== null;
}

export function shouldSyncConnectionPingPlacements(records: readonly MutationRecord[]) {
    return records.some(record =>
        [...record.addedNodes, ...record.removedNodes].some(nodeContainsConnectionTarget)
    );
}

export function createConnectionPingPlacements(doc: Document) {
    const placements = PLACEMENTS.map(placement => ({
        ...placement,
        badge: Object.assign(doc.createElement("span"), { className: placement.className }),
        target: null as HTMLElement | null,
        targetSelector: placement.selector.slice(PANEL.length + 1),
    }));
    let panelsRoot: HTMLElement | null = null;

    function detach(placement: typeof placements[number]) {
        if (!placement.target) return;
        placement.badge.remove();
        placement.target.removeAttribute(placement.attribute);
        placement.target = null;
    }

    return {
        setPanelsRoot(root: HTMLElement | null) {
            if (panelsRoot === root) return;
            placements.forEach(detach);
            panelsRoot = root;
        },
        sync(settings: PingPlacementSettings, ping?: number) {
            const value = formatPingValue(ping);
            for (const placement of placements) {
                let { target } = placement;
                if (!settings[placement.setting]) {
                    target = null;
                } else if (panelsRoot) {
                    if (!panelsRoot.isConnected) target = null;
                    else if (!target?.isConnected || !panelsRoot.contains(target)) {
                        target = panelsRoot.querySelector<HTMLElement>(placement.targetSelector);
                    }
                } else {
                    target = doc.querySelector<HTMLElement>(placement.selector);
                }
                if (!target) {
                    detach(placement);
                    continue;
                }

                const text = placement.setting === "showNearbyConnectionStatus" ? `(${value})` : value;
                if (placement.badge.textContent !== text) placement.badge.textContent = text;
                if (placement.target === target && placement.badge.parentElement === target) continue;

                detach(placement);
                target.setAttribute(placement.attribute, "");
                target.appendChild(placement.badge);
                placement.target = target;
            }
        },
        destroy() {
            placements.forEach(detach);
        }
    };
}
