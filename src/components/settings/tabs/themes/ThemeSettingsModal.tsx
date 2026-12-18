/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "../plugins/PluginModal.css";
import "../plugins/components/styles.css";
import "./ThemeSettingsModal.css";

import { Settings, type ThemeSettingOverrides } from "@api/Settings";
import { BaseText } from "@components/BaseText";
import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Switch } from "@components/Switch";
import { Text } from "@components/Text";
import { UserThemeHeader } from "@main/themes";
import {
    applyHexPreservingAlpha,
    cleanThemeOverrides,
    countThemeOverrides,
    cssColorToHex,
    parseThemeSettings,
    type ThemeAttributeSetting,
    type ThemeImportSetting,
    type ThemeVariableSetting,
} from "@shared/themeSettings";
import { classNameFactory } from "@utils/css";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { findComponentByCodeLazy } from "@webpack";
import { Modal, openModal, React, Select, showToast, TextInput, Tooltip, useCallback, useEffect, useMemo, useRef, useState } from "@webpack/common";
import { PropsWithChildren } from "react";

import { GithubButton, WebsiteButton } from "../plugins/PluginModalButtons";

const modalCl = classNameFactory("vc-plugin-modal-");
const settingCl = classNameFactory("vc-plugins-setting-");
const cl = classNameFactory("vc-theme-settings-");

const ConfirmModal = findComponentByCodeLazy('parentComponent:"ConfirmModal"');
const WarningIcon = findComponentByCodeLazy("3.15H3.29c-1.74");

type CategoryFilter = "all" | "options" | "colors" | "variables" | "modified";

export interface ThemeSettingsModalProps {
    modalProps: any;
    theme: UserThemeHeader;
    title: string;
    themeKey: string;
    isLocal: boolean;
    enabled: boolean;
    initialCss?: string;
    loadCss: () => Promise<string>;
    onEnableTheme?: () => void;
    onViewCode?: () => void;
}

interface ThemeSettingCardProps extends PropsWithChildren {
    title: string;
    description?: string;
    inlineSetting?: boolean;
    tag?: "label" | "div";
    isModified?: boolean;
    onReset?: () => void;
}

function ThemeSettingCard({
    tag: Tag = "div",
    title,
    description,
    inlineSetting,
    isModified,
    onReset,
    children,
}: ThemeSettingCardProps) {
    return (
        <Tag className={settingCl("section")}>
            <div className={classes(settingCl("content"), inlineSetting && settingCl("inline"))}>
                <div className={settingCl("label")}>
                    <div className={cl("title-row")}>
                        <BaseText className={settingCl("title")} size="md" weight="medium">
                            {title}
                        </BaseText>
                        {isModified && onReset && (
                            <button
                                type="button"
                                className={cl("reset-link")}
                                onClick={e => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    onReset();
                                }}
                            >
                                Reset
                            </button>
                        )}
                    </div>
                    {description && (
                        <BaseText className={settingCl("description")} size="sm">
                            {description}
                        </BaseText>
                    )}
                </div>
                {children}
            </div>
        </Tag>
    );
}

function writeThemeOverrides(themeKey: string, next: ThemeSettingOverrides) {
    const cleaned = cleanThemeOverrides(next);
    const updated = { ...(Settings.themeSettings ?? {}) };
    if (cleaned) {
        updated[themeKey] = cleaned;
    } else {
        delete updated[themeKey];
    }
    Settings.themeSettings = updated;
}

