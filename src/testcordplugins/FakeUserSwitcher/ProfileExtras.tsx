/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { FormSwitch } from "@components/FormSwitch";
import { findComponentByCodeLazy } from "@webpack";
import { Button, React, Select, Text, TextInput } from "@webpack/common";

import { GAME_TIME_TIERS, GAME_VARIETY_TIERS, GIFTING_BADGES, STREAMING_TIERS } from "./badges";
import type { CosmeticConfig, Cosmetics } from "./cosmetics";
import { notify, parseAccountAgeDate, parseAccountAgeYear, parseCosmeticConfig, parseStringArray, settings } from "./data";

const NativeProfileFramePreview = findComponentByCodeLazy("DT/PwH");

interface ProfileFrameFieldsProps {
    frames: Cosmetics["frames"];
}

function FrameFallbackPreview({ skuId, name }: { skuId: string; name: string; }) {
    return (
        <img
            src={`https://cdn.discordapp.com/media/v1/collectibles-shop/${skuId}/static`}
            alt={name}
            className="fus-mf-effect-img"
            onError={e => { (e.target as HTMLImageElement).style.display = "none"; }}
        />
    );
}

function ProfileFramePreview({ skuId, name, config }: { skuId: string; name: string; config: CosmeticConfig; }) {
    const Native = NativeProfileFramePreview.$$vencordGetWrappedComponent?.();
    if (!Native) return <FrameFallbackPreview skuId={skuId} name={name} />;
    return (
        <ErrorBoundary fallback={() => <FrameFallbackPreview skuId={skuId} name={name} />}>
            <Native frame={config} />
        </ErrorBoundary>
    );
}

export function BadgeFields() {
    const gifting = parseStringArray(settings.store.manualGiftingBadgeIds);
    const year = parseAccountAgeYear(settings.store.manualAccountAgeYear);
    const date = settings.store.manualAccountAgeDate || (year == null ? "" : `${year}-01-01`);
    return <>
        <FormSwitch title="Account Age badge" description="Show the age badge using its own creation date without changing Member Since." value={settings.store.manualShowAccountAgeBadge} onChange={v => { settings.store.manualShowAccountAgeBadge = v; notify(); }} />
        <div className="fus-mf-field">
            <div className="fus-mf-section-label">Badge creation date</div>
            <TextInput name="manualAccountAgeDate" aria-label="Badge creation date" type="text" value={date} placeholder="YYYY-MM-DD" error={date && parseAccountAgeDate(date) == null ? "Enter a valid date in YYYY-MM-DD format, no later than today." : undefined} onChange={value => { settings.store.manualAccountAgeDate = value; settings.store.manualAccountAgeYear = ""; notify(); }} />
            <Text variant="text-sm/normal" className="vc-fus-cosmetics-hint">Set any past date to change the badge's age, tier, and progress. Leave blank to follow your profile's creation date.</Text>
            {date ? <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={() => { settings.store.manualAccountAgeDate = ""; settings.store.manualAccountAgeYear = ""; notify(); }}>Use profile date</Button> : null}
        </div>
        {([
            ["manualGameTimeHours", "Game Time hours", GAME_TIME_TIERS],
            ["manualStreamHours", "Streaming hours", STREAMING_TIERS],
            ["manualGameVarietyCount", "Game Variety count", GAME_VARIETY_TIERS],
        ] as const).map(([key, label, tiers]) => <div className="fus-mf-field" key={key}>
            <div className="fus-mf-section-label">{label}</div>
            <Select options={[{ label: "None", value: -1 }, ...tiers.map(t => ({ label: `${t.name} (${t.threshold})`, value: t.threshold }))]} isSelected={v => v === settings.store[key]} serialize={String} select={v => { settings.store[key] = v; notify(); }} />
            <TextInput type="number" value={String(settings.store[key])} placeholder="Custom amount, or -1 to hide" onChange={raw => {
                const value = Number(raw);
                if (Number.isFinite(value) && value >= -1) { settings.store[key] = value; notify(); }
            }} />
        </div>)}
        <div className="fus-mf-field">
            <div className="fus-mf-section-label">Gifting badge</div>
            <Select options={[{ label: "None", value: "" }, ...GIFTING_BADGES.map(b => ({ label: b.label, value: b.id }))]} isSelected={v => v === (GIFTING_BADGES.findLast(b => gifting.includes(b.id))?.id ?? "")} serialize={String} select={v => { settings.store.manualGiftingBadgeIds = JSON.stringify(v ? [v] : []); notify(); }} />
        </div>
    </>;
}

