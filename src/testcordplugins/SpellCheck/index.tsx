/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, showToast } from "@webpack/common";

const logger = new Logger("SpellCheck");

const DICT_URL = "https://mwittrien.github.io/BetterDiscordAddons/Plugins/SpellCheck/dic/";
const OWN_WORDS_KEY = "SpellCheck_ownWords";
const HIGHLIGHT_NAME = "vc-spellcheck";
const EDITOR_SELECTOR = "[data-slate-editor='true']";
const WORD = /[\p{L}\p{M}'’-]/u;
const WORD_GLOBAL = /\p{L}[\p{L}\p{M}'’-]*/gu;
const MAX_RANGES = 400;

const settings = definePluginSettings({
    language: {
        type: OptionType.SELECT,
        description: "Dictionary language",
        options: [
            { label: "English", value: "en", default: true },
            { label: "German", value: "de" },
            { label: "Spanish", value: "es" },
            { label: "French", value: "fr" },
            { label: "Italian", value: "it" },
            { label: "Dutch", value: "nl" },
            { label: "Polish", value: "pl" },
            { label: "Portuguese", value: "pt" },
            { label: "Portuguese (Brazil)", value: "pt-BR" },
            { label: "Russian", value: "ru" },
            { label: "Swedish", value: "sv" },
            { label: "Turkish", value: "tr" },
            { label: "Ukrainian", value: "uk" },
        ],
        onChange: () => {
            dictionary = null;
            loadedLanguage = null;
            loading = null;
            generation++;
            highlight?.clear();
            void loadDictionary();
        },
    },
    maxSuggestions: {
        type: OptionType.NUMBER,
        description: "Maximum amount of suggested words",
        default: 5,
        min: 1,
        max: 30,
    },
});

let ownWords: Record<string, string[]> = {};
let dictionary: Set<string> | null = null;
let candidates = new Map<string, string[]>();
let loadedLanguage: string | null = null;
let loading: Promise<void> | null = null;
let generation = 0;

let pendingRange: Range | null = null;
let pendingWord: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let style: HTMLStyleElement | null = null;
let highlight: Highlight | null = null;
const supported = typeof Highlight !== "undefined" && "highlights" in CSS;

const owns = (word: string) => (ownWords[settings.store.language] ?? []).includes(word);

function isCheckable(word: string) {
    if (word.length < 2 || /\d/.test(word) || /^['’-]|['’-]$/.test(word)) return false;
    const lower = word.toLowerCase();
    return lower !== "s" && lower !== "t" && lower !== "d" && lower !== "ll" && lower !== "re" && lower !== "ve";
}

function isMisspelled(word: string) {
    if (!dictionary || !isCheckable(word)) return false;
    const lower = word.toLowerCase();
    if (lower.startsWith("http") || lower.includes("://") || lower.includes("@")) return false;
    if (owns(lower)) return false;
    if (dictionary.has(lower)) return false;
    if (lower.endsWith("'s") && dictionary.has(lower.slice(0, -2))) return false;
    return true;
}

function similarity(a: string, b: string) {
    const width = a.length + 1;
    let previousPrevious: number[] | null = null;
    let previous = Array.from({ length: width }, (_, i) => i);
    let current = new Array<number>(width);

    for (let i = 1; i <= b.length; i++) {
        current[0] = i;
        for (let j = 1; j <= a.length; j++) {
            const cost = b[i - 1] === a[j - 1] ? 0 : 1;
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
            // A swapped pair ("recieve" -> "receive") is one mistake, not two.
            if (previousPrevious && j > 1 && b[i - 1] === a[j - 2] && b[i - 2] === a[j - 1]) {
                current[j] = Math.min(current[j], previousPrevious[j - 2] + 1);
            }
        }
        previousPrevious = previous;
        previous = current;
        current = new Array<number>(width);
    }

    return 1 - previous[a.length] / Math.max(a.length, b.length);
}

function getSuggestions(word: string) {
    const lower = word.toLowerCase();
    const pool = candidates.get(lower[0]) ?? [];
    const scored: [number, string][] = [];
    for (const candidate of pool) {
        if (Math.abs(candidate.length - lower.length) > 3) continue;
        const score = similarity(lower, candidate);
        if (score > 0.5) scored.push([score, candidate]);
    }
    scored.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
    return scored.slice(0, settings.store.maxSuggestions).map(([, candidate]) => candidate);
}

async function loadDictionary() {
    const { language } = settings.store;
    if (loadedLanguage === language || loading) return loading ?? undefined;

    const started = ++generation;
    const isStale = () => started !== generation;

    loading = (async () => {
        try {
            const response = await fetch(`${DICT_URL}${language}.dic`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const body = await response.text();
            if (isStale()) return;
            if (body.trimStart().toLowerCase().startsWith("<!doctype html>")) throw new Error("received a html page");

            const words = body.toLowerCase().replace(/\r/g, "").split(/\s+/).filter(word => word.length > 1);
            const lookup = new Set(words);
            for (const word of ownWords[language] ?? []) lookup.add(word);
            const buckets = new Map<string, string[]>();
            for (const word of lookup) {
                const first = word[0];
                const bucket = buckets.get(first);
                if (bucket) bucket.push(word);
                else buckets.set(first, [word]);
            }

            dictionary = lookup;
            candidates = buckets;
            loadedLanguage = language;
            scheduleRefresh();
        } catch (e) {
            if (isStale()) return;
            logger.error(`Could not load the ${language} dictionary`, e);
            showToast({ text: `SpellCheck: could not load the ${language} dictionary.`, variant: "critical" });
        } finally {
            if (!isStale()) loading = null;
        }
    })();
    return loading;
}

function getHighlight() {
    if (!highlight) {
        highlight = new Highlight();
        CSS.highlights.set(HIGHLIGHT_NAME, highlight);
    }
    return highlight;
}

const HIGHLIGHT_CSS = `[data-slate-string]::highlight(${HIGHLIGHT_NAME}) { text-decoration: underline wavy var(--status-danger); text-underline-offset: 2px; }`;

function syncHighlightStyle(active: boolean) {
    if (!supported) return;
    if (active) {
        if (!style) {
            style = document.createElement("style");
            style.id = "vc-spellcheck-style";
            style.textContent = HIGHLIGHT_CSS;
        }
        if (!style.isConnected) document.head.appendChild(style);
    } else if (style?.isConnected) {
        style.remove();
    }
}

function refresh() {
    refreshTimer = null;
    if (!supported) return;
    if (!dictionary) {
        highlight?.clear();
        syncHighlightStyle(false);
        return;
    }

    const ranges = getHighlight();
    ranges.clear();

    let count = 0;
    for (const editor of document.querySelectorAll<HTMLElement>(EDITOR_SELECTOR)) {
        if (!editor.isContentEditable || editor.getClientRects().length === 0) continue;
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node && count < MAX_RANGES; node = walker.nextNode()) {
            const text = node.textContent ?? "";
            for (const match of text.matchAll(WORD_GLOBAL)) {
                const word = match[0];
                if (!isMisspelled(word)) continue;
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + word.length);
                ranges.add(range);
                if (++count >= MAX_RANGES) break;
            }
        }
    }
    syncHighlightStyle(count > 0);
}

function scheduleRefresh() {
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 200);
}