export function ThemeSettingsModal({
    modalProps,
    theme,
    title,
    themeKey,
    isLocal,
    enabled: initialEnabled,
    initialCss,
    loadCss,
    onEnableTheme,
    onViewCode,
}: ThemeSettingsModalProps) {
    const [css, setCss] = useState<string | null>(initialCss ?? null);
    const [loading, setLoading] = useState(initialCss == null);
    const [error, setError] = useState<string | null>(null);
    const [isEnabled, setIsEnabled] = useState(initialEnabled);
    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState<CategoryFilter>("all");

    const [overrides, setOverrides] = useState<ThemeSettingOverrides>(() => {
        const saved = Settings.themeSettings?.[themeKey];
        return saved ? structuredClone(saved) : {};
    });

    const pendingSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const latestOverridesRef = useRef<ThemeSettingOverrides>(overrides);
    latestOverridesRef.current = overrides;

    const flushPendingSave = useCallback(() => {
        if (pendingSaveTimerRef.current !== null) {
            clearTimeout(pendingSaveTimerRef.current);
            pendingSaveTimerRef.current = null;
            writeThemeOverrides(themeKey, latestOverridesRef.current);
        }
    }, [themeKey]);

    useEffect(() => {
        return () => flushPendingSave();
    }, [flushPendingSave]);

    const handleClose = useCallback(() => {
        flushPendingSave();
        modalProps.onClose();
    }, [flushPendingSave, modalProps]);

    const fetchCss = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const loaded = await loadCss();
            setCss(loaded);
        } catch (err: any) {
            setError(err?.message || "Failed to load theme CSS.");
        } finally {
            setLoading(false);
        }
    }, [loadCss]);

    useEffect(() => {
        if (initialCss == null) {
            void fetchCss();
        }
    }, [initialCss, fetchCss]);

    const parsed = useMemo(() => {
        if (css == null) return null;
        return parseThemeSettings(css);
    }, [css]);

    const commitOverrides = useCallback((next: ThemeSettingOverrides, debounceMs = 0) => {
        setOverrides(next);
        latestOverridesRef.current = next;

        if (pendingSaveTimerRef.current !== null) {
            clearTimeout(pendingSaveTimerRef.current);
            pendingSaveTimerRef.current = null;
        }

        if (debounceMs > 0) {
            pendingSaveTimerRef.current = setTimeout(() => {
                pendingSaveTimerRef.current = null;
                writeThemeOverrides(themeKey, latestOverridesRef.current);
            }, debounceMs);
        } else {
            writeThemeOverrides(themeKey, next);
        }
    }, [themeKey]);

    const setVariableValue = useCallback((variable: ThemeVariableSetting, value: string, debounceMs = 0) => {
        const nextVars = { ...(latestOverridesRef.current.variables ?? {}) };
        const nextScopes = { ...(latestOverridesRef.current.variableScopes ?? {}) };

        if (value.trim() === variable.defaultValue.trim()) {
            delete nextVars[variable.name];
            delete nextScopes[variable.name];
        } else {
            nextVars[variable.name] = value;
            nextScopes[variable.name] = variable.scope;
        }

        commitOverrides({
            ...latestOverridesRef.current,
            variables: nextVars,
            variableScopes: nextScopes,
        }, debounceMs);
    }, [commitOverrides]);

    const resetVariable = useCallback((variable: ThemeVariableSetting) => {
        const nextVars = { ...(latestOverridesRef.current.variables ?? {}) };
        const nextScopes = { ...(latestOverridesRef.current.variableScopes ?? {}) };
        delete nextVars[variable.name];
        delete nextScopes[variable.name];
        commitOverrides({
            ...latestOverridesRef.current,
            variables: nextVars,
            variableScopes: nextScopes,
        });
    }, [commitOverrides]);

    const setAttributeValue = useCallback((attr: ThemeAttributeSetting, value: string | null) => {
        const nextAttrs = { ...(latestOverridesRef.current.attributes ?? {}) };
        if (value === null) {
            delete nextAttrs[attr.attribute];
        } else {
            nextAttrs[attr.attribute] = value;
        }
        commitOverrides({
            ...latestOverridesRef.current,
            attributes: nextAttrs,
        });
    }, [commitOverrides]);

    const toggleImport = useCallback((imp: ThemeImportSetting, enabled: boolean) => {
        const current = new Set(latestOverridesRef.current.disabledImports ?? []);
        if (enabled) current.delete(imp.url);
        else current.add(imp.url);
        commitOverrides({
            ...latestOverridesRef.current,
            disabledImports: Array.from(current),
        });
    }, [commitOverrides]);

    const handleResetClick = useCallback(() => {
        openModal(props => (
            <ConfirmModal
                {...props}
                className={modalCl("confirm")}
                header="Reset Theme Settings"
                confirmText="Reset"
                cancelText="Cancel"
                onConfirm={() => {
                    commitOverrides({});
                    showToast({
                        text: `Settings for ${title} have been reset.`,
                        variant: "success",
                        position: "top",
                    });
                }}
                onCancel={props.onClose}
            >
                <Paragraph>
                    Are you sure you want to reset all settings for <strong>{title}</strong> to their default values?
                </Paragraph>
                <div className={classes(Margins.top16, modalCl("warning"))}>
                    <WarningIcon color="var(--text-feedback-critical)" />
                    <span>This action cannot be undone.</span>
                </div>
            </ConfirmModal>
        ));
    }, [commitOverrides, title]);

    const customizedCount = countThemeOverrides(overrides);
    const totalCount = parsed
        ? parsed.variables.length + parsed.attributes.length + parsed.imports.length
        : 0;

    const optionVarCount = parsed
        ? parsed.variables.filter(v => v.kind === "boolean" || v.kind === "select").length + parsed.attributes.length + parsed.imports.length
        : 0;
    const colorVarCount = parsed
        ? parsed.variables.filter(v => v.kind === "color").length
        : 0;
    const textVarCount = parsed
        ? parsed.variables.filter(v => v.kind === "text").length
        : 0;

    useEffect(() => {
        if (filter === "modified" && customizedCount === 0) {
            setFilter("all");
        }
    }, [filter, customizedCount]);

    const filterOptions = useMemo(() => {
        const opts: { label: string; value: CategoryFilter; }[] = [
            { label: `All (${totalCount})`, value: "all" },
        ];
        if (optionVarCount > 0) opts.push({ label: `Options (${optionVarCount})`, value: "options" });
        if (colorVarCount > 0) opts.push({ label: `Colors (${colorVarCount})`, value: "colors" });
        if (textVarCount > 0) opts.push({ label: `Variables (${textVarCount})`, value: "variables" });
        if (customizedCount > 0) opts.push({ label: `Modified (${customizedCount})`, value: "modified" });
        return opts;
    }, [totalCount, optionVarCount, colorVarCount, textVarCount, customizedCount]);

    const query = search.trim().toLowerCase();

    const filteredAttributes = useMemo(() => {
        if (!parsed) return [];
        if (filter === "colors" || filter === "variables") return [];
        return parsed.attributes.filter(attr => {
            const isModified = overrides.attributes?.[attr.attribute] !== undefined;
            if (filter === "modified" && !isModified) return false;
            if (!query) return true;
            return attr.label.toLowerCase().includes(query)
                || attr.attribute.toLowerCase().includes(query)
                || (attr.description?.toLowerCase().includes(query) ?? false);
        });
    }, [parsed, filter, overrides.attributes, query]);

    const filteredImports = useMemo(() => {
        if (!parsed) return [];
        if (filter === "colors" || filter === "variables") return [];
        const disabled = new Set(overrides.disabledImports ?? []);
        return parsed.imports.filter(imp => {
            const isModified = disabled.has(imp.url);
            if (filter === "modified" && !isModified) return false;
            if (!query) return true;
            return imp.label.toLowerCase().includes(query) || imp.url.toLowerCase().includes(query);
        });
    }, [parsed, filter, overrides.disabledImports, query]);

    const groupedVariables = useMemo(() => {
        if (!parsed) return [] as { section: string; items: ThemeVariableSetting[]; }[];

        const groups = new Map<string, ThemeVariableSetting[]>();
        for (const variable of parsed.variables) {
            const isModified = overrides.variables?.[variable.name] !== undefined;
            if (filter === "modified" && !isModified) continue;
            if (filter === "options" && variable.kind !== "boolean" && variable.kind !== "select") continue;
            if (filter === "colors" && variable.kind !== "color") continue;
            if (filter === "variables" && variable.kind !== "text") continue;

            if (query) {
                const hay = [
                    variable.label,
                    variable.name,
                    variable.section,
                    variable.description ?? "",
                    variable.defaultValue,
                ].join(" ").toLowerCase();
                if (!hay.includes(query)) continue;
            }

            const list = groups.get(variable.section) ?? [];
            list.push(variable);
            groups.set(variable.section, list);
        }

        return Array.from(groups, ([section, items]) => ({ section, items }));
    }, [parsed, filter, overrides.variables, query]);

    const hasFilteredResults = filteredAttributes.length > 0 || filteredImports.length > 0 || groupedVariables.length > 0;
    const disabledImportSet = useMemo(() => new Set(overrides.disabledImports ?? []), [overrides.disabledImports]);

    const renderVariable = (variable: ThemeVariableSetting) => {
        const overrideVal = overrides.variables?.[variable.name];
        const isModified = overrideVal !== undefined;
        const currentValue = overrideVal ?? variable.defaultValue;

        const selectedOptionDesc = variable.options?.find(
            o => o.value.toLowerCase() === currentValue.trim().toLowerCase()
        )?.description;

        const description = (variable.kind === "select" && selectedOptionDesc)
            ? selectedOptionDesc
            : variable.description || variable.name;

        if (variable.kind === "boolean" && variable.trueValue != null && variable.falseValue != null) {
            return (
                <ThemeSettingCard
                    key={variable.name}
                    tag="label"
                    title={variable.label}
                    description={description}
                    inlineSetting
                    isModified={isModified}
                    onReset={() => resetVariable(variable)}
                >
                    <Switch
                        checked={currentValue.trim().toLowerCase() === variable.trueValue.toLowerCase()}
                        onChange={checked => setVariableValue(variable, checked ? variable.trueValue! : variable.falseValue!)}
                    />
                </ThemeSettingCard>
            );
        }

        if (variable.kind === "select" && variable.options?.length) {
            const selectOptions = variable.options.some(o => o.value === currentValue)
                ? variable.options.map(o => ({ label: o.label, value: o.value }))
                : [{ label: currentValue, value: currentValue }, ...variable.options.map(o => ({ label: o.label, value: o.value }))];

            return (
                <ThemeSettingCard
                    key={variable.name}
                    title={variable.label}
                    description={description}
                    isModified={isModified}
                    onReset={() => resetVariable(variable)}
                >
                    <Select
                        placeholder="Select an option"
                        maxVisibleItems={5}
                        closeOnSelect={true}
                        select={val => setVariableValue(variable, val)}
                        isSelected={v => v === currentValue}
                        serialize={v => String(v)}
                        options={selectOptions}
                    />
                </ThemeSettingCard>
            );
        }

        if (variable.kind === "color") {
            return (
                <ThemeSettingCard
                    key={variable.name}
                    title={variable.label}
                    description={description}
                    isModified={isModified}
                    onReset={() => resetVariable(variable)}
                >
                    <div className={cl("color-row")}>
                        <label className={cl("swatch")} title="Pick color">
                            <span
                                className={cl("swatch-fill")}
                                style={{ background: currentValue }}
                            />
                            <input
                                type="color"
                                className={cl("color-native")}
                                value={cssColorToHex(currentValue) ?? "#5865f2"}
                                onChange={e => {
                                    const nextColor = applyHexPreservingAlpha(e.currentTarget.value, currentValue);
                                    setVariableValue(variable, nextColor, 40);
                                }}
                            />
                        </label>
                        <div className={cl("color-input-wrap")}>
                            <TextInput
                                type="text"
                                placeholder={variable.defaultValue}
                                value={currentValue}
                                onChange={val => setVariableValue(variable, val, 140)}
                                maxLength={null}
                            />
                        </div>
                    </div>
                </ThemeSettingCard>
            );
        }

        return (
            <ThemeSettingCard
                key={variable.name}
                title={variable.label}
                description={description}
                isModified={isModified}
                onReset={() => resetVariable(variable)}
            >
                <TextInput
                    type="text"
                    placeholder={variable.defaultValue}
                    value={currentValue}
                    onChange={val => setVariableValue(variable, val, 140)}
                    maxLength={null}
                />
            </ThemeSettingCard>
        );
    };

    const renderAttribute = (attr: ThemeAttributeSetting) => {
        const overrideVal = overrides.attributes?.[attr.attribute];
        const isModified = overrideVal !== undefined;
        const isMultiSelect = !attr.negated && attr.values.length > 1;
        const checked = attr.negated
            ? overrideVal === undefined
            : overrideVal !== undefined;

        if (isMultiSelect) {
            const options = [
                { label: "Default", value: "" },
                ...attr.values.map(val => ({ label: val, value: val })),
            ];
            return (
                <ThemeSettingCard
                    key={attr.attribute}
                    title={attr.label}
                    description={attr.description}
                    isModified={isModified}
                    onReset={() => setAttributeValue(attr, null)}
                >
                    <Select
                        placeholder="Select an option"
                        maxVisibleItems={5}
                        closeOnSelect={true}
                        select={val => setAttributeValue(attr, val || null)}
                        isSelected={v => v === (overrideVal ?? "")}
                        serialize={v => String(v)}
                        options={options}
                    />
                </ThemeSettingCard>
            );
        }

        return (
            <ThemeSettingCard
                key={attr.attribute}
                tag="label"
                title={attr.label}
                description={attr.description}
                inlineSetting
                isModified={isModified}
                onReset={() => setAttributeValue(attr, null)}
            >
                <Switch
                    checked={checked}
                    onChange={nextChecked => {
                        if (attr.negated) {
                            setAttributeValue(attr, nextChecked ? null : attr.triggerValue);
                        } else {
                            setAttributeValue(attr, nextChecked ? attr.triggerValue : null);
                        }
                    }}
                />
            </ThemeSettingCard>
        );
    };

    const renderImport = (imp: ThemeImportSetting) => {
        const isDisabled = disabledImportSet.has(imp.url);
        return (
            <ThemeSettingCard
                key={imp.url}
                tag="label"
                title={imp.label}
                description={imp.url}
                inlineSetting
                isModified={isDisabled}
                onReset={() => toggleImport(imp, true)}
            >
                <Switch
                    checked={!isDisabled}
                    onChange={nextEnabled => toggleImport(imp, nextEnabled)}
                />
            </ThemeSettingCard>
        );
    };

    function renderSettingsBody() {
        if (loading) {
            return <Paragraph>Loading theme settings...</Paragraph>;
        }
        if (error) {
            return (
                <Flex flexDirection="column" gap="8px" alignItems="flex-start">
                    <Paragraph>{error}</Paragraph>
                    <Button size="small" variant="secondary" onClick={() => void fetchCss()}>
                        Retry
                    </Button>
                </Flex>
            );
        }
        if (totalCount === 0) {
            return (
                <Paragraph>
                    There are no customizable settings for this theme.
                </Paragraph>
            );
        }

        return (
            <>
                <div className={cl("toolbar")}>
                    <TextInput
                        placeholder="Search settings..."
                        value={search}
                        onChange={setSearch}
                    />
                    <Select
                        options={filterOptions}
                        select={setFilter}
                        isSelected={v => v === filter}
                        serialize={v => v}
                    />
                </div>

                {!hasFilteredResults ? (
                    <Paragraph>No settings match your search.</Paragraph>
                ) : (
                    <>
                        {filteredAttributes.length > 0 && (
                            <div className={cl("group")}>
                                <Heading tag="h3" className={cl("group-heading")}>Theme Feature Flags</Heading>
                                <div className="vc-plugins-settings">
                                    {filteredAttributes.map(renderAttribute)}
                                </div>
                            </div>
                        )}

                        {filteredImports.length > 0 && (
                            <div className={cl("group")}>
                                <Heading tag="h3" className={cl("group-heading")}>Bundled Imports</Heading>
                                <div className="vc-plugins-settings">
                                    {filteredImports.map(renderImport)}
                                </div>
                            </div>
                        )}

                        {groupedVariables.map(group => (
                            <div key={group.section} className={cl("group")}>
                                {(groupedVariables.length > 1 || filteredAttributes.length > 0 || filteredImports.length > 0) && (
                                    <Heading tag="h3" className={cl("group-heading")}>{group.section}</Heading>
                                )}
                                <div className="vc-plugins-settings">
                                    {group.items.map(renderVariable)}
                                </div>
                            </div>
                        ))}
                    </>
                )}
            </>
        );
    }

    const tags = useMemo(() => {
        const list: string[] = [isLocal ? "Local Theme" : "Online Theme"];
        if (theme.version) list.push(`v${theme.version}`);
        if (theme.author) list.push(`By ${theme.author}`);
        if (customizedCount > 0) list.push(`${customizedCount} customized`);
        return list;
    }, [isLocal, theme.version, theme.author, customizedCount]);

    return (
        <Modal
            transitionState={modalProps.transitionState}
            onClose={handleClose}
            size="lg"
            actionBarInput={
                <div className={modalCl("footer")}>
                    <Flex flexDirection="column" style={{ width: "100%" }}>
                        <Flex style={{ justifyContent: "space-between", alignItems: "center" }}>
                            {totalCount > 0 ? (
                                <Tooltip text="Reset to default settings" shouldShow={customizedCount > 0}>
                                    {({ onMouseEnter, onMouseLeave }) => (
                                        <Button
                                            variant="dangerPrimary"
                                            size="small"
                                            disabled={customizedCount === 0}
                                            onClick={handleResetClick}
                                            onMouseEnter={onMouseEnter}
                                            onMouseLeave={onMouseLeave}
                                        >
                                            Reset
                                        </Button>
                                    )}
                                </Tooltip>
                            ) : <div />}

                            <Flex style={{ gap: 8, alignItems: "center" }}>
                                {onViewCode && (
                                    <Button
                                        size="small"
                                        variant="secondary"
                                        onClick={() => {
                                            handleClose();
                                            onViewCode();
                                        }}
                                    >
                                        {isLocal ? "Edit Code" : "View Code"}
                                    </Button>
                                )}
                                {(theme.source || theme.website) && (
                                    <div className={modalCl("links")}>
                                        {theme.source && (
                                            <GithubButton text="Source Code" href={theme.source} />
                                        )}
                                        {theme.website && (
                                            <WebsiteButton text="Website" href={theme.website} />
                                        )}
                                    </div>
                                )}
                            </Flex>
                        </Flex>
                    </Flex>
                </div>
            }
            title={
                <div className={modalCl("header")}>
                    <Text tag="h1" weight="semibold" size="lg">
                        {title}
                    </Text>
                </div>
            }
            subtitle={
                <div className={modalCl("info")}>
                    <div>
                        <Paragraph size="md">{theme.description || "No description provided."}</Paragraph>
                        <div className={modalCl("tags")}>
                            {tags.map(tag => (
                                <div key={tag} className={modalCl("tag")}>{tag}</div>
                            ))}
                        </div>
                    </div>
                </div>
            }
        >
            <div className="vc-settings-modal-content">
                {!isEnabled && (
                    <div className={classes(Margins.top16, Margins.bottom16, modalCl("about-box"), cl("disabled-notice"))}>
                        <div>
                            <Text size="md" weight="semibold" color="text-strong">Theme is disabled</Text>
                            <Paragraph size="sm">Your changes are saved and will apply once you enable this theme.</Paragraph>
                        </div>
                        {onEnableTheme && (
                            <Button
                                size="small"
                                variant="primary"
                                onClick={() => {
                                    onEnableTheme();
                                    setIsEnabled(true);
                                }}
                            >
                                Enable Theme
                            </Button>
                        )}
                    </div>
                )}

                <section className={classes(Margins.top8, modalCl("section"))}>
                    <Text size="lg" weight="semibold" color="text-strong" className={Margins.bottom8}>Settings</Text>
                    {renderSettingsBody()}
                </section>
            </div>
        </Modal>
    );
}
