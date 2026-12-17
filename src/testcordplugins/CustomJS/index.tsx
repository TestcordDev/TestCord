/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import definePlugin, { OptionType } from "@utils/types";
import { React } from "@webpack/common";

type Cleanup = () => void | Promise<void>;
let cleanup: Cleanup | undefined;
let isScriptRunning = false;
let runGeneration = 0;
let lastError = "";

// Listeners for UI state synchronization
const statusListeners = new Set<() => void>();
function notifyStatusChange() {
    statusListeners.forEach(listener => listener());
}

const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;

async function stopScript() {
    runGeneration++;
    if (!isScriptRunning && !cleanup) return;
    isScriptRunning = false;
    lastError = "";

    const dispose = cleanup;
    cleanup = undefined;

    if (dispose) {
        try {
            await dispose();
        } catch (error) {
            lastError = String(error);
            console.error("[CustomJS] Cleanup failed", error);
        }
    }
    notifyStatusChange();
}

async function runScript(source = settings.store.script) {
    const stopping = stopScript();
    const gen = runGeneration;
    await stopping;
    if (gen !== runGeneration) return;
    lastError = "";

    const code = source?.trim();
    if (!code) {
        notifyStatusChange();
        return;
    }

    try {
        isScriptRunning = true;
        notifyStatusChange();

        // Intentionally execute user-authored JavaScript in the Discord renderer.
        // Supports top-level await and returning a synchronous or async cleanup function.
        const result = await new AsyncFunction(code)();
        if (gen !== runGeneration) {
            if (typeof result === "function") await result();
            return;
        }

        if (typeof result === "function") {
            cleanup = result as Cleanup;
        }

        console.info("[CustomJS] Script executed successfully");
    } catch (error) {
        if (gen === runGeneration) {
            isScriptRunning = false;
            cleanup = undefined;
            lastError = String(error);
        }
        console.error("[CustomJS] Script failed", error);
    } finally {
        notifyStatusChange();
    }
}

function CustomJSEditor() {
    const [source, setSource] = React.useState(settings.store.script ?? "");
    const [message, setMessage] = React.useState("");
    const [running, setRunning] = React.useState(isScriptRunning);
    const [isError, setIsError] = React.useState(false);

    React.useEffect(() => {
        const onUpdate = () => {
            setRunning(isScriptRunning);
            if (lastError) {
                setMessage(lastError);
                setIsError(true);
            }
        };
        statusListeners.add(onUpdate);
        return () => {
            statusListeners.delete(onUpdate);
        };
    }, []);

    function save() {
        settings.store.script = source;
        setIsError(false);
        setMessage("Saved");
    }

    async function handleRun() {
        settings.store.script = source;
        await runScript(source);
        if (lastError) {
            setIsError(true);
            setMessage(lastError);
        } else {
            setIsError(false);
            setMessage(source.trim() ? "Executed successfully" : "Nothing to execute");
        }
    }

    async function handleStop() {
        await stopScript();
        if (lastError) {
            setIsError(true);
            setMessage(lastError);
        } else {
            setIsError(false);
            setMessage("Stopped (registered cleanup reverted)");
        }
    }

    function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
        if (e.key === "Tab") {
            e.preventDefault();
            const textarea = e.currentTarget;
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            const tabSpaces = "    ";

            const nextSource = source.substring(0, start) + tabSpaces + source.substring(end);
            setSource(nextSource);

            requestAnimationFrame(() => {
                textarea.selectionStart = textarea.selectionEnd = start + tabSpaces.length;
            });
        } else if ((e.ctrlKey || e.metaKey) && e.key === "s") {
            e.preventDefault();
            save();
        } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            void handleRun();
        }
    }

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 13, color: "var(--text-normal)" }}>Status:</span>
                <span
                    style={{
                        padding: "2px 8px",
                        borderRadius: 4,
                        fontSize: 12,
                        fontWeight: 600,
                        backgroundColor: running ? "var(--status-positive-background)" : "var(--background-modifier-accent)",
                        color: running ? "var(--status-positive-text)" : "var(--text-muted)"
                    }}
                >
                    {running ? "Running" : "Stopped"}
                </span>
            </div>

            <textarea
                aria-label="Custom JavaScript"
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                value={source}
                onChange={event => setSource(event.currentTarget.value)}
                onKeyDown={handleKeyDown}
                placeholder="// Your JavaScript here&#10;// Top-level await is supported. Return a cleanup function to handle stopping:&#10;// return () => { /* cleanup */ };"
                style={{
                    width: "100%",
                    minHeight: 260,
                    boxSizing: "border-box",
                    padding: 12,
                    resize: "vertical",
                    borderRadius: 6,
                    color: "var(--text-normal)",
                    background: "var(--input-background)",
                    border: "1px solid var(--background-modifier-accent)",
                    fontFamily: "monospace",
                    fontSize: 13,
                    lineHeight: 1.5
                }}
            />

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <Button size="small" variant="secondary" onClick={save}>
                    Save
                </Button>
                <Button size="small" variant="primary" onClick={() => void handleRun()}>
                    Save &amp; Run
                </Button>
                <Button size="small" variant="dangerSecondary" onClick={() => void handleStop()} disabled={!running}>
                    Stop
                </Button>
            </div>

            {message && (
                <div
                    role="status"
                    style={{
                        color: isError ? "var(--text-danger)" : "var(--text-muted)",
                        overflowWrap: "anywhere",
                        fontSize: 13
                    }}
                >
                    {message}
                </div>
            )}

            <small style={{ color: "var(--text-muted)" }}>
                Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save, <kbd>Ctrl</kbd>+<kbd>Enter</kbd> to run. Only run JavaScript you trust.
            </small>
        </div>
    );
}

const settings = definePluginSettings({
    script: {
        type: OptionType.STRING,
        description: "Saved JavaScript source",
        default: "",
        hidden: true
    },
    autoRun: {
        type: OptionType.BOOLEAN,
        description: "Run saved JavaScript when the plugin starts",
        default: false
    },
    editor: {
        type: OptionType.COMPONENT,
        description: "Edit and run your own JavaScript",
        component: CustomJSEditor
    }
});

export default definePlugin({
    id: "CustomJS",
    name: "CustomJS",
    description: "Write, save and run custom JavaScript in Discord.",
    authors: [{ name: "wancoyyy_", id: 834571373480378379n }],
    settings,
    start() {
        if (settings.store.autoRun) {
            void runScript();
        }
    },
    stop() {
        void stopScript();
    }
});
