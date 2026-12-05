/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { addStylesheetLoadListener, clearStylesheetLoadListeners } from "../src/testcordplugins/TestcordHelper/stylesheetLoadListeners";

test("stylesheet load listeners are removed after load and plugin stop", () => {
    const link = new class extends EventTarget {
        adds = 0;
        removes = 0;
        override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
            this.adds++;
            super.addEventListener(type, listener, options);
        }
        override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
            this.removes++;
            super.removeEventListener(type, listener, options);
        }
    }();
    let calls = 0;

    addStylesheetLoadListener(link, () => calls++);
    assert.equal(link.adds, 2);
    link.dispatchEvent(new Event("load"));
    link.dispatchEvent(new Event("load"));
    assert.equal(calls, 1);
    assert.equal(link.removes, 2);

    addStylesheetLoadListener(link, () => calls++);
    clearStylesheetLoadListeners();
    link.dispatchEvent(new Event("load"));
    assert.equal(calls, 1);
    assert.equal(link.removes, 4);

    const failedLink = new EventTarget();
    addStylesheetLoadListener(failedLink, () => calls++);
    failedLink.dispatchEvent(new Event("error"));
    addStylesheetLoadListener(failedLink, () => calls++);
    failedLink.dispatchEvent(new Event("load"));
    assert.equal(calls, 2);
});
