/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useState } from "@webpack/common";

import { setPaused, statusLabel, useCaptureStatus } from "./capture";
import { Icon } from "./Icons";
import { openPluginMenu } from "./PluginMenu";
import { Note, SectionHead } from "./ui";
import { formatBytes, getBaseDir, getNative, injectStyles, openSaveFolder } from "./utils";

export function ControlPanel() {
    injectStyles();
    const [info, setInfo] = useState<{ dir?: string; bytes?: number; error?: string; }>({});
    const status = useCaptureStatus();

    useEffect(() => {
        let dead = false;
        (async () => {
            const n = getNative();
            if (!n) {
                setInfo({ error: "Native helper is unavailable. Saving to disk requires a desktop client with native.ts support." });
                return;
            }
            try {
                const dir = await getBaseDir();
                const bytes = await n.getUsage(dir);
                if (!dead) setInfo({ dir, bytes });
            } catch (e: any) {
                if (!dead) setInfo({ error: String(e?.message ?? e) });
            }
        })();
        return () => { dead = true; };
    }, [status.savedThisRun]);

    const pillCls = status.paused || status.pausedReason ? "pause" : status.sessions.length ? "rec" : "";

    return (
        <div className="vc-spc-scope vc-spc-box">
            <SectionHead icon="film" title="Controls" hint="Background stream preview capture">
                <span className={`vc-spc-pill ${pillCls}`}><i className="vc-spc-dot" />{statusLabel(status)}</span>
            </SectionHead>

            <div className="vc-spc-facts">
                <div className="vc-spc-fact"><span>Saved this session</span><b>{status.savedThisRun}</b></div>
                {!info.error && info.dir && <div className="vc-spc-fact"><span>Disk usage</span><b>{formatBytes(info.bytes ?? 0)}</b></div>}
            </div>

            <div className="vc-spc-actions">
                <button className="vc-spc-btn" onClick={() => openPluginMenu("overview")}>
                    <Icon name="chart" size={15} />Open Plugin Menu
                </button>
                <button className="vc-spc-btn sec" onClick={() => openPluginMenu("gallery")}>
                    <Icon name="image" size={15} />Gallery
                </button>
                <button className="vc-spc-btn sec" disabled={!info.dir} onClick={() => openSaveFolder()}>
                    <Icon name="folder" size={15} />Save Folder
                </button>
                <button className={`vc-spc-btn${status.paused ? "" : " sec"}`} onClick={() => setPaused(!status.paused)}>
                    <Icon name={status.paused ? "play" : "pause"} size={14} />
                    {status.paused ? "Resume Recording" : "Pause"}
                </button>
            </div>

            {info.dir && !info.error && (
                <div className="vc-spc-muted vc-spc-path" style={{ marginTop: 12, maxWidth: "100%" }} title={info.dir}>
                    <Icon name="folder" size={14} />
                    <span className="vc-spc-ell">{info.dir}</span>
                </div>
            )}
            {info.error && <div style={{ marginTop: 12 }}><Note kind="err">{info.error}</Note></div>}
            {status.pausedReason && <div style={{ marginTop: 12 }}><Note kind="warn">Recording paused: {status.pausedReason}</Note></div>}
            {status.lastError && <div style={{ marginTop: 12 }}><Note kind="err">Last error: {status.lastError}</Note></div>}
        </div>
    );
}
