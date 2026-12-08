/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled, setPluginEnabledFlag } from "@api/PluginManager";
import { useSettings } from "@api/Settings";
import { classNameFactory } from "@api/Styles";
import { ChangeList } from "@utils/ChangeList";
import { TestcordDevs } from "@utils/constants";
import { ModalContent, ModalFooter, ModalHeader, ModalProps, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { Alerts, Button, Forms, Parser, React, showToast, Switch, Text, TextInput, Toasts, Tooltip, useMemo } from "@webpack/common";

import Plugins from "~plugins";

const cl = classNameFactory("atticus-plugins-");

// Custom PluginCard component
function PluginCard({ plugin, disabled, onRestartNeeded, onMouseEnter, onMouseLeave }) {
    const isEnabled = isPluginEnabled(plugin.name);

    const togglePlugin = () => {
        setPluginEnabledFlag(plugin, !isEnabled);
        if (onRestartNeeded) onRestartNeeded(plugin.name);
    };

    return (
        <div
            className={cl("plugin-card")}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
            style={{
                padding: "16px",
                border: "1px solid var(--background-modifier-accent)",
                borderRadius: "8px",
                marginBottom: "8px",
                opacity: disabled ? 0.6 : 1,
                backgroundColor: isEnabled ? "var(--background-secondary-alt)" : "var(--background-secondary)"
            }}
        >
            <div style={{ display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ flex: 1 }}>
                    <Text variant="heading-md/semibold">{plugin.name}</Text>
                    {plugin.description && (
                        <Text variant="text-sm/normal" color="text-muted" style={{ marginTop: "4px" }}>
                            {plugin.description}
                        </Text>
                    )}
                    {plugin.authors && (
                        <Text variant="text-xs/normal" color="text-muted" style={{ marginTop: "2px" }}>
                            by {plugin.authors.map(a => a.name).join(", ")}
                        </Text>
                    )}
                </div>
                {React.createElement(Switch as any, {
                    value: isEnabled,
                    onChange: togglePlugin,
                    disabled
                })}
            </div>
        </div>
    );
}

export function PluginListModal({ modalProps }: { modalProps: ModalProps; }) {
    useSettings();
    const changes = React.useMemo(() => new ChangeList<string>(), []);
    const [searchQuery, setSearchQuery] = React.useState("");
    const [showEnabledOnly, setShowEnabledOnly] = React.useState(false);

    React.useEffect(() => {
        return () => void (changes.hasChanges && Alerts.show({
            title: "Restart required",
            body: (
                <>
                    <p>The following plugins require a restart:</p>
                    <div>{[...changes].map((s, i) => (
                        <>
                            {i > 0 && ", "}
                            {Parser.parse("`" + s + "`")}
                        </>
                    ))}</div>
                </>
            ),
            confirmText: "Restart now",
            cancelText: "Later!",
            onConfirm: () => location.reload()
        }));
    }, []);

    const depMap = React.useMemo(() => {
        const o = {} as Record<string, string[]>;
        for (const plugin in Plugins) {
            const deps = Plugins[plugin].dependencies;
            if (deps) {
                for (const dep of deps) {
                    o[dep] ??= [];
                    o[dep].push(plugin);
                }
            }
        }
        return o;
    }, []);

    const allPlugins = useMemo(() => {
        return Object.values(Plugins)
            .filter(plugin => {
                if (!plugin?.name) return false;

                // Only show plugins authored by "dot" or "dot"
                const allowedAuthors = ["dot", "dot"];
                const hasAllowedAuthor = plugin.authors?.some(author =>
                    allowedAuthors.some(allowedAuthor =>
                        author.name.toLowerCase() === allowedAuthor.toLowerCase()
                    )
                );

                return hasAllowedAuthor;
            })
            .sort((a, b) => a.name.localeCompare(b.name));
    }, []);

    const searchFilteredPlugins = useMemo(() => {
        const query = searchQuery.toLowerCase().trim();
        if (!query) return allPlugins;

        return allPlugins.filter(plugin =>
            plugin.name.toLowerCase().includes(query) ||
            plugin.description?.toLowerCase().includes(query) ||
            plugin.authors?.some(author => author.name.toLowerCase().includes(query))
        );
    }, [allPlugins, searchQuery]);

    const filteredPlugins = showEnabledOnly
        ? searchFilteredPlugins.filter(plugin => isPluginEnabled(plugin.name))
        : searchFilteredPlugins;

    const enabledCount = allPlugins.filter(plugin => isPluginEnabled(plugin.name)).length;

    const handleSearchChange = e => {
        setSearchQuery(e);
    };

    const handleEnableAll = () => {
        filteredPlugins.forEach(plugin => {
            if (plugin.required || plugin.hidden || plugin.name.endsWith("API")) return;
            if (isPluginEnabled(plugin.name)) return;
            if (depMap[plugin.name]?.some(isPluginEnabled)) return;

            setPluginEnabledFlag(plugin, true);
            changes.handleChange(plugin.name);
        });
    };

    const handleDisableAll = () => {
        const targets = Object.values(Plugins).filter(plugin =>
            plugin?.name && !plugin.required && !plugin.hidden && !plugin.name.endsWith("API") && isPluginEnabled(plugin.name)
        );

        if (!targets.length) return;

        Alerts.show({
            title: "Disable All Plugins?",
            body: (
                <p style={{ textAlign: "center" }}>
                    This disables {targets.length} plugins. Testcord will restart to apply the changes.
                </p>
            ),
            confirmText: "Disable All",
            cancelText: "Cancel",
            onConfirm: () => {
                for (const plugin of targets) {
                    setPluginEnabledFlag(plugin, false);
                }
                showToast(`Disabled ${targets.length} plugins, restarting...`, Toasts.Type.SUCCESS);
                setTimeout(() => location.reload(), 1000);
            }
        });
    };

    return <ModalRoot {...modalProps} size={ModalSize.MEDIUM} >
        <ModalHeader>
            <div style={{ display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text variant="heading-lg/semibold">
                    Plugin Manager ({filteredPlugins.length} shown, {enabledCount} enabled)
                </Text>
            </div>
        </ModalHeader>
        <ModalContent>
            <div style={{ marginBottom: "16px" }}>
                <TextInput
                    placeholder="Search plugins by name, description, or author..."
                    value={searchQuery}
                    onChange={handleSearchChange}
                    autoFocus={true}
                    type="text"
                    style={{ marginBottom: "12px" }}
                />
                <div style={{ display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: "8px" }}>
                        {React.createElement(Switch as any, {
                            value: showEnabledOnly,
                            onChange: setShowEnabledOnly
                        })}
                        <Text>Show enabled only</Text>
                    </div>
                    <div style={{ display: "flex", flexDirection: "row", gap: "8px" }}>
                        <Button
                            size={Button.Sizes.SMALL}
                            color={Button.Colors.BRAND}
                            onClick={handleEnableAll}
                        >
                            Enable All
                        </Button>
                        <Button
                            size={Button.Sizes.SMALL}
                            color={(Button.Colors as any).SECONDARY}
                            onClick={handleDisableAll}
                        >
                            Disable All
                        </Button>
                    </div>
                </div>
            </div>
            <div className={cl("grid")} style={{ maxHeight: "400px", overflowY: "auto" }}>
                {filteredPlugins.length > 0 ? (
                    filteredPlugins.map(plugin => {
                        const isRequired = plugin.required || depMap[plugin.name]?.some(isPluginEnabled);

                        if (isRequired) {
                                const tooltipText = plugin.required
                                    ? "This plugin is required for the client to function."
                                    : makeDependencyList(depMap[plugin.name]?.filter(isPluginEnabled));

                            return (
                                <Tooltip text={tooltipText} key={plugin.name}>
                                    {({ onMouseLeave, onMouseEnter }) => (
                                        <PluginCard
                                            onMouseLeave={onMouseLeave}
                                            onMouseEnter={onMouseEnter}
                                            onRestartNeeded={name => changes.handleChange(name)}
                                            disabled={true}
                                            plugin={plugin}
                                        />
                                    )}
                                </Tooltip>
                            );
                        } else {
                            return React.createElement(PluginCard as any, {
                                key: plugin.name,
                                onRestartNeeded: (name: any) => changes.handleChange(name),
                                disabled: false,
                                plugin
                            });
                        }
                    })
                ) : (
                    <Text style={{ textAlign: "center", padding: "20px" }}>
                        {searchQuery ? `No plugins found matching "${searchQuery}"` : "No plugins available"}
                    </Text>
                )}
            </div>
        </ModalContent>
        <ModalFooter>
            <div style={{ display: "flex", flexDirection: "row-reverse" }}>
                <Button color={Button.Colors.RED} onClick={modalProps.onClose}>Close</Button>
            </div>
        </ModalFooter>
    </ModalRoot>;
}

function makeDependencyList(deps: string[]) {
    return (
        <React.Fragment>
            <Forms.FormText>This plugin is required by:</Forms.FormText>
            {deps.map((dep: string) => <Forms.FormText key={dep} className={cl("dep-text")}>{dep}</Forms.FormText>)}
        </React.Fragment>
    );
}

export function openPluginList() {
    openModal(modalProps => React.createElement(PluginListModal, { modalProps: modalProps as any }));
}

function keybind(e: KeyboardEvent) {
    if (e.altKey && e.key.toLowerCase() === "x") {
        openPluginList();
    }
}

export default definePlugin({
    id: "pluginManager",
    name: "PluginManager",
    description: "Manage custom plugins",
    tags: ["Utility", "Developers"],
    authors: [TestcordDevs.dot],
    start() {
        document.addEventListener("keydown", keybind);
    },
    stop() {
        document.removeEventListener("keydown", keybind);
    }
});
