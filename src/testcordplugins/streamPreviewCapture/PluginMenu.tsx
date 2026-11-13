/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { closeModal, ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { useEffect, useState } from "@webpack/common";

import { statusLabel, trackedCount, useCaptureSelector, useCaptureStatus } from "./capture";
import { clearImageCache, GalleryView } from "./Gallery";
import { Icon, IconName, StreamPreviewIcon } from "./Icons";
import { Overview } from "./Overview";
import { settings } from "./settings";
import { GuildPicker, TrackedChannelsList, TrackedGroupsList, TrackedUsersList } from "./TrackingPanels";
import { Note, Stat } from "./ui";
import { DiskInfo, getBaseDir, getNative, injectStyles, TreeData } from "./utils";

export type MenuTab = "overview" | "tracking" | "gallery";

let menuKey: string | null = null;

export function closePluginMenu() {
    if (menuKey) {
        try { closeModal(menuKey); } catch { /* ignore */ }
        menuKey = null;
    }
    clearImageCache();
}

export function openPluginMenu(tab: MenuTab = "overview") {
    injectStyles();
    closePluginMenu(); // always recreate the modal on reopen so the button cannot get stuck
    menuKey = openModal(props => <PluginMenuModal modalProps={props} initialTab={tab} />);
}

export const openGallery = () => openPluginMenu("gallery");

const TABS: Array<{ id: MenuTab; label: string; icon: IconName; }> = [
    { id: "overview", label: "Overview", icon: "chart" },
    { id: "tracking", label: "Tracking", icon: "target" },
    { id: "gallery", label: "Gallery", icon: "image" }
];

/** Modal header status bar. Subscribes separately so polling ticks only re-render the header, not the whole gallery. */
function HeaderInfo({ baseDir }: { baseDir: string | null; }) {
    const status = useCaptureStatus();
    settings.use(["trackedGuilds", "trackedChannels", "trackedGroups", "trackedUsers"]); // tracked count
    const pillCls = status.paused || status.pausedReason ? "pause" : status.sessions.length > 0 ? "rec" : "";

    return (
        <div className="vc-spc-scope vc-spc-mh">
            <span className="vc-spc-logo"><StreamPreviewIcon width={22} height={22} /></span>
            <div style={{ minWidth: 0 }}>
                <div className="vc-spc-mh-title">Stream Previews</div>
                <div className="vc-spc-mh-sub">
                    <span className={`vc-spc-pill ${pillCls}`}><i className="vc-spc-dot" />{statusLabel(status)}</span>
                    <span>tracked: <b style={{ color: "var(--spc-strong)" }}>{trackedCount()}</b></span>
                    {baseDir && (
                        <span className="vc-spc-path" title={baseDir}>
                            <Icon name="folder" size={14} />
                            <span className="vc-spc-ell">{baseDir}</span>
                        </span>
                    )}
                </div>
            </div>
        </div>
    );
}

/** Triggers a data reload every 30s while recording is active and the window is visible. Renders nothing. */
function AutoReload({ onTick }: { onTick: () => void; }) {
    const recording = useCaptureSelector(st => st.sessions.length > 0);
    useEffect(() => {
        if (!recording) return;
        const t = setInterval(() => { if (!document.hidden) onTick(); }, 30_000);
        return () => clearInterval(t);
    }, [recording]);
    return null;
}

function PluginMenuModal({ modalProps, initialTab }: { modalProps: any; initialTab: MenuTab; }) {
    const [tab, setTab] = useState<MenuTab>(initialTab);
    const s = settings.use(["trackedGuilds", "trackedChannels", "trackedGroups", "trackedUsers"]);

    const [data, setData] = useState<TreeData | null>(null);
    const [disk, setDisk] = useState<DiskInfo | null>(null);
    const [baseDir, setBaseDir] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [reloadTick, setReloadTick] = useState(0);

    useEffect(() => () => clearImageCache(), []);

    useEffect(() => {
        let dead = false;
        (async () => {
            const n = getNative();
            if (!n) {
                setError("Native helper is unavailable. Saving to disk and the gallery require a desktop client with native.ts support.");
                return;
            }
            try {
                const b = await getBaseDir();
                const [tree, d] = await Promise.all([
                    n.listTree(b),
                    n.getDiskInfo(b).catch(() => null)
                ]);
                if (dead) return;
                setBaseDir(b);
                setData(tree as TreeData);
                setDisk(d);
                setError(null);
            } catch (e: any) {
                if (!dead) setError(String(e?.message ?? e));
            }
        })();
        return () => { dead = true; };
    }, [reloadTick]);

    const reload = () => setReloadTick(x => x + 1);

    return (
        <ModalRoot {...modalProps} size={ModalSize.LARGE}>
            <ModalHeader>
                <HeaderInfo baseDir={baseDir} />
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>

            <ModalContent>
                <div className="vc-spc-scope vc-spc-body">
                    <AutoReload onTick={reload} />
                    <div className="vc-spc-tabs vc-spc-sticky" role="tablist" aria-label="Plugin sections">
                        {TABS.map(t => (
                            <button
                                key={t.id}
                                type="button"
                                role="tab"
                                aria-selected={tab === t.id}
                                className="vc-spc-tab"
                                data-active={tab === t.id}
                                onClick={() => setTab(t.id)}
                            >
                                <Icon name={t.icon} />
                                {t.label}
                                {t.id === "gallery" && data ? <span className="vc-spc-count">{data.sessions.length}</span> : null}
                            </button>
                        ))}
                    </div>

                    <ErrorBoundary>
                        {tab === "overview" && (
                            <Overview data={data} disk={disk} error={error} onTab={setTab} onReload={reload} />
                        )}
                        {tab === "tracking" && (
                            <div>
                                <div className="vc-spc-box flush">
                                    <div className="vc-spc-stats four">
                                        <Stat icon="server" value={s.trackedGuilds?.length ?? 0} label="servers" />
                                        <Stat icon="voice" value={s.trackedChannels?.length ?? 0} label="channels" />
                                        <Stat icon="users" value={s.trackedGroups?.length ?? 0} label="groups" />
                                        <Stat icon="user" value={s.trackedUsers?.length ?? 0} label="users" />
                                    </div>
                                </div>
                                <Note kind="info">
                                    Tip: You can also right-click any server, voice channel, group chat, or user to track them.
                                </Note>
                                <div className="vc-spc-two">
                                    <div><GuildPicker /><TrackedChannelsList /></div>
                                    <div><TrackedGroupsList /><TrackedUsersList /></div>
                                </div>
                            </div>
                        )}
                        {tab === "gallery" && (
                            <GalleryView data={data} baseDir={baseDir} error={error} onReload={reload} onOpenTracking={() => setTab("tracking")} />
                        )}
                    </ErrorBoundary>
                </div>
            </ModalContent>
        </ModalRoot>
    );
}
