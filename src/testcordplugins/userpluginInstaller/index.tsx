/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { ErrorCard } from "@components/ErrorCard";
import { Flex } from "@components/Flex";
import { PluginsIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import SettingsPlugin from "@plugins/_core/settings";
import { TestcordDevs } from "@utils/constants";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { useAwaiter, useForceUpdater } from "@utils/react";
import definePlugin, { OptionType, PluginNative, StartAt } from "@utils/types";
import { showToast, Toasts, useEffect, useRef, useState } from "@webpack/common";

import { type Commit, isRepoLink, parseRepoLink, type PluginMeta, type RepoRef } from "./repo";
import managedStyle from "./style.css?managed";

const Native = VencordNative.pluginHelpers.UserpluginInstaller as PluginNative<typeof import("./native")>;

const WHITELISTED_SHARE_CHANNELS = ["1256395889354997771", "1032200195582197831", "1301947896601509900", "1322935137591365683"];

function GitPathSetting() {
    const [configuredPath, setConfiguredPath] = useState("");

    useEffect(() => {
        void Native.getGitPath().then(setConfiguredPath).catch(() => { });
    }, []);

    return (
        <Flex flexDirection="column" gap="6px">
            <Paragraph size="xs">
                Path to git, if it is not on your PATH: {configuredPath ? configuredPath : "default (git on PATH)"}
            </Paragraph>
            <Flex gap="6px">
                <Button
                    variant="secondary"
                    size="small"
                    onClick={async () => {
                        try {
                            const res = await Native.setGitPath();
                            if (res.ok) {
                                setConfiguredPath(res.path);
                                showToast(`Git path set to ${res.path}`, Toasts.Type.SUCCESS);
                            }
                        } catch (error) {
                            showToast((error as Error).message, Toasts.Type.FAILURE);
                        }
                    }}
                >
                    Choose git executable
                </Button>
                {configuredPath && (
                    <Button
                        variant="secondary"
                        size="small"
                        onClick={async () => {
                            await Native.resetGitPath();
                            setConfiguredPath("");
                            showToast("Reset git path to default", Toasts.Type.SUCCESS);
                        }}
                    >
                        Reset
                    </Button>
                )}
            </Flex>
        </Flex>
    );
}

const settings = definePluginSettings({
    allowlistedChannels: {
        description: "Only offer the install button in these channels (comma separated, empty for all)",
        type: OptionType.STRING,
        default: WHITELISTED_SHARE_CHANNELS.join(",")
    },
    notifyIfUpdate: {
        description: "Tell me when an installed plugin has updates waiting",
        type: OptionType.BOOLEAN,
        default: true
    },
    neverNotifyForPlugins: {
        description: "Never notify about updates for these plugins (comma separated)",
        type: OptionType.STRING,
        default: ""
    },
    gitPath: {
        type: OptionType.COMPONENT,
        description: "",
        component: GitPathSetting
    },
    checkGit: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => (
            <Button
                variant="secondary"
                onClick={async () => {
                    try {
                        showToast(`Found ${await Native.checkGit()}`, Toasts.Type.SUCCESS);
                    } catch (error) {
                        showToast((error as Error).message, Toasts.Type.FAILURE);
                    }
                }}
            >
                Check git
            </Button>
        )
    }
});

function listed(value = "") {
    return value.split(",").map(entry => entry.trim()).filter(Boolean);
}

function reloadSoon() {
    window.setTimeout(() => window.location.reload(), 1200);
}

