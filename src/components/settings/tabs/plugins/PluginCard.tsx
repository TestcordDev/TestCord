/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NoticeColors, showNotice } from "@api/Notices";
import { PluginHealth } from "@api/PluginHealth";
import { hasAnyVisibleSettings, isPluginEnabled, pluginRequiresRestart, startDependenciesRecursive, startPlugin, stopPlugin } from "@api/PluginManager";
import { Settings, useSettings } from "@api/Settings";
import { ConfirmModal } from "@components/ConfirmModal";
import { CogWheel, InfoIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { AddonCard } from "@components/settings/AddonCard";
import { settings as TestcordHelperSettings, splitPluginsNamesSyntax } from "@testcordplugins/TestcordHelper";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { getPluginWarning, PluginWarningInfo } from "@utils/pluginWarnings";
import { getTestcordModifiedDetails, isTestcordModified, LegacyTestcordIconUrl, ModifiedVencordPluginIconUrl, TestcordPluginIconUrl } from "@utils/testcordIcons";
import { Plugin, PluginTag } from "@utils/types";
import { Checkbox, openModal, React, showToast, Toasts, Tooltip } from "@webpack/common";

import { PluginMeta } from "~plugins";

import { jumpToPlugin } from "./jumpToPlugin";
import { openPluginModal } from "./PluginModal";

const logger = new Logger("PluginCard");
const cl = classNameFactory("vc-plugins-");

function noop() { }

// Hoisted so each card passes the same array instance across renders.
type PluginCardSettingPath = `plugins.${string}.enabled` | "useLegacyTestcordIcons";
const PLUGIN_ENABLED_PATHS: Record<string, readonly PluginCardSettingPath[]> = {};

const MODIFIED_VENCORD_DETAILS = { src: ModifiedVencordPluginIconUrl, alt: "Modified", title: "Modified Vencord Plugin" };
const USER_PLUGIN_DETAILS = { src: "https://equicord.org/assets/icons/misc/userplugin.png", alt: "User", title: "User Plugin" };
const EQUICORD_PLUGIN_DETAILS = { src: "https://equicord.org/assets/favicon.png", alt: "Equicord", title: "Equicord Plugin" };
const VENCORD_PLUGIN_DETAILS = { src: "https://equicord.org/assets/icons/vencord/icon-light.png", alt: "Vencord", title: "Vencord Plugin" };
const TESTCORD_PLUGIN_DETAILS = { src: TestcordPluginIconUrl, alt: "Testcord", title: "Testcord Plugin" };
const LEGACY_TESTCORD_PLUGIN_DETAILS = { src: LegacyTestcordIconUrl, alt: "Testcord", title: "Testcord Plugin" };
const BD_PLUGIN_DETAILS = {
    src: "https://camo.githubusercontent.com/fba98dccf4323b86a2e7599a71e6826f62db4e0bb7d5b637fac9d959111ebfcd/68747470733a2f2f626574746572646973636f72642e6170702f7265736f75726365732f6272616e64696e672f6c6f676f5f736f6c69642e706e67",
    alt: "BetterDiscord",
    title: "BetterDiscord Plugin"
};

function showEnableWarningModal(
    plugin: Plugin,
    warningInfo: PluginWarningInfo,
    onConfirm: () => void
) {
    const isExp = warningInfo.type === "experimental";
    openModal(props => (
        <ConfirmModal
            {...props}
            title={isExp ? "Experimental Plugin Warning" : "Legacy Plugin Warning"}
            confirmText="Enable Anyway"
            cancelText="Cancel"
            variant={isExp ? "critical-primary" : "primary"}
            onConfirm={onConfirm}
        >
            <div>
                {isExp ? (
                    <>
                        <Paragraph>
                            <strong>{plugin.name}</strong> is an experimental plugin that is in active experimentation or development.
                        </Paragraph>
                        <Paragraph className={Margins.top8}>
                            This plugin may not behave correctly and might brick or break some stuff and settings. We are not responsible for any issues, client instability, crashes, or data loss caused by using this plugin.
                        </Paragraph>
                        <Paragraph className={Margins.top8}>
                            Are you sure you want to enable this plugin?
                        </Paragraph>
                    </>
                ) : (
                    <>
                        <Paragraph>
                            <strong>{plugin.name}</strong> is a legacy plugin and is no longer actively maintained or updated.
                        </Paragraph>
                        <Paragraph className={Margins.top8}>
                            Because Discord updates frequently, this plugin may not behave correctly and could cause errors or visual glitches.
                            {warningInfo.replacementPlugin && (
                                <> It has been replaced by <strong>{warningInfo.replacementPlugin}</strong>, which we recommend using instead.</>
                            )}
                        </Paragraph>
                        <Paragraph className={Margins.top8}>
                            Are you sure you want to enable this plugin?
                        </Paragraph>
                    </>
                )}
            </div>
        </ConfirmModal>
    ));
}

interface PluginCardProps extends React.HTMLProps<HTMLDivElement> {
    plugin: Plugin;
    disabled?: boolean;
    onRestartNeeded(name: string, key: string): void;
    isNew?: boolean;
    onMouseEnter?: React.MouseEventHandler<HTMLDivElement>;
    onMouseLeave?: React.MouseEventHandler<HTMLDivElement>;
    onTagClick?: (tag: PluginTag) => void;
    selectedTags?: readonly PluginTag[] | PluginTag[];
    selectMode?: boolean;
    selected?: boolean;
    onSelectToggle?: (pluginName: string, shiftKey: boolean) => void;
}

export function PluginCard({
    plugin,
    disabled,
    onRestartNeeded,
    onMouseEnter,
    onMouseLeave,
    isNew,
    onTagClick,
    selectedTags,
    selectMode,
    selected,
    onSelectToggle
}: PluginCardProps) {
    const canonicalId = (plugin as any).id ?? plugin.name;
    const pluginMeta = PluginMeta[plugin.name] || { folderName: "", userPlugin: false };
    const isEquicordPlugin = pluginMeta.folderName?.startsWith("src/equicordplugins/") ?? false;
    const isVencordPlugin = pluginMeta.folderName?.startsWith("src/plugins/") ?? false;
    const isTestcordPlugin = pluginMeta.folderName?.startsWith("src/testcordplugins/") ?? false;
    const isUserPlugin = pluginMeta?.userPlugin ?? false;
    const isModifiedPlugin = plugin.isModified ?? false;
    const isBDPlugin = pluginMeta.folderName?.startsWith("src/Betterdiscordplugins/") || plugin.tags?.includes("betterdiscord");

    const settingsKey = `plugins.${canonicalId}.enabled` as const;
    const legacyKey = canonicalId !== plugin.name ? `plugins.${plugin.name}.enabled` as const : null;
    // Subscribe to canonical and (if it differs) legacy path so old installs still react.
    const subscribedPaths = PLUGIN_ENABLED_PATHS[canonicalId] ??= [
        settingsKey,
        ...(legacyKey ? [legacyKey] : []),
        ...(isTestcordPlugin ? ["useLegacyTestcordIcons" as const] : [])
    ];
    const { useLegacyTestcordIcons } = useSettings(subscribedPaths);

    const settings = (Settings.plugins as any)[canonicalId] ?? Settings.plugins[plugin.name];

    // Re-render when the stability score for *this* plugin changes (e.g. when
    // history finishes loading from IndexedDB after the Plugins tab opens).
    const [stabilityTick, setStabilityTick] = React.useState(0);
    React.useEffect(() => {
        let lastBadge = PluginHealth.getStability(plugin.name).badge;
        return PluginHealth.subscribe(() => {
            const next = PluginHealth.getStability(plugin.name).badge;
            if (next !== lastBadge) {
                lastBadge = next;
                setStabilityTick(t => t + 1);
            }
        });
    }, [plugin.name]);

    const warning = getPluginWarning(plugin);
    const isEnabled = () => isPluginEnabled(plugin.name);

    function doToggle(wasEnabled: boolean) {
        const nextEnabled = !wasEnabled;

        const setEnabledState = (enabled: boolean) => {
            (Settings.plugins as any)[canonicalId] = (Settings.plugins as any)[canonicalId] ?? {};
            (Settings.plugins as any)[canonicalId].enabled = enabled;
            if (canonicalId !== plugin.name) {
                (Settings.plugins as any)[plugin.name] = (Settings.plugins as any)[plugin.name] ?? {};
                (Settings.plugins as any)[plugin.name].enabled = enabled;
            }
            void PluginHealth.recordPluginChange(canonicalId, enabled);
        };

        // If we're enabling a plugin, make sure all deps are enabled recursively.
        if (!wasEnabled) {
            const { restartNeeded, failures } = startDependenciesRecursive(plugin);

            if (failures.length) {
                logger.error(`Failed to start dependencies for ${plugin.name}: ${failures.join(", ")}`);
                showNotice({
                    message: "Failed to start dependencies: " + failures.join(", "),
                    color: NoticeColors.DANGER
                });

                return;
            }

            if (restartNeeded) {
                // If any dependencies have patches, don't start the plugin yet.
                setEnabledState(true);
                onRestartNeeded(plugin.name, "enabled");
                return;
            }
        }

        // if the plugin requires a restart, don't use stopPlugin/startPlugin. Wait for restart to apply changes.
        if (pluginRequiresRestart(plugin)) {
            setEnabledState(nextEnabled);
            onRestartNeeded(plugin.name, "enabled");
            return;
        }

        // If the plugin is enabled, but hasn't been started, then we can just toggle it off.
        if (wasEnabled && !plugin.started) {
            setEnabledState(false);
            return;
        }

        // Set state in settings before starting so startup checks see it enabled
        setEnabledState(nextEnabled);

        const result = wasEnabled ? stopPlugin(plugin) : startPlugin(plugin);

        if (!result) {
            setEnabledState(wasEnabled);

            const msg = `Error while ${wasEnabled ? "stopping" : "starting"} plugin ${plugin.name}`;
showToast(msg, Toasts.Type.FAILURE, {
                position: Toasts.Position.BOTTOM,
            });
        }
    }

    function toggleEnabled() {
        const wasEnabled = isEnabled();

        if (!wasEnabled && warning && (warning.type === "experimental" || warning.type === "legacy")) {
            showEnableWarningModal(plugin, warning, () => doToggle(false));
            return;
        }

        doToggle(wasEnabled);
    }

    const isTestcordMod = isTestcordModified(plugin, pluginMeta.folderName);
    const testcordModDetails = isTestcordMod ? getTestcordModifiedDetails(plugin, pluginMeta.folderName) : null;

    const pluginDetails = testcordModDetails
        ?? (isModifiedPlugin ? MODIFIED_VENCORD_DETAILS
            : isUserPlugin && !isBDPlugin ? USER_PLUGIN_DETAILS
                : isEquicordPlugin ? EQUICORD_PLUGIN_DETAILS
                    : isVencordPlugin ? VENCORD_PLUGIN_DETAILS
                        : isTestcordPlugin ? (useLegacyTestcordIcons ? LEGACY_TESTCORD_PLUGIN_DETAILS : TESTCORD_PLUGIN_DETAILS)
                            : isBDPlugin ? BD_PLUGIN_DETAILS
                                : undefined);

    const tooltip = pluginDetails?.title || "Unknown Plugin";
    // stabilityTick is referenced so the card re-renders when the badge
    // transitions (e.g. from "unknown" to "stable" after history loads).
    const stability = React.useMemo(
        () => PluginHealth.getStability(plugin.name),
        [plugin.name, stabilityTick]
    );
    const showStabilityBadge = stability.badge === "flaky" || stability.badge === "unstable";
    const stabilityTooltip = showStabilityBadge
        ? `Broken in ${stability.sessionsBroken} of the last ${stability.sessionsSeen} sessions (${Math.round(stability.ratio * 100)}%).`
        : undefined;

    const maxVisibleTags = warning ? 1 : 2;
    const tags = React.useMemo(() => {
        const list = [...(plugin.tags ?? [])];
        if (isTestcordMod && !list.includes("Testcord Modified")) {
            list.unshift("Testcord Modified");
        }
        return list;
    }, [plugin.tags, isTestcordMod]);

    const handleWarningClick = (e: React.MouseEvent) => {
        if (!warning?.replacementPlugin) return;
        e.stopPropagation();
        e.preventDefault();
        jumpToPlugin(warning.replacementPlugin);
    };

    const warningTooltipText = warning
        ? warning.replacementPlugin
            ? `${warning.title}: Replaced by ${warning.replacementPlugin} (Click to jump to it)`
            : `${warning.title}: ${warning.description}`
        : "";

    const footer = (
        <div className={cl("card-meta")}>
            <span className={cl("card-source")}>
                {pluginDetails && (
                    <img
                        src={pluginDetails.src}
                        alt={pluginDetails.alt}
                        className={cl("source")}
                    />
                )}
                {tooltip}
            </span>
            <div className={cl("card-badges")}>
                {warning && (
                    <Tooltip text={warningTooltipText}>
                        {({ onMouseEnter: onWarningEnter, onMouseLeave: onWarningLeave }) => (
                            <span
                                className={classes(
                                    cl("card-warning"),
                                    warning.badgeClass || "",
                                    warning.replacementPlugin && cl("warning-clickable")
                                )}
                                onMouseEnter={onWarningEnter}
                                onMouseLeave={onWarningLeave}
                                onClick={handleWarningClick}
                                role={warning.replacementPlugin ? "button" : undefined}
                                tabIndex={warning.replacementPlugin ? 0 : undefined}
                            >
                                <img
                                    src={warning.icon}
                                    alt={warning.label}
                                    className={cl("warning-icon-small")}
                                />
                                {warning.label}
                            </span>
                        )}
                    </Tooltip>
                )}
                {showStabilityBadge && (
                    <span
                        className={cl("card-stability")}
                        data-badge={stability.badge}
                        title={stabilityTooltip}
                    >
                        {stability.badge === "unstable" ? "Unstable" : "Flaky"}
                    </span>
                )}
                {!!tags?.length && (
                    <div className={cl("card-tags")}>
                        {tags.slice(0, maxVisibleTags).map(tag => {
                            const isSelected = selectedTags?.includes(tag as PluginTag);
                            return (
                                <span
                                    key={tag}
                                    className={classes(
                                        cl("card-tag"),
                                        isSelected && cl("card-tag-selected"),
                                        onTagClick && cl("card-tag-clickable")
                                    )}
                                    onClick={onTagClick ? e => {
                                        e.stopPropagation();
                                        onTagClick(tag as PluginTag);
                                    } : undefined}
                                    title={onTagClick ? `Filter by ${tag}` : undefined}
                                    role={onTagClick ? "button" : undefined}
                                    tabIndex={onTagClick ? 0 : undefined}
                                    onKeyDown={onTagClick ? e => {
                                        if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            onTagClick(tag as PluginTag);
                                        }
                                    } : undefined}
                                >
                                    {tag}
                                </span>
                            );
                        })}
                        {tags.length > maxVisibleTags && (
                            <Tooltip text={tags.slice(maxVisibleTags).join(", ")}>
                                {({ onMouseEnter: onTagEnter, onMouseLeave: onTagLeave }) => (
                                    <span
                                        className={cl("card-tag")}
                                        onMouseEnter={onTagEnter}
                                        onMouseLeave={onTagLeave}
                                    >
                                        +{tags.length - maxVisibleTags}
                                    </span>
                                )}
                            </Tooltip>
                        )}
                    </div>
                )}
            </div>
        </div>
    );

    const warningBadge = warning ? (
        <Tooltip text={warningTooltipText}>
            {({ onMouseEnter: onWarningEnter, onMouseLeave: onWarningLeave }) => (
                <div
                    className={classes(
                        cl("warning-badge"),
                        warning.badgeClass || "",
                        warning.replacementPlugin && cl("warning-clickable")
                    )}
                    onMouseEnter={onWarningEnter}
                    onMouseLeave={onWarningLeave}
                    onClick={handleWarningClick}
                    role={warning.replacementPlugin ? "button" : "img"}
                    aria-label={warning.title}
                    tabIndex={warning.replacementPlugin ? 0 : undefined}
                >
                    <img
                        src={warning.icon}
                        alt={warning.label}
                        className={cl("warning-icon")}
                    />
                </div>
            )}
        </Tooltip>
    ) : null;

    return (
        <AddonCard
            name={(TestcordHelperSettings?.store?.splitPluginNames ?? true) ? splitPluginsNamesSyntax(plugin.name) : plugin.name}
            tooltip={tooltip}
            description={plugin.description}
            isNew={isNew}
            warningBadge={warningBadge}
            enabled={isEnabled()}
            setEnabled={toggleEnabled}
            disabled={disabled}
            className={selectMode ? classes(cl("card-selectable"), selected && cl("card-selected")) : undefined}
            leadingControl={selectMode ? (
                <span className={cl("select-checkbox")}>
                    <Checkbox
                        value={Boolean(selected)}
                        displayOnly
                        size={20}
                        onChange={noop}
                    />
                </span>
            ) : undefined}
            role={selectMode ? "checkbox" : undefined}
            ariaChecked={selectMode ? Boolean(selected) : undefined}
            tabIndex={selectMode ? 0 : undefined}
            onClick={selectMode ? e => {
                onSelectToggle?.(plugin.name, e.shiftKey);
            } : undefined}
            onKeyDown={selectMode ? e => {
                if (e.target !== e.currentTarget) return;
                if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    onSelectToggle?.(plugin.name, e.shiftKey);
                }
            } : undefined}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
            infoButton={
                <button
                    type="button"
                    onClick={e => {
                        e.stopPropagation();
                        openPluginModal(plugin, onRestartNeeded);
                    }}
                    className={cl("info-button")}
                >
                    {hasAnyVisibleSettings(plugin)
                        ? <CogWheel className={cl("info-icon")} />
                        : <InfoIcon className={cl("info-icon")} />
                    }
                </button>
            }
            footer={footer}
        />
    );
}