function clearHighlight() {
    if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
    }
    highlight?.clear();
    if (supported) CSS.highlights.delete(HIGHLIGHT_NAME);
    highlight = null;
    syncHighlightStyle(false);
}

function wordAtPoint(x: number, y: number) {
    const caret = document.caretRangeFromPoint(x, y);
    if (!caret) return null;
    const node = caret.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return null;

    const text = node.textContent ?? "";
    let start = caret.startOffset;
    let end = start;
    while (start > 0 && WORD.test(text[start - 1])) start--;
    while (end < text.length && WORD.test(text[end])) end++;
    while (start < end && !/\p{L}/u.test(text[start])) start++;
    while (end > start && !/\p{L}/u.test(text[end - 1])) end--;

    const word = text.slice(start, end);
    if (!isCheckable(word)) return null;

    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return { word, range };
}

async function addToDictionary(word: string) {
    const { language } = settings.store;
    const lower = word.toLowerCase();
    const list = (ownWords[language] ??= []);

    if (!list.includes(lower)) {
        list.push(lower);
        await DataStore.set(OWN_WORDS_KEY, ownWords);
        dictionary?.add(lower);
        const bucket = candidates.get(lower[0]);
        if (bucket) bucket.push(lower);
        else candidates.set(lower[0], [lower]);
    }

    showToast({ text: `Added “${lower}” to the ${language} dictionary.`, variant: "success" });
    scheduleRefresh();
}

async function removeFromDictionary(word: string) {
    const { language } = settings.store;
    const lower = word.toLowerCase();
    const list = ownWords[language] ?? [];

    ownWords[language] = list.filter(entry => entry !== lower);
    await DataStore.set(OWN_WORDS_KEY, ownWords);
    dictionary?.delete(lower);
    showToast({ text: `Removed “${lower}” from the ${language} dictionary.`, variant: "success" });
    scheduleRefresh();
}