function InstallPluginModal({ parsed, modalProps }: { parsed: RepoRef; modalProps: any; }) {
    const [meta, setMeta] = useState<PluginMeta | null>(null);
    const [busy, setBusy] = useState(false);
    const unconfirmedDirRef = useRef<string | null>(null);
    const closedRef = useRef(false);

    useEffect(() => () => {
        closedRef.current = true;
        const pendingDir = unconfirmedDirRef.current;
        if (pendingDir) {
            unconfirmedDirRef.current = null;
            void Native.discardPlugin(pendingDir).catch(() => { });
        }
    }, []);

    const finishBuild = async (pluginMeta: PluginMeta) => {
        setBusy(true);
        try {
            await Native.build();
            unconfirmedDirRef.current = null;
            modalProps.onClose();
            showToast(`${pluginMeta.name} installed, reloading`, Toasts.Type.SUCCESS);
            reloadSoon();
        } catch (error) {
            unconfirmedDirRef.current = null;
            await Native.discardPlugin(pluginMeta.directory).catch(() => { });
            modalProps.onClose();
            showToast(`The build failed, nothing was installed: ${(error as Error).message}`, Toasts.Type.FAILURE);
        }
    };

    const handleConfirm = async () => {
        if (meta) {
            await finishBuild(meta);
            return;
        }

        setBusy(true);
        let cloned: PluginMeta;
        try {
            cloned = await Native.clonePlugin(parsed.link);
        } catch (error) {
            setBusy(false);
            showToast((error as Error).message, Toasts.Type.FAILURE);
            modalProps.onClose();
            return;
        }

        if (closedRef.current) {
            await Native.discardPlugin(cloned.directory).catch(() => { });
            return;
        }

        unconfirmedDirRef.current = cloned.directory;
        if (cloned.usesNative || cloned.usesPreSend) {
            setMeta(cloned);
            setBusy(false);
            return;
        }

        await finishBuild(cloned);
    };

    const handleCancel = async () => {
        const pendingDir = unconfirmedDirRef.current;
        if (pendingDir) {
            unconfirmedDirRef.current = null;
            await Native.discardPlugin(pendingDir).catch(() => { });
        }
        modalProps.onClose();
    };

    return (
        <ModalRoot {...modalProps} size={ModalSize.DYNAMIC}>
            <ModalHeader>
                <Paragraph>Install {meta ? meta.name : `${parsed.owner}/${parsed.repo}`}?</Paragraph>
            </ModalHeader>
            <ModalContent>
                {meta ? (
                    <>
                        <Paragraph size="sm">{meta.description}</Paragraph>
                        {meta.remote && <Paragraph size="xs">From {meta.remote}</Paragraph>}
                        <ErrorCard>
                            <Paragraph size="xs">
                                {meta.usesPreSend
                                    ? "This plugin reads and rewrites messages before they are sent."
                                    : "This plugin ships native code that runs on your machine."}
                                {" "}Only install it if you trust the author.
                            </Paragraph>
                        </ErrorCard>
                    </>
                ) : (
                    <>
                        <Paragraph size="sm">From {parsed.link}</Paragraph>
                        <Paragraph size="xs">
                            Cloning and building a third-party userplugin executes code from this repository. Only continue if you trust {parsed.owner}.
                        </Paragraph>
                    </>
                )}
            </ModalContent>
            <ModalFooter>
                <Flex gap="4px" justifyContent="end">
                    <Button variant="secondary" disabled={busy} onClick={handleCancel}>Cancel</Button>
                    <Button variant="primary" disabled={busy} onClick={handleConfirm}>
                        {meta ? "Install Anyway" : "Install"}
                    </Button>
                </Flex>
            </ModalFooter>
        </ModalRoot>
    );
}

function install(link: string) {
    const parsed = parseRepoLink(link);
    if (!parsed) {
        showToast("That does not look like a supported git repository", Toasts.Type.FAILURE);
        return;
    }

    openModal(props => <InstallPluginModal parsed={parsed} modalProps={props} />);
}

