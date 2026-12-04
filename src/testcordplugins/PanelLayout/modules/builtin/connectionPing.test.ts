/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createConnectionPingPlacements, formatPingValue } from "./connectionPing";

class FixtureElement {
    textContent = "";
    parentElement: FixtureElement | null = null;
    children: FixtureElement[] = [];
    attributes = new Map<string, string>();
    dataset: Record<string, string> = {};

    constructor(public className = "") { }

    appendChild(child: FixtureElement) {
        child.remove();
        child.parentElement = this;
        this.children.push(child);
        return child;
    }

    remove() {
        const { parentElement } = this;
        if (!parentElement) return;
        parentElement.children = parentElement.children.filter(child => child !== this);
        this.parentElement = null;
    }

    setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
    }

    removeAttribute(name: string) {
        this.attributes.delete(name);
    }
}

function createDocument() {
    const statusLabel = new FixtureElement();
    const nativeSvg = new FixtureElement();
    const nativeIcon = new FixtureElement();
    nativeIcon.appendChild(nativeSvg);
    let icon: FixtureElement | null = nativeIcon;
    return {
        statusLabel,
        nativeSvg,
        nativeIcon,
        remountIcon() {
            icon = new FixtureElement();
            return icon;
        },
        doc: {
            createElement: () => new FixtureElement(),
            querySelector(selector: string) {
                assert.ok(selector.startsWith('section[class*="panels_"] '));
                if (selector.includes("rtcConnectionStatus_")) return statusLabel;
                if (selector.includes("clickablePing_")) return icon;
                assert.fail(`Unexpected selector: ${selector}`);
            }
        } as unknown as Document
    };
}

test("both native placements work, refresh independently and survive a remounted panel", () => {
    const { statusLabel, nativeSvg, nativeIcon, doc } = createDocument();
    const { sync, destroy } = createConnectionPingPlacements(doc);
    const both = { showNearbyConnectionStatus: true, showUnderConnectionIcon: true };

    sync(both, 42.4);
    const statusBadge = statusLabel.children[0];
    const oldIconBadge = nativeIcon.children[1];
    assert.equal(statusBadge.textContent, "(42 ms)");
    assert.equal(oldIconBadge.textContent, "42 ms");

    sync(both, 65);
    assert.equal(statusLabel.children[0], statusBadge);
    assert.equal(nativeIcon.children[1], oldIconBadge);
    assert.equal(statusBadge.textContent, "(65 ms)");
    assert.equal(oldIconBadge.textContent, "65 ms");

    sync(both, 80);
    const newIconBadge = nativeIcon.children[1];
    assert.equal(newIconBadge, oldIconBadge);
    assert.equal(newIconBadge.textContent, "80 ms");

    sync({ ...both, showNearbyConnectionStatus: false }, undefined);
    assert.equal(statusLabel.children.length, 0);
    assert.equal(statusLabel.attributes.size, 0);
    assert.equal(newIconBadge.textContent, "-- ms");

    sync(both, 30);
    sync({ ...both, showUnderConnectionIcon: false }, 45);
    assert.deepEqual(statusLabel.children, [statusBadge]);
    assert.equal(nativeIcon.children.length, 1);
    assert.equal(nativeIcon.attributes.size, 0);

    sync(both, 30);
    destroy();
    assert.equal(statusLabel.children.length + nativeIcon.children.length - 1, 0);
    assert.equal(statusLabel.attributes.size + nativeIcon.attributes.size, 0);
});

test("unavailable voice samples never read as real measurements", () => {
    for (const ping of [undefined, 0, -1, 0.1, NaN, Infinity]) assert.equal(formatPingValue(ping), "-- ms");
    assert.equal(formatPingValue(42.4), "42 ms");
});