export function NameTagFields() {
    return <>
        <div className="fus-mf-field">
            <div className="fus-mf-section-label">Name tag flair</div>
            <Select options={[{ label: "None", value: "none" }, { label: "App", value: "app" }, { label: "Verified App", value: "verifiedApp" }, { label: "Official", value: "official" }]} isSelected={v => v === settings.store.manualFlair} serialize={String} select={v => { settings.store.manualFlair = v; notify(); }} />
        </div>
        <div className="fus-mf-field">
            <div className="fus-mf-section-label">Discriminator</div>
            <TextInput value={settings.store.manualDiscriminator} placeholder="0" onChange={value => { settings.store.manualDiscriminator = value; notify(); }} />
        </div>
        <FormSwitch value={settings.store.manualBot} onChange={value => { settings.store.manualBot = value; notify(); }} description="Show the profile as a bot user." title="Bot" />
    </>;
}

export function StatusFields() {
    return <>
        <div className="fus-mf-field">
            <div className="fus-mf-section-label">Custom status text</div>
            <TextInput value={settings.store.manualStatusText} onChange={v => { settings.store.manualStatusText = v; notify(); }} />
        </div>
        <div className="fus-mf-field">
            <div className="fus-mf-section-label">Status emoji or custom emoji name</div>
            <TextInput value={settings.store.manualStatusEmojiName} placeholder="🎮" onChange={v => { settings.store.manualStatusEmojiName = v; notify(); }} />
        </div>
        <div className="fus-mf-field">
            <div className="fus-mf-section-label">Custom emoji ID (optional)</div>
            <TextInput value={settings.store.manualStatusEmojiId} placeholder="Leave blank for a Unicode emoji" onChange={v => { settings.store.manualStatusEmojiId = v; notify(); }} />
        </div>
        <FormSwitch title="Animated status emoji" description="Animate a custom emoji in the local status." value={settings.store.manualStatusEmojiAnimated} onChange={v => { settings.store.manualStatusEmojiAnimated = v; notify(); }} />
        <FormSwitch title="Spoof custom status" description="Show this status locally without publishing it." value={settings.store.spoofStatus} onChange={v => { settings.store.spoofStatus = v; }} />
    </>;
}

export function ProfileFrameFields({ frames }: ProfileFrameFieldsProps) {
    const frame = parseCosmeticConfig(settings.store.manualProfileFrameConfig);
    const selectedSkuId = typeof frame?.skuId === "string" ? frame.skuId : "";
    return <>
        <div className="fus-mf-effect-grid fus-mf-grid-scroll">
            <div
                className={`fus-mf-effect-item ${!selectedSkuId ? "fus-mf-effect-item--selected" : ""}`}
                onClick={() => { settings.store.manualProfileFrameConfig = "null"; notify(); }}
            >
                <div className="fus-mf-effect-preview">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                    </svg>
                </div>
                <span className="fus-mf-effect-label">None</span>
            </div>
            {frames.map(f => (
                <div
                    key={f.skuId}
                    className={`fus-mf-effect-item ${selectedSkuId === f.skuId ? "fus-mf-effect-item--selected" : ""}`}
                    title={f.name}
                    onClick={() => {
                        const next = selectedSkuId === f.skuId ? null : f.config;
                        settings.store.manualProfileFrameConfig = JSON.stringify(next);
                        notify();
                    }}
                >
                    <div className="fus-mf-effect-preview">
                        <ProfileFramePreview skuId={f.skuId} name={f.name} config={f.config} />
                    </div>
                    <span className="fus-mf-effect-label">{f.name}</span>
                </div>
            ))}
        </div>
        <FormSwitch
            title="Spoof profile frame"
            description="Show the selected profile frame locally."
            value={settings.store.spoofProfileFrame}
            onChange={v => { settings.store.spoofProfileFrame = v; }}
            hideBorder
        />
    </>;
}