function PluginRow({ plugin }: { plugin: PluginMeta }) {
    const [commits] = useAwaiter(() => Native.pendingCommits(plugin.directory), { fallbackValue: [] as Commit[] });
    const [busy, setBusy] = useState(false);
    const forceUpdate = useForceUpdater();

    const run = async (action: () => Promise<unknown>) => {
        setBusy(true);
        try {
            await action();
        } catch (error) {
            showToast((error as Error).message, Toasts.Type.FAILURE);
        } finally {
            setBusy(false);
            forceUpdate();
        }
    };

    return (
        <div className="vc-userplugin-row">
            <div>
                <Paragraph size="sm">{plugin.name}</Paragraph>
                <Paragraph size="xs">{plugin.description}</Paragraph>
                {commits.length > 0 && (
                    <Paragraph size="xs">
                        {commits.length} update{commits.length === 1 ? "" : "s"} waiting, newest{" "}
                        {commits[0].shortHash} by {commits[0].author}
                    </Paragraph>
                )}
            </div>
            <Flex gap="4px">
                <Button
                    variant="secondary"
                    size="small"
                    disabled={busy || commits.length === 0}
                    onClick={() => run(async () => {
                        await Native.updatePlugin(plugin.directory);
                        await Native.build();
                        showToast(`${plugin.name} updated, reloading`, Toasts.Type.SUCCESS);
                        reloadSoon();
                    })}
                >
                    Update
                </Button>
                <Button
                    variant="dangerSecondary"
                    size="small"
                    disabled={busy}
                    onClick={() => run(() => Native.removePlugin(plugin.directory))}
                >
                    Remove
                </Button>
            </Flex>
        </div>
    );
}

function InstalledPlugins() {
    const [plugins] = useAwaiter(() => Native.getUserplugins(), { fallbackValue: [] as PluginMeta[] });

    if (plugins.length === 0) return <Paragraph size="xs">No userplugins installed yet.</Paragraph>;

    return (
        <div className="vc-userplugin-list">
            {plugins.map(plugin => <PluginRow key={plugin.directory} plugin={plugin} />)}
        </div>
    );
}

export default definePlugin({
    id: "UserpluginInstaller",
    name: "UserpluginInstaller",
    description: "Install and update userplugins without leaving Discord",
    tags: ["Utility", "Developers"],
    authors: [TestcordDevs.x2b],
    managedStyle,
    settings,
    startAt: StartAt.WebpackReady,

    start() {
        if (!SettingsPlugin.customEntries.some(entry => entry.key === "vencord_userplugins")) {
            SettingsPlugin.customEntries.push({
                key: "vencord_userplugins",
                title: "UserPlugins",
                Component: InstalledPlugins,
                Icon: PluginsIcon
            });
        }

        void this.checkForUpdates();
    },

    stop() {
        const index = SettingsPlugin.customEntries.findIndex(entry => entry.key === "vencord_userplugins");
        if (index !== -1) SettingsPlugin.customEntries.splice(index, 1);
    },

    async checkForUpdates() {
        const ignored = listed(settings.plain.neverNotifyForPlugins).map(entry => entry.toLowerCase());
        const plugins = await Native.getUserplugins();

        const stale: string[] = [];
        for (const plugin of plugins) {
            if (ignored.includes(plugin.directory.toLowerCase())) continue;
            if (await Native.hasUpdates(plugin.directory)) stale.push(plugin.name);
        }

        if (stale.length === 0 || !settings.plain.notifyIfUpdate) return;

        showNotification({
            title: "Userplugin updates available",
            body: `${stale.join(", ")} ${stale.length === 1 ? "has" : "have"} updates waiting.`
        });
    },

    renderMessageAccessory: props => {
        const { allowlistedChannels } = settings.plain;
        if (allowlistedChannels && !listed(allowlistedChannels).includes(props.message.channel_id)) return null;

        const links = (props.message.content ?? "").match(/https:\/\/\S+/g) ?? [];
        const repos = links.filter(isRepoLink);
        if (repos.length === 0) return null;

        return (
            <Button variant="secondary" size="small" onClick={() => install(repos[0])}>
                {repos.length === 1 ? "Install this plugin" : `Install a plugin (${repos.length} found)`}
            </Button>
        );
    }
});
