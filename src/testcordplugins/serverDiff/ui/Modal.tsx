/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalCloseButton, ModalContent, ModalRoot, ModalSize, openModal,RenderModalProps } from "@utils/modal";
import { useState } from "@webpack/common";

import { getLastScan, isLeader, isPaused, isScanning, scan, setPaused, unreadCount, useEngine } from "../engine";
import { fmtRel } from "../util";
import { Btn, cl } from "./common";
import { Compare } from "./Compare";
import { Feed } from "./Feed";
import { Servers } from "./Servers";
import { DataTab, Stats } from "./Stats";

type Tab = "feed" | "compare" | "servers" | "stats" | "data";
const TABS: [Tab, string][] = [["feed", "Feed"], ["compare", "Compare"], ["servers", "Servers"], ["stats", "Stats"], ["data", "Data"]];

export function openServerDiff(opts?: { tab?: string; guildId?: string; }) {
    openModal(props => <ServerDiffModal modalProps={props} initial={opts} />);
}

function Status() {
    useEngine();
    const paused = isPaused();
    const label = isScanning() ? "Scanning servers…" : paused ? "Monitoring paused" : isLeader() ? "Monitoring active" : "Monitored by another window";
    const kind = isScanning() ? "busy" : paused ? "paused" : "ok";
    const last = getLastScan();
    return (
        <span className={cl("status", `status-${kind}`)} title={last ? `Last scan: ${fmtRel(last)}` : undefined}>
            <i /> {label}
        </span>
    );
}

function ServerDiffModal({ modalProps, initial }: { modalProps: RenderModalProps; initial?: { tab?: string; guildId?: string; }; }) {
    useEngine();
    const [tab, setTab] = useState<Tab>((initial?.tab as Tab) ?? "feed");
    const [cmp, setCmp] = useState<{ guildId: string; a: number; b: number; } | undefined>(
        initial?.tab === "compare" && initial.guildId ? { guildId: initial.guildId, a: 0, b: 0 } : undefined
    );
    const unread = unreadCount();

    return (
        <ModalRoot {...modalProps} size={ModalSize.LARGE} className={cl("modal")}>
            <div className={cl("modal-head")}>
                <div className={cl("logo")}>⟲</div>
                <div className={cl("modal-title")}>
                    <h2>ServerDiff</h2>
                    <Status />
                </div>
                <span className={cl("spacer")} />
                <Btn onClick={() => void setPaused(!isPaused())}>{isPaused() ? "▶ Resume" : "⏸ Pause"}</Btn>
                <Btn kind="primary" disabled={isScanning()} onClick={() => void scan("manual")}>Scan Now</Btn>
                <ModalCloseButton onClick={modalProps.onClose} />
            </div>

            <div className={cl("tabs")}>
                {TABS.map(([id, label]) => (
                    <button key={id} type="button" className={cl("tab", tab === id && "tab-on")} onClick={() => setTab(id)}>
                        {label}{id === "feed" && unread > 0 && <span className={cl("tab-badge")}>{unread > 99 ? "99+" : unread}</span>}
                    </button>
                ))}
            </div>

            <ModalContent className={cl("modal-content")}>
                {tab === "feed" && <Feed initialGuild={initial?.guildId} onCompare={(guildId, a, b) => { setCmp({ guildId, a, b }); setTab("compare"); }} />}
                {tab === "compare" && <Compare initial={cmp && cmp.a ? cmp : undefined} />}
                {tab === "servers" && <Servers />}
                {tab === "stats" && <Stats />}
                {tab === "data" && <DataTab />}
            </ModalContent>
        </ModalRoot>
    );
}