function replaceWord(range: Range, replacement: string) {
    const word = range.toString();
    const capitalized = word[0] === word[0]?.toUpperCase() && word[0] !== word[0]?.toLowerCase();
    const text = capitalized ? replacement[0].toUpperCase() + replacement.slice(1) : replacement;

    const selection = window.getSelection();
    const editor = range.startContainer.parentElement?.closest<HTMLElement>(EDITOR_SELECTOR);
    if (!selection || !editor) return;

    editor.focus();
    selection.removeAllRanges();
    selection.addRange(range);
    // Go through the editor's own input path so Slate's model stays in sync; writing
    // straight into the DOM would desync the draft that actually gets sent.
    if (!document.execCommand("insertText", false, text))
        showToast({ text: "SpellCheck: could not apply the correction.", variant: "critical" });

    scheduleRefresh();
}

const SpellCheckMenu: NavContextMenuPatchCallback = children => {
    if (!pendingWord || !pendingRange) return;
    const word = pendingWord;
    const range = pendingRange;
    const owned = owns(word.toLowerCase());

    if (!owned && !isMisspelled(word)) return;

    const suggestions = owned ? [] : getSuggestions(word);

    const clear = () => {
        pendingWord = null;
        pendingRange = null;
    };

    const items = [
        <Menu.MenuItem id="vc-spellcheck" label="Spell Check" key="vc-spellcheck">
            {owned
                ? <Menu.MenuItem
                    id="vc-spellcheck-remove"
                    label={`Remove “${word}” from dictionary`}
                    action={() => {
                        void removeFromDictionary(word);
                        clear();
                    }}
                />
                : <>
                    <Menu.MenuItem
                        id="vc-spellcheck-add"
                        label={`Add “${word}” to dictionary`}
                        action={() => {
                            void addToDictionary(word);
                            clear();
                        }}
                    />
                    {suggestions.length > 0 && <Menu.MenuSeparator />}
                    {suggestions.map(suggestion => (
                        <Menu.MenuItem
                            key={suggestion}
                            id={`vc-spellcheck-suggest-${suggestion}`}
                            label={suggestion}
                            action={() => {
                                replaceWord(range, suggestion);
                                clear();
                            }}
                        />
                    ))}
                </>}
        </Menu.MenuItem>
    ];

    const group = findGroupChildrenByChildId("spellcheck-enabled", children, true);
    if (group) group.push(...items);
    else children.push(...items);
};

function onContextMenu(event: MouseEvent) {
    const { target } = event;
    if (!(target instanceof Element) || !target.closest(EDITOR_SELECTOR)) {
        pendingWord = null;
        pendingRange = null;
        return;
    }
    const hit = wordAtPoint(event.clientX, event.clientY);
    pendingWord = hit?.word ?? null;
    pendingRange = hit?.range ?? null;
}

function onInput(event: Event) {
    const { target } = event;
    if (!(target instanceof Element) || !target.closest(EDITOR_SELECTOR)) return;
    scheduleRefresh();
}

let cancelDictionaryLoad: (() => void) | null = null;

export default definePlugin({
    id: "SpellCheck",
    name: "SpellCheck",
    description: "Highlights misspelled words in the message box, suggests corrections and lets you add words to your own dictionary from the right click menu.",
    tags: ["Chat", "Utility"],
    authors: [{ name: "DevilBro", id: 0n }],
    dependencies: ["ContextMenuAPI"],
    settings,

    contextMenus: {
        "textarea-context": SpellCheckMenu,
    },

    start() {
        document.addEventListener("input", onInput, true);
        document.addEventListener("contextmenu", onContextMenu, true);

        const startGen = generation;
        cancelDictionaryLoad?.();
        cancelDictionaryLoad = runAfterFirstRender(() => {
            cancelDictionaryLoad = null;
            if (startGen !== generation) return;
            void (async () => {
                ownWords = await DataStore.get<Record<string, string[]>>(OWN_WORDS_KEY).catch(() => undefined) ?? {};
                if (startGen !== generation) return;
                await loadDictionary();
                if (startGen === generation) scheduleRefresh();
            })();
        }, { delayMs: 800, fallbackMs: 12_000 });
    },

    stop() {
        cancelDictionaryLoad?.();
        cancelDictionaryLoad = null;
        document.removeEventListener("input", onInput, true);
        document.removeEventListener("contextmenu", onContextMenu, true);
        generation++;
        loading = null;
        clearHighlight();
        style?.remove();
        style = null;
        dictionary = null;
        candidates = new Map();
        loadedLanguage = null;
        pendingWord = null;
        pendingRange = null;
    },
});
