/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Margins } from "@utils/margins";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalProps, ModalRoot, ModalSize } from "@utils/modal";
import { EmojiIntention } from "@vencord/discord-types/enums";
import { findComponentByCodeLazy } from "@webpack";
import { Button, Constants, EmojiStore, Forms, IconUtils, React, RestAPI, ScrollerThin, showToast, Slider, Text, TextInput, Toasts, useEffect, useState, useStateFromStores } from "@webpack/common";

import { clearTarget, type FlairType, GAME_TIME_TIERS, GAME_VARIETY_TIERS, getCachedTarget, getManualProfile, loadTarget, logger, NITRO_LEVELS, saveManualProfile, setEnabled, settings,STREAMING_TIERS, type TieredBadge } from "./data";

const NativeProfileFramePreview = findComponentByCodeLazy("DT/PwH");

let liveProductsPromise: Promise<any[]> | null = null;
function loadLiveProducts() {
    if (!liveProductsPromise) {
        liveProductsPromise = RestAPI.get({
            url: Constants.Endpoints.COLLECTIBLES_CATEGORIES_V2,
            query: { variants_return_style: 2, include_bundles: true, include_dynamic_blocks: true },
        }).then(response => response.body.categories.flatMap((category: any) => category.products))
            .catch(error => {
                liveProductsPromise = null;
                throw error;
            });
    }
    return liveProductsPromise;
}

function collectiblePreviewUrl(skuId: string, animated = false) {
    return `https://cdn.discordapp.com/media/v1/collectibles-shop/${skuId}/${animated ? "animated" : "static"}`;
}

interface NameplatePreset { name: string; src: string; asset: string; skuId: string; palette: string; label: string; }
interface ProfileFramePreset { skuId: string; name: string; config: any; }

let DecorationGridItem: React.ComponentType<any> | null = null;
let DecorationGridDecoration: React.ComponentType<any> | null = null;
let AvatarDecorationModalPreview: React.ComponentType<any> | null = null;

export function setCapturedComponents(components: {
    DecorationGridItem: React.ComponentType<any> | null;
    DecorationGridDecoration: React.ComponentType<any> | null;
    AvatarDecorationModalPreview: React.ComponentType<any> | null;
}) {
    DecorationGridItem = components.DecorationGridItem;
    DecorationGridDecoration = components.DecorationGridDecoration;
    AvatarDecorationModalPreview = components.AvatarDecorationModalPreview;
}

const ID_RE = /^\d{17,20}$/;

async function readImageAsDataUrl(file: File): Promise<string> {
    return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("Failed to read the image."));
        reader.onload = () => {
            if (typeof reader.result === "string") resolve(reader.result);
            else reject(new Error("Failed to read the image."));
        };
        reader.readAsDataURL(file);
    });
}

function SectionLabel({ children }: { children: React.ReactNode; }) {
    return <div className="fup-section-label">{children}</div>;
}

function Collapsible({ label, count, open, onToggle, children }: { label: string; count?: number; open: boolean; onToggle: () => void; children: React.ReactNode; }) {
    return (
        <div className="fup-field">
            <button type="button" className="fup-collapse-header" onClick={onToggle} aria-expanded={open}>
                <span className="fup-collapse-title">
                    {label}{count != null ? ` (${count})` : ""}
                </span>
                <svg className="fup-collapse-chevron" style={{ transform: open ? "rotate(180deg)" : "rotate(0deg)" }} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
            </button>
            {open && <div className="fup-collapse-body">{children}</div>}
        </div>
    );
}

function Field({ label, value, placeholder, onChange, type = "text" }: {
    label: string; value: string; placeholder?: string; onChange: (v: string) => void; type?: string;
}) {
    return (
        <div className="fup-field">
            <SectionLabel>{label}</SectionLabel>
            <input className="fup-input" type={type} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
        </div>
    );
}

function ColorPicker({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void; }) {
    const hex = value ? "#" + Number(value).toString(16).padStart(6, "0") : "";
    const isValidHex = /^#[0-9a-fA-F]{6}$/.test(hex);
    return (
        <div className="fup-field">
            <SectionLabel>{label}</SectionLabel>
            <div className="fup-color-row">
                <input
                    type="color"
                    className="fup-color-swatch"
                    value={isValidHex ? hex : "#5865f2"}
                    onChange={e => {
                        const n = parseInt(e.target.value.replace("#", ""), 16);
                        if (!isNaN(n)) onChange(String(n));
                    }}
                />
                <input
                    className="fup-input fup-color-input"
                    placeholder="#5865f2 (decimal)"
                    value={value}
                    onChange={e => {
                        const v = e.target.value.trim();
                        // Allow clearing or entering raw decimal, or paste hex with #
                        if (v === "") return onChange("");
                        if (v.startsWith("#")) {
                            const n = parseInt(v.replace("#", ""), 16);
                            if (Number.isFinite(n) && n >= 0 && n <= 0xffffff) return onChange(String(n));
                            return;
                        }
                        // Fallback: accept decimal string directly (0-16777215)
                        if (/^\d+$/.test(v)) {
                            const n = Number(v);
                            if (Number.isFinite(n) && n >= 0 && n <= 0xffffff) return onChange(v);
                            return;
                        }
                    }}
                />
                {value && (
                    <button className="fup-clear-btn" onClick={() => onChange("")} title="Clear">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                    </button>
                )}
            </div>
        </div>
    );
}

function ImageUpload({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void; }) {
    const fileRef = React.useRef<HTMLInputElement>(null);
    function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = ev => { if (ev.target?.result) onChange(ev.target.result as string); };
        reader.readAsDataURL(file);
    }
    return (
        <div className="fup-field">
            <SectionLabel>{label}</SectionLabel>
            <div className="fup-image-row">
                <input className="fup-input fup-url-input" placeholder="Image URL or upload..." value={value.startsWith("data:") ? "" : value} onChange={e => onChange(e.target.value)} />
                <button className="fup-file-btn" onClick={() => fileRef.current?.click()} title="Choose a file">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2Z" /></svg>
                </button>
                <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={handleFile} />
                {value && <>
                    <img src={value} alt="" className="fup-preview-avatar" />
                    <button className="fup-clear-btn" onClick={() => onChange("")} title="Delete">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                    </button>
                </>}
            </div>
        </div>
    );
}

function BadgeBtn({ label, icon, active, onClick }: { label: string; icon?: string; active: boolean; onClick: () => void; }) {
    return (
        <button onClick={onClick} className={`fup-badge ${active ? "fup-badge--on" : ""}`}
            style={{ display: "flex", alignItems: "center", gap: 5 }}>
            {icon && <img src={icon} alt="" style={{ width: 16, height: 16, objectFit: "contain", flexShrink: 0 }} />}
            <span>{label}</span>
        </button>
    );
}

// Discord-style tier slider: the badge toggle enables it, the slider picks one of
// the real tier thresholds (the only values Discord itself displays).
function TierPicker({ label, unit, tiers, value, onChange }: { label: string; unit: string; tiers: TieredBadge[]; value: number; onChange: (v: number) => void; }) {
    const on = value >= 0;
    const idx = on ? Math.max(0, tiers.findIndex(t => t.threshold >= value)) : 0;
    return (
        <div className="fup-field">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: on ? 8 : 0 }}>
                <span className="fup-section-label" style={{ marginBottom: 0 }}>{label}</span>
                <button
                    type="button"
                    className={`fup-badge ${on ? "fup-badge--on" : ""}`}
                    onClick={() => onChange(on ? -1 : tiers[0].threshold)}
                >
                    {on ? `On — ${tiers[idx].name} (${tiers[idx].threshold.toLocaleString()} ${unit})` : "Off"}
                </button>
            </div>
            {on && (
                <Slider
                    key={`${label}-${value}`}
                    minValue={0}
                    maxValue={tiers.length - 1}
                    initialValue={idx}
                    markers={tiers.map((_, i) => i)}
                    stickToMarkers={true}
                    keyboardStep={1}
                    onValueChange={(v: number) => onChange(tiers[Math.round(v)].threshold)}
                    onValueRender={(v: number) => `${tiers[Math.round(v)].name} — ${tiers[Math.round(v)].threshold.toLocaleString()} ${unit}`}
                    onMarkerRender={(v: number) => <span style={{ fontSize: 9, opacity: 0.6 }}>{tiers[v].name}</span>}
                />
            )}
        </div>
    );
}

// Emoji picker for the fake status. Same loading path AutoReact uses:
// guild (incl. nitro-boosted) emoji + the full unicode set, searchable.
const EMOJI_GRID_LIMIT = 150;
const EMOJI_SEARCH_LIMIT = 60;

interface PickedEmoji { name: string; id: string | null; animated: boolean; surrogates?: string; }

function StatusEmojiPicker({ onPick }: { onPick: (emoji: PickedEmoji) => void; }) {
    const [query, setQuery] = useState("");
    const [limit, setLimit] = useState(EMOJI_GRID_LIMIT);

    const results = useStateFromStores(
        [EmojiStore],
        () => {
            const custom = Object.values(EmojiStore.getGuilds()).flatMap(guild => guild.usableEmojis);
            const all = [...custom, ...EmojiStore.getDisambiguatedEmojiContext().getDisambiguatedEmoji()];
            const trimmed = query.trim();
            return trimmed
                ? EmojiStore.getSearchResultsOrder(all, trimmed, EMOJI_SEARCH_LIMIT, EmojiIntention.REACTION)
                : all;
        },
        [query]
    );

    const visible = results.length > limit ? results.slice(0, limit) : results;
    const remaining = results.length - visible.length;

    return (
        <div className="fup-emoji-picker">
            <TextInput
                value={query}
                onChange={(text: string) => { setQuery(text); setLimit(EMOJI_GRID_LIMIT); }}
                placeholder="Search all Discord emoji"
            />
            <ScrollerThin fade className="fup-emoji-grid">
                {visible.map((emoji: any, i: number) => (
                    <button
                        key={emoji.type === 1 ? emoji.id : `${emoji.name}:${i}`}
                        type="button"
                        title={`:${emoji.name}:`}
                        className="fup-emoji-cell"
                        onClick={() => onPick(emoji.type === 1
                            ? { name: emoji.name, id: emoji.id, animated: emoji.animated }
                            : { name: emoji.surrogates || emoji.name, id: null, animated: false })}
                    >
                        {emoji.type === 1
                            ? <img src={IconUtils.getEmojiURL({ id: emoji.id, animated: emoji.animated, size: 32 })} alt={emoji.name} width={28} height={28} />
                            : emoji.surrogates}
                    </button>
                ))}
            </ScrollerThin>
            {remaining > 0 && (
                <Button
                    size={Button.Sizes.SMALL}
                    color={Button.Colors.TRANSPARENT}
                    look={Button.Looks.LINK}
                    onClick={() => setLimit(l => l + EMOJI_GRID_LIMIT)}
                >
                    Load more ({remaining} left)
                </Button>
            )}
        </div>
    );
}

const BOOST_LEVELS = [
    { label: "None", icon: "" },
    { label: "1 mo", icon: "https://cdn.discordapp.com/badge-icons/51040c70d4f20a921ad6674ff86fc95c.png" },
    { label: "2 mo", icon: "https://cdn.discordapp.com/badge-icons/0e4080d1d333bc7ad29ef6528b6f2fb7.png" },
    { label: "3 mo", icon: "https://cdn.discordapp.com/badge-icons/72bed924410c304dbe3d00a6e593ff59.png" },
    { label: "6 mo", icon: "https://cdn.discordapp.com/badge-icons/df199d2050d3ed4ebf84d64ae83989f8.png" },
    { label: "9 mo", icon: "https://cdn.discordapp.com/badge-icons/996b3e870e8a22ce519b3a50e6bdd52f.png" },
    { label: "12 mo", icon: "https://cdn.discordapp.com/badge-icons/991c9f39ee33d7537d9f408c3e53141e.png" },
    { label: "15 mo", icon: "https://cdn.discordapp.com/badge-icons/cb3ae83c15e970e8f3d410bc62cb8b99.png" },
    { label: "18 mo", icon: "https://cdn.discordapp.com/badge-icons/7142225d31238f6387d9f09efaa02759.png" },
    { label: "24 mo", icon: "https://cdn.discordapp.com/badge-icons/ec92202290b48d0879b7413d2dde3bab.png" },
];

interface DecorationPreset {
    asset: string;
    skuId: string;
    animated: boolean;
    name?: string;
}

interface ProfileEffectPreset {
    id: string;
    skuId: string;
    config: {
        title: string;
        description: string;
        thumbnailPreviewSrc: string;
        animationType: number;
        type: number;
        effects: Array<{
            src: string;
            loop: boolean;
            height: number;
            width: number;
            duration: number;
            start: number;
            loopDelay: number;
            position: { x: number; y: number; };
            zIndex: number;
        }>;
    };
}

const NAMEPLATE_PALETTES = ["cobalt", "crimson", "green", "orange", "pink", "red", "sky", "violet", "yellow"];

const FLAIR_OPTIONS = [
    { id: "none", label: "None" },
    { id: "app", label: "App" },
    { id: "verifiedApp", label: "Verified App" },
    { id: "official", label: "Discord Official" },
] as const;

const GIFTING_BADGES_LIST = [
    { id: "gifting-patron", label: "Patron (1 gift)", icon: "https://cdn.discordapp.com/badge-icons/ac305d1b9481f312ce4419e7f8296558.png" },
    { id: "gifting-champion", label: "Champion (2 gifts)", icon: "https://cdn.discordapp.com/badge-icons/8b7792c4f65953d3ff564f23429cb79e.png" },
    { id: "gifting-luminary", label: "Luminary (3 gifts)", icon: "https://cdn.discordapp.com/badge-icons/3119f5504b2cd09576a323908c7c3517.png" },
    { id: "gifting-icon", label: "Icon (6 gifts)", icon: "https://cdn.discordapp.com/badge-icons/64f2413c9b9803661322aaad25826b62.png" },
    { id: "gifting-hero", label: "Hero (10 gifts)", icon: "https://cdn.discordapp.com/badge-icons/77d65b1f210014a11eb1582ee06ab684.png" },
    { id: "gifting-legend", label: "Legend (20 gifts)", icon: "https://cdn.discordapp.com/badge-icons/7fe346cfc5da1340087d8759a9e7a395.png" }
];

export function FakeUserProfileModal({ modalProps }: { modalProps: ModalProps; }) {
    const initial = getCachedTarget();
    const initialManual = getManualProfile();
    const [value, setValue] = useState(initial?.id ?? settings.store.targetId ?? "");
    const [busy, setBusy] = useState(false);
    const [enabled, setEnabledLocal] = useState(settings.store.spoofActive);
    const [fakeMessages, setFakeMessages] = useState(settings.store.fakeMessages);
    const [sendRealToo, setSendRealToo] = useState(settings.store.sendRealToo);
    const [spoofBadges, setSpoofBadges] = useState(settings.store.spoofBadges);
    const [spoofActivities, setSpoofActivities] = useState(settings.store.spoofActivities);
    const [target, setTarget] = useState(initial);
    const [mode, setMode] = useState(settings.store.targetMode ?? "lookup");
    const [decorations, setDecorations] = useState<DecorationPreset[]>([]);
    const [effects, setEffects] = useState<ProfileEffectPreset[]>([]);
    const [nameplates, setNameplates] = useState<NameplatePreset[]>([]);
    const [frames, setFrames] = useState<ProfileFramePreset[]>([]);
    const [nameplatesLoaded, setNameplatesLoaded] = useState(false);
    const [decoOpen, setDecoOpen] = useState(false);
    const [effectOpen, setEffectOpen] = useState(false);
    const [nameplateOpen, setNameplateOpen] = useState(false);
    const [frameOpen, setFrameOpen] = useState(false);

    useEffect(() => {
        let cancelled = false;
        loadLiveProducts().then(products => {
            if (cancelled) return;
            setDecorations(products.filter(p => p.type === 0 && p.items?.[0]?.asset).map(p => ({
                asset: p.items[0].asset,
                skuId: p.sku_id,
                name: p.name,
                animated: p.items[0].asset.startsWith("a_"),
            })));
            setEffects(products.filter(p => p.type === 1 && p.items?.[0]).map(p => ({
                id: p.sku_id,
                skuId: p.sku_id,
                config: p.items[0],
            })));
            setNameplates(products.filter(p => p.type === 2 && p.items?.[0]?.asset).map(p => ({
                name: p.name,
                src: collectiblePreviewUrl(p.sku_id),
                asset: p.items[0].asset,
                skuId: p.items[0].sku_id,
                palette: p.items[0].palette ?? "",
                label: p.items[0].label ?? p.name,
            })));
            setFrames(products.filter(p => p.type === 3 && p.items?.[0]?.layers?.length).map(p => ({
                skuId: p.sku_id,
                name: p.name,
                config: {
                    ...p.items[0],
                    innerWidth: p.items[0].inner_width,
                    overflowTop: p.items[0].overflow_top,
                    overflowBottom: p.items[0].overflow_bottom,
                    overflowHorizontal: p.items[0].overflow_horizontal,
                },
            })));
            setNameplatesLoaded(true);
        }).catch(e => logger.error("Failed to fetch Discord collectibles", e));
        return () => { cancelled = true; };
    }, []);

    const [manualId, setManualId] = useState(initialManual.id);
    const [manualUsername, setManualUsername] = useState(initialManual.username);
    const [manualGlobalName, setManualGlobalName] = useState(initialManual.globalName);
    const [manualDiscriminator, setManualDiscriminator] = useState(initialManual.discriminator);
    const [manualBio, setManualBio] = useState(initialManual.bio);
    const [manualPronouns, setManualPronouns] = useState(initialManual.pronouns);
    const [manualAccentColor, setManualAccentColor] = useState(initialManual.accentColor);
    const [manualAccentColor2, setManualAccentColor2] = useState(initialManual.accentColor2);
    const [manualAvatarDataUrl, setManualAvatarDataUrl] = useState(initialManual.avatarDataUrl);
    const [manualBannerDataUrl, setManualBannerDataUrl] = useState(initialManual.bannerDataUrl);
    const [manualFlags, setManualFlags] = useState(initialManual.publicFlags);
    const [manualPremiumType, setManualPremiumType] = useState(String(initialManual.premiumType));
    const [manualBot, setManualBot] = useState(initialManual.bot);
    const [manualNitroLevel, setManualNitroLevel] = useState(initialManual.nitroLevel);
    const [manualBoostMonths, setManualBoostMonths] = useState(initialManual.boostMonths);
    const [manualAvatarDecoration, setManualAvatarDecoration] = useState(initialManual.avatarDecoration);
    const [manualCreatedAt, setManualCreatedAt] = useState(initialManual.createdAt);
    const [manualEmail, setManualEmail] = useState(initialManual.email);
    const [manualPhone, setManualPhone] = useState(initialManual.phone);
    const [manualCustomBadgeIds, setManualCustomBadgeIds] = useState<string[]>(initialManual.customBadgeIds ?? []);
    const [manualOldName, setManualOldName] = useState(initialManual.oldName);
    const [manualNitro, setManualNitro] = useState(initialManual.nitro);
    const [manualDecorationAsset, setManualDecorationAsset] = useState(initialManual.decorationAsset);
    const [manualFlair, setManualFlair] = useState<string>(initialManual.flair ?? "none");
    const [manualShowAccountAgeBadge, setManualShowAccountAgeBadge] = useState(initialManual.showAccountAgeBadge ?? true);
    const [manualGameTimeHours, setManualGameTimeHours] = useState(String(initialManual.gameTimeHours ?? -1));
    const [manualStreamHours, setManualStreamHours] = useState(String(initialManual.streamHours ?? -1));
    const [manualGameVarietyCount, setManualGameVarietyCount] = useState(String(initialManual.gameVarietyCount ?? -1));
    const [manualGiftingBadgeIds, setManualGiftingBadgeIds] = useState<string[]>(initialManual.giftingBadgeIds ?? []);
    const [manualStatusText, setManualStatusText] = useState(initialManual.statusText ?? "");
    const [manualStatusEmoji, setManualStatusEmoji] = useState<{ name: string; id: string | null; animated: boolean; } | null>(
        initialManual.statusEmojiId || initialManual.statusEmojiName
            ? { name: initialManual.statusEmojiName, id: initialManual.statusEmojiId || null, animated: initialManual.statusEmojiAnimated }
            : null
    );
    const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
    const [spoofStatus, setSpoofStatus] = useState(settings.store.spoofStatus ?? true);
    const [manualNameplateAsset, setManualNameplateAsset] = useState(initialManual.nameplateAsset);
    const [manualNameplateSkuId, setManualNameplateSkuId] = useState(initialManual.nameplateSkuId);
    const [manualNameplatePalette, setManualNameplatePalette] = useState(initialManual.nameplatePalette);
    const [manualNameplateLabel, setManualNameplateLabel] = useState(initialManual.nameplateLabel);
    const [manualProfileEffectId, setManualProfileEffectId] = useState(initialManual.profileEffectId);
    const [manualProfileEffectAsset, setManualProfileEffectAsset] = useState(initialManual.profileEffectAsset);
    const [manualProfileFrameSkuId, setManualProfileFrameSkuId] = useState(initialManual.profileFrameConfig?.skuId ?? "");
    const [spoofAvatarDecoration, setSpoofAvatarDecoration] = useState(settings.store.spoofAvatarDecoration);
    const [spoofNameplate, setSpoofNameplate] = useState(settings.store.spoofNameplate);
    const [spoofProfileEffect, setSpoofProfileEffect] = useState(settings.store.spoofProfileEffect);
    const [spoofProfileFrame, setSpoofProfileFrame] = useState(settings.store.spoofProfileFrame);

    async function apply() {
        settings.store.targetMode = "lookup";
        const id = value.trim();
        if (!ID_RE.test(id)) {
            showToast("Enter a valid Discord user ID.", Toasts.Type.FAILURE);
            return;
        }
        setBusy(true);
        try {
            const next = await loadTarget(id);
            setTarget(next);
            setEnabled(true);
            setEnabledLocal(true);
            showToast(`Spoofing as ${next.user.username}.`, Toasts.Type.SUCCESS);
        } catch (e: any) {
            logger.error("apply failed", e);
            showToast(e?.message || "Failed to load that user.", Toasts.Type.FAILURE);
        } finally {
            setBusy(false);
        }
    }

    function applyManual() {
        const id = manualId.trim();
        const username = manualUsername.trim();

        const premiumType = Number(manualPremiumType);
        if (!Number.isInteger(premiumType) || premiumType < 0 || premiumType > 3) {
            showToast("Nitro type must be between 0 and 3.", Toasts.Type.FAILURE);
            return;
        }

        // Tier sliders already snap to real tier thresholds — values are always valid.
        const gameTimeHours = Number(manualGameTimeHours);
        const streamHours = Number(manualStreamHours);
        const gameVarietyCount = Number(manualGameVarietyCount);

        const manual = saveManualProfile({
            id,
            username,
            globalName: manualGlobalName.trim(),
            discriminator: manualDiscriminator.trim() || "0",
            bio: manualBio,
            pronouns: manualPronouns,
            accentColor: manualAccentColor.trim(),
            accentColor2: manualAccentColor2.trim(),
            avatarDataUrl: manualAvatarDataUrl,
            bannerDataUrl: manualBannerDataUrl,
            avatarHash: "manual-avatar",
            bannerHash: "manual-banner",
            publicFlags: manualFlags,
            premiumType,
            bot: manualBot,
            nitro: manualNitro,
            nitroLevel: manualNitroLevel,
            boostMonths: manualBoostMonths,
            flair: manualFlair as FlairType,
            showAccountAgeBadge: manualShowAccountAgeBadge,
            gameTimeHours,
            streamHours,
            gameVarietyCount,
            giftingBadgeIds: manualGiftingBadgeIds,
            avatarDecoration: manualAvatarDecoration,
            decorationAsset: manualDecorationAsset,
            avatarDecorationSkuId: decorations.find(d => d.asset === manualAvatarDecoration)?.skuId ?? manualDecorationAsset,
            nameplateAsset: manualNameplateAsset,
            nameplateSkuId: manualNameplateSkuId,
            nameplatePalette: manualNameplatePalette,
            nameplateLabel: manualNameplateLabel,
            profileEffectId: manualProfileEffectId,
            profileEffectAsset: manualProfileEffectAsset,
            profileEffectConfig: effects.find(e => e.skuId === manualProfileEffectId)?.config,
            profileFrameConfig: frames.find(f => f.skuId === manualProfileFrameSkuId)?.config,
            createdAt: manualCreatedAt,
            email: manualEmail,
            phone: manualPhone,
            statusText: manualStatusText.trim(),
            statusEmojiId: manualStatusEmoji?.id ?? "",
            statusEmojiName: manualStatusEmoji?.name ?? "",
            statusEmojiAnimated: manualStatusEmoji?.animated ?? false,
            customBadgeIds: manualCustomBadgeIds,
            oldName: manualOldName,
            copiedUserId: "",
        });

        setTarget(manual);
        setEnabled(true);
        setEnabledLocal(true);
        showToast(`Spoofing as ${username}.`, Toasts.Type.SUCCESS);
    }

    function clear() {
        clearTarget();
        setTarget(null);
        setEnabledLocal(false);
        setValue("");
        showToast("Cleared spoof target.", Toasts.Type.MESSAGE);
    }

    function toggle(v: boolean) {
        if (v && !target) { showToast("Pick a target user first.", Toasts.Type.FAILURE); return; }
        setEnabled(v);
        setEnabledLocal(v);
    }

    async function uploadImage(kind: "avatar" | "banner") {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.onchange = async () => {
            const file = input.files?.[0];
            if (!file) return;
            try {
                const dataUrl = await readImageAsDataUrl(file);
                if (kind === "avatar") setManualAvatarDataUrl(dataUrl);
                else setManualBannerDataUrl(dataUrl);
                showToast(`${kind === "avatar" ? "Avatar" : "Banner"} uploaded.`, Toasts.Type.SUCCESS);
            } catch (e) {
                logger.error("image upload failed", e);
                showToast("Failed to read the image.", Toasts.Type.FAILURE);
            }
        };
        input.click();
    }

    function toggleFlag(flag: number, v: boolean) {
        setManualFlags(current => v ? current | flag : current & ~flag);
    }

    return (
        <ModalRoot {...modalProps} size={ModalSize.LARGE}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>Fake User Profile</Text>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>
            <ModalContent className="fup-content">
                <Forms.FormText className={Margins.bottom8}>
                    Pick a user by ID, or create a fully manual profile. Your client will visually treat you as them.
                </Forms.FormText>

                <SectionLabel>Mode</SectionLabel>
                <Flex style={{ gap: 8 }} className={Margins.bottom16}>
                    <Button
                        color={mode === "lookup" ? Button.Colors.PRIMARY : Button.Colors.TRANSPARENT}
                        onClick={() => { settings.store.targetMode = "lookup"; setMode("lookup"); }}
                    >
                        Lookup user
                    </Button>
                    <Button
                        color={mode === "manual" ? Button.Colors.PRIMARY : Button.Colors.TRANSPARENT}
                        onClick={() => { settings.store.targetMode = "manual"; setMode("manual"); }}
                    >
                        Manual profile
                    </Button>
                </Flex>

                {mode === "lookup" ? (
                    <>
                        <SectionLabel>Target user ID</SectionLabel>
                        <Flex style={{ alignItems: "center", gap: 8 }} className={Margins.bottom16}>
                            <div style={{ flexGrow: 1 }}>
                                <input className="fup-input" placeholder="123456789012345678" value={value} onChange={e => setValue(e.target.value)} autoFocus />
                            </div>
                            <Button onClick={apply} disabled={busy || !value.trim()}>
                                {busy ? "Loading..." : "Apply"}
                            </Button>
                        </Flex>
                    </>
                ) : (
                    <>
                        <SectionLabel>User ID</SectionLabel>
                        <input className="fup-input" value={manualId} onChange={e => setManualId(e.target.value)} placeholder="123456789012345678" />

                        <SectionLabel>Username</SectionLabel>
                        <input className="fup-input" value={manualUsername} onChange={e => setManualUsername(e.target.value)} placeholder="fakeuser" />

                        <SectionLabel>Display name</SectionLabel>
                        <input className="fup-input" value={manualGlobalName} onChange={e => setManualGlobalName(e.target.value)} placeholder="Fake User" />

                        <SectionLabel>Discriminator</SectionLabel>
                        <input className="fup-input" value={manualDiscriminator} onChange={e => setManualDiscriminator(e.target.value)} placeholder="0" />

                        <div className="fup-divider" />

                        <SectionLabel>Bio</SectionLabel>
                        <input className="fup-input" value={manualBio} onChange={e => setManualBio(e.target.value)} placeholder="Anything you want" />

                        <SectionLabel>Pronouns</SectionLabel>
                        <input className="fup-input" value={manualPronouns} onChange={e => setManualPronouns(e.target.value)} placeholder="they/them" />

                        <div className="fup-divider" />

                        <ColorPicker label="Accent color" value={manualAccentColor} onChange={setManualAccentColor} />
                        <ColorPicker label="Accent color 2 (gradient)" value={manualAccentColor2} onChange={setManualAccentColor2} />

                        <div className="fup-divider" />

                        <SectionLabel>Badges</SectionLabel>
                        <div className="fup-badges" style={{ marginBottom: 14 }}>
                            {[
                                { flag: 1 << 0, label: "Discord Staff", icon: "https://cdn.discordapp.com/badge-icons/5e74e9b61934fc1f67c65515d1f7e60d.png" },
                                { flag: 1 << 1, label: "Partnered Server Owner", icon: "https://cdn.discordapp.com/badge-icons/3f9748e53446a137a052f3454e2de41e.png" },
                                { flag: 1 << 2, label: "HypeSquad Events", icon: "https://cdn.discordapp.com/badge-icons/bf01d1073931f921909045f3a39fd264.png" },
                                { flag: 1 << 3, label: "Bug Hunter Lvl 1", icon: "https://cdn.discordapp.com/badge-icons/2717692c7dca7289b35297368a940dd0.png" },
                                { flag: 1 << 6, label: "HypeSquad Bravery", icon: "https://cdn.discordapp.com/badge-icons/8a88d63823d8a71cd5e390baa45efa02.png" },
                                { flag: 1 << 7, label: "HypeSquad Brilliance", icon: "https://cdn.discordapp.com/badge-icons/011940fd013da3f7fb926e4a1cd2e618.png" },
                                { flag: 1 << 8, label: "HypeSquad Balance", icon: "https://cdn.discordapp.com/badge-icons/3aa41de486fa12454c3761e8e223442e.png" },
                                { flag: 1 << 9, label: "Early Supporter", icon: "https://cdn.discordapp.com/badge-icons/7060786766c9c840eb3019e725d2b358.png" },
                                { flag: 1 << 14, label: "Bug Hunter Lvl 2", icon: "https://cdn.discordapp.com/badge-icons/848f79194d4be5ff5f81505cbd0ce1e6.png" },
                                { flag: 1 << 17, label: "Verified Developer", icon: "https://cdn.discordapp.com/badge-icons/6df5892e0f35b051f8b61eace34f4967.png" },
                                { flag: 1 << 18, label: "Former Moderator", icon: "https://cdn.discordapp.com/badge-icons/fee1624003e2fee35cb398e125dc479b.png" },
                                { flag: 1 << 22, label: "Active Developer", icon: "https://cdn.discordapp.com/badge-icons/6bdc42827a38498929a4920da12695d9.png" },
                            ].map(b => (
                                <BadgeBtn key={b.flag} label={b.label} icon={b.icon} active={!!(manualFlags & b.flag)} onClick={() => setManualFlags(v => v ^ b.flag)} />
                            ))}
                        </div>

                        <SectionLabel>Nitro badge tier</SectionLabel>
                        <div className="fup-badges" style={{ marginBottom: 14 }}>
                            {[{ label: "None", icon: "" }, ...NITRO_LEVELS].map((n, i) => (
                                <BadgeBtn key={i} label={n.label} icon={n.icon || undefined} active={manualNitroLevel === (i - 1)} onClick={() => {
                                    const level = i - 1;
                                    setManualNitroLevel(level);
                                    if (level >= 0) {
                                        setManualPremiumType("2");
                                        setManualNitro(true);
                                    } else {
                                        setManualPremiumType("0");
                                        setManualNitro(false);
                                    }
                                }} />
                            ))}
                        </div>

                        <SectionLabel>Boost badge tier</SectionLabel>
                        <div className="fup-badges" style={{ marginBottom: 14 }}>
                            {BOOST_LEVELS.map((b, i) => (
                                <BadgeBtn key={i} label={b.label} icon={b.icon || undefined} active={manualBoostMonths === (i - 1)} onClick={() => setManualBoostMonths(i - 1)} />
                            ))}
                        </div>

                        <SectionLabel>Name tag flair</SectionLabel>
                        <div className="fup-badges" style={{ marginBottom: 14 }}>
                            {FLAIR_OPTIONS.map(f => (
                                <BadgeBtn
                                    key={f.id}
                                    label={f.label}
                                    active={manualFlair === f.id}
                                    onClick={() => {
                                        setManualFlair(f.id);
                                        if (f.id !== "none") setManualBot(true);
                                    }}
                                />
                            ))}
                        </div>
                        {manualFlair !== "none" && (
                            <div className="fup-hint" style={{ marginBottom: 10 }}>
                                Shows the {FLAIR_OPTIONS.find(f => f.id === manualFlair)?.label} tag next to your name in messages and your profile.
                            </div>
                        )}

                        <SectionLabel>New profile badges</SectionLabel>
                        <div className="fup-field">
                            <FormSwitch value={manualShowAccountAgeBadge} onChange={setManualShowAccountAgeBadge} description="Shows the Account Age badge with the tier matching the creation date above." title="Account Age badge" />
                        </div>
                        <TierPicker
                            label="Game Time"
                            unit="hours"
                            tiers={GAME_TIME_TIERS}
                            value={Number(manualGameTimeHours)}
                            onChange={v => setManualGameTimeHours(String(v))}
                        />
                        <TierPicker
                            label="Streaming"
                            unit="hours"
                            tiers={STREAMING_TIERS}
                            value={Number(manualStreamHours)}
                            onChange={v => setManualStreamHours(String(v))}
                        />
                        <TierPicker
                            label="Games Played"
                            unit="games"
                            tiers={GAME_VARIETY_TIERS}
                            value={Number(manualGameVarietyCount)}
                            onChange={v => setManualGameVarietyCount(String(v))}
                        />

                        <SectionLabel>Fake status</SectionLabel>
                        <div className="fup-field">
                            <input
                                className="fup-input"
                                value={manualStatusText}
                                onChange={e => setManualStatusText(e.target.value)}
                                placeholder="Status text (e.g. playing a game...)"
                                maxLength={128}
                            />
                            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                                {manualStatusEmoji && (
                                    <div className="fup-status-emoji">
                                        {manualStatusEmoji.id
                                            ? <img src={IconUtils.getEmojiURL({ id: manualStatusEmoji.id, animated: manualStatusEmoji.animated, size: 32 })} alt={manualStatusEmoji.name} width={28} height={28} />
                                            : <span className="fup-status-emoji-unicode">{manualStatusEmoji.name}</span>}
                                    </div>
                                )}
                                <button type="button" className="fup-badge" onClick={() => setEmojiPickerOpen(o => !o)}>
                                    {emojiPickerOpen ? "Close emoji picker" : (manualStatusEmoji ? `: ${manualStatusEmoji.name} :` : "Pick status emoji")}
                                </button>
                                {manualStatusEmoji && (
                                    <button type="button" className="fup-badge" onClick={() => setManualStatusEmoji(null)}>
                                        Clear
                                    </button>
                                )}
                            </div>
                            {emojiPickerOpen && (
                                <StatusEmojiPicker
                                    onPick={e => { setManualStatusEmoji(e); setEmojiPickerOpen(false); }}
                                />
                            )}
                            <div className="fup-hint">Emoji is shown next to your fake status in the member list and profile. Animated / guild emoji work too (nitro emoji) — no real status is sent anywhere.</div>
                        </div>

                        <SectionLabel>Gifting badges</SectionLabel>
                        <div className="fup-badges" style={{ marginBottom: 14 }}>
                            {GIFTING_BADGES_LIST.map(b => (
                                <BadgeBtn key={b.id} label={b.label} icon={b.icon} active={manualGiftingBadgeIds.includes(b.id)} onClick={() => setManualGiftingBadgeIds(
                                    manualGiftingBadgeIds.includes(b.id) ? manualGiftingBadgeIds.filter(x => x !== b.id) : [...manualGiftingBadgeIds, b.id]
                                )} />
                            ))}
                        </div>

                        <div className="fup-divider" />

                        <SectionLabel>Profile picture</SectionLabel>
                        <ImageUpload label="" value={manualAvatarDataUrl} onChange={setManualAvatarDataUrl} />

                        <SectionLabel>Banner</SectionLabel>
                        <ImageUpload label="" value={manualBannerDataUrl} onChange={setManualBannerDataUrl} />

                        <div className="fup-divider" />

                        <Collapsible label="Avatar decoration" count={decorations.length} open={decoOpen} onToggle={() => setDecoOpen(!decoOpen)}>
                            <div className="fup-decoration-grid">
                                <div
                                    className={`fup-decoration-item ${!manualAvatarDecoration ? "fup-decoration-item--selected" : ""}`}
                                    onClick={() => { setManualAvatarDecoration(""); setManualDecorationAsset(""); }}
                                >
                                    <div className="fup-decoration-preview">
                                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                            <circle cx="12" cy="12" r="10" />
                                            <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                                        </svg>
                                    </div>
                                    <span className="fup-decoration-label">None</span>
                                </div>
                                {decorations.map(d => (
                                    <div
                                        key={d.asset}
                                        className={`fup-decoration-item ${manualAvatarDecoration === d.asset ? "fup-decoration-item--selected" : ""}`}
                                        onClick={() => {
                                            const newval = manualAvatarDecoration === d.asset ? "" : d.asset;
                                            setManualAvatarDecoration(newval);
                                            setManualDecorationAsset(newval);
                                        }}
                                    >
                                        <div className="fup-decoration-preview">
                                            <img
                                                src={collectiblePreviewUrl(d.skuId, d.animated)}
                                                alt={d.name || d.asset}
                                                className="fup-decoration-img"
                                                onError={e => {
                                                    (e.target as HTMLImageElement).style.display = "none";
                                                }}
                                            />
                                        </div>
                                        <span className="fup-decoration-label">{d.name || d.asset.slice(0, 8)}</span>
                                    </div>
                                ))}
                            </div>
                            <Field label="Custom decoration asset ID" value={manualDecorationAsset} placeholder="1144307957425778779" onChange={v => { setManualDecorationAsset(v); setManualAvatarDecoration(v); }} />
                        </Collapsible>

                        <div className="fup-divider" />

                        <Collapsible label="Nameplate" count={nameplatesLoaded ? nameplates.filter(n => n.asset).length : undefined} open={nameplateOpen} onToggle={() => setNameplateOpen(!nameplateOpen)}>
                            {!nameplatesLoaded ? (
                                <div className="fup-hint">Loading nameplates…</div>
                            ) : (
                                <div className="fup-decoration-grid">
                                    <div
                                        className={`fup-decoration-item ${!manualNameplateAsset ? "fup-decoration-item--selected" : ""}`}
                                        onClick={() => { setManualNameplateAsset(""); setManualNameplateSkuId(""); }}
                                    >
                                        <div className="fup-decoration-preview">
                                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                                <circle cx="12" cy="12" r="10" />
                                                <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                                            </svg>
                                        </div>
                                        <span className="fup-decoration-label">None</span>
                                    </div>
                                    {nameplates.filter(n => n.asset).map(n => (
                                        <div
                                            key={n.src}
                                            className={`fup-decoration-item ${manualNameplateAsset === n.asset ? "fup-decoration-item--selected" : ""}`}
                                            onClick={() => {
                                                const newval = manualNameplateAsset === n.asset ? "" : n.asset;
                                                setManualNameplateAsset(newval);
                                                setManualNameplateSkuId(newval ? n.skuId : "");
                                                setManualNameplatePalette(newval ? n.palette : "");
                                                setManualNameplateLabel(newval ? n.label : "");
                                            }}
                                        >
                                            <div className="fup-decoration-preview" style={{ height: 40, borderRadius: 6 }}>
                                                <img
                                                    src={n.src}
                                                    alt={n.name}
                                                    className="fup-decoration-img"
                                                    style={{ objectFit: "cover" }}
                                                    onError={e => {
                                                        (e.target as HTMLImageElement).style.display = "none";
                                                    }}
                                                />
                                            </div>
                                            <span className="fup-decoration-label">{n.name}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <Field label="Nameplate asset ID" value={manualNameplateAsset} placeholder="e.g. a_abc123" onChange={setManualNameplateAsset} />
                            <Field label="SKU ID" value={manualNameplateSkuId} placeholder="Same as asset ID if unsure" onChange={setManualNameplateSkuId} />
                            <div className="fup-field">
                                <SectionLabel>Palette</SectionLabel>
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                    <button
                                        className={`fup-badge ${!manualNameplatePalette ? "fup-badge--on" : ""}`}
                                        onClick={() => setManualNameplatePalette("")}
                                    >None</button>
                                    {NAMEPLATE_PALETTES.map(p => (
                                        <button
                                            key={p}
                                            className={`fup-badge ${manualNameplatePalette === p ? "fup-badge--on" : ""}`}
                                            onClick={() => setManualNameplatePalette(p)}
                                        >{p}</button>
                                    ))}
                                </div>
                            </div>
                            <Field label="Label (optional)" value={manualNameplateLabel} placeholder="Display name" onChange={setManualNameplateLabel} />
                        </Collapsible>

                        <div className="fup-divider" />

                        <Collapsible label="Profile frame" count={frames.length} open={frameOpen} onToggle={() => setFrameOpen(!frameOpen)}>
                            <div className="fup-effect-grid">
                                <div
                                    className={`fup-effect-item ${!manualProfileFrameSkuId ? "fup-effect-item--selected" : ""}`}
                                    onClick={() => setManualProfileFrameSkuId("")}
                                >
                                    <div className="fup-effect-preview">
                                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                            <circle cx="12" cy="12" r="10" />
                                            <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                                        </svg>
                                    </div>
                                    <span className="fup-effect-label">None</span>
                                </div>
                                {frames.map(frame => (
                                    <div
                                        key={frame.skuId}
                                        className={`fup-effect-item ${manualProfileFrameSkuId === frame.skuId ? "fup-effect-item--selected" : ""}`}
                                        onClick={() => setManualProfileFrameSkuId(manualProfileFrameSkuId === frame.skuId ? "" : frame.skuId)}
                                    >
                                        <div className="fup-effect-preview">
                                            <NativeProfileFramePreview frame={frame.config} />
                                        </div>
                                        <span className="fup-effect-label">{frame.name}</span>
                                    </div>
                                ))}
                            </div>
                        </Collapsible>

                        <div className="fup-divider" />

                        <Collapsible label="Profile effect" count={effects.length} open={effectOpen} onToggle={() => setEffectOpen(!effectOpen)}>
                            <div className="fup-effect-grid">
                                <div
                                    className={`fup-effect-item ${!manualProfileEffectId ? "fup-effect-item--selected" : ""}`}
                                    onClick={() => { setManualProfileEffectId(""); setManualProfileEffectAsset(""); }}
                                >
                                    <div className="fup-effect-preview">
                                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                            <circle cx="12" cy="12" r="10" />
                                            <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                                        </svg>
                                    </div>
                                    <span className="fup-effect-label">None</span>
                                </div>
                                {effects.map(e => (
                                    <div
                                        key={e.skuId}
                                        className={`fup-effect-item ${manualProfileEffectId === e.skuId ? "fup-effect-item--selected" : ""}`}
                                        onClick={() => {
                                            const newval = manualProfileEffectId === e.skuId ? "" : e.skuId;
                                            setManualProfileEffectId(newval);
                                            setManualProfileEffectAsset(newval);
                                        }}
                                    >
                                        <div className="fup-effect-preview">
                                            <img
                                                src={e.config.thumbnailPreviewSrc}
                                                alt={e.config.title || e.skuId}
                                                className="fup-effect-img"
                                                onError={ev => {
                                                    (ev.target as HTMLImageElement).style.display = "none";
                                                }}
                                            />
                                        </div>
                                        <span className="fup-effect-label">{e.config.title || e.skuId.slice(0, 8)}</span>
                                    </div>
                                ))}
                            </div>
                            <Field label="Custom effect SKU ID" value={manualProfileEffectAsset} placeholder="e.g. 1234567890" onChange={v => { setManualProfileEffectAsset(v); setManualProfileEffectId(v); }} />
                        </Collapsible>

                        <SectionLabel>Custom badges</SectionLabel>
                        <div className="fup-badges" style={{ marginBottom: 14 }}>
                            {[
                                { id: "quest", label: "Completed a quest", icon: "https://cdn.discordapp.com/badge-icons/7d9ae358c8c5e118768335dbe68b4fb8.png" },
                                { id: "orbs", label: "Orbs — Apprentice", icon: "https://cdn.discordapp.com/badge-icons/83d8a1eb09a8d64e59233eec5d4d5c2d.png" },
                                { id: "oldname", label: "Old username", icon: "https://cdn.discordapp.com/badge-icons/6de6d34650760ba5551a79732e98ed60.png" },
                            ].map(b => (
                                <BadgeBtn key={b.id} label={b.label} icon={b.icon} active={manualCustomBadgeIds.includes(b.id)} onClick={() => setManualCustomBadgeIds(
                                    manualCustomBadgeIds.includes(b.id) ? manualCustomBadgeIds.filter(x => x !== b.id) : [...manualCustomBadgeIds, b.id]
                                )} />
                            ))}
                        </div>
                        {manualCustomBadgeIds.includes("oldname") && (
                            <Field label="Old username" value={manualOldName} placeholder="OldUser#0000" onChange={setManualOldName} />
                        )}

                        <div className="fup-divider" />

                        <Field label="Creation date" value={manualCreatedAt} placeholder="2010-06-29" type="date" onChange={setManualCreatedAt} />

                        <SectionLabel>Bot</SectionLabel>
                        <FormSwitch value={manualBot} onChange={setManualBot} description="Show the profile as a bot user." title="Bot" />

                        <div className="fup-divider" />

                        <SectionLabel>Badge flags (bitfield)</SectionLabel>
                        <input className="fup-input" type="number" value={String(manualFlags)} onChange={e => setManualFlags(Number(e.target.value) || 0)} placeholder="0" />

                        <SectionLabel>Nitro type (0-3)</SectionLabel>
                        <input className="fup-input" type="number" value={manualPremiumType} onChange={e => setManualPremiumType(e.target.value)} placeholder="0" min="0" max="3" />

                        <Field label="Email (local display only)" value={manualEmail} placeholder="user@example.com" onChange={setManualEmail} />
                        <Field label="Phone (local display only)" value={manualPhone} placeholder="+1 234 567 890" onChange={setManualPhone} />

                        <button className="fup-btn fup-btn-primary" style={{ marginTop: 8, width: "100%", justifyContent: "center" }} onClick={applyManual}>Apply manual profile</button>
                    </>
                )}

                {target && (
                    <Flex style={{ alignItems: "center", gap: 12 }} className={Margins.bottom16}>
                        <img
                            src={mode === "manual" && manualAvatarDataUrl ? manualAvatarDataUrl : IconUtils.getUserAvatarURL(target.user, true, 64)}
                            alt="" width={48} height={48} style={{ borderRadius: "50%" }}
                        />
                        <div>
                            <Text variant="text-md/semibold">{target.user.globalName ?? target.user.username}</Text>
                            <Text variant="text-sm/normal" style={{ opacity: 0.7 }}>@{target.user.username} · {target.id}</Text>
                        </div>
                    </Flex>
                )}

                <div className="fup-divider" />

                <FormSwitch value={enabled} onChange={toggle} description="Enable the visual spoof. The user area button toggles the same setting." title="Spoof active" />
                <FormSwitch value={fakeMessages} onChange={v => { settings.store.fakeMessages = v; setFakeMessages(v); }} description="When you send a message, post a local fake one as the target instead of really sending it." title="Fake outgoing messages" />
                <FormSwitch value={sendRealToo} onChange={v => { settings.store.sendRealToo = v; setSendRealToo(v); }} description="Also send the real message in addition to the local fake." disabled={!fakeMessages} title="Send real message too" />
                <FormSwitch value={spoofBadges} onChange={v => { settings.store.spoofBadges = v; setSpoofBadges(v); }} description="Mirror the target's badges onto your client-side profile." title="Spoof badges" />
                <FormSwitch value={spoofActivities} onChange={v => { settings.store.spoofActivities = v; setSpoofActivities(v); }} description="Mirror the target's connected accounts and game collection." title="Spoof activities and connections" />
                <FormSwitch value={spoofStatus} onChange={v => { settings.store.spoofStatus = v; setSpoofStatus(v); }} description="Show the manual profile's fake custom status (text + emoji) locally." title="Spoof fake status" />
                <FormSwitch value={spoofAvatarDecoration} onChange={v => { settings.store.spoofAvatarDecoration = v; setSpoofAvatarDecoration(v); }} description="Mirror the chosen avatar decoration onto your client-side profile." title="Spoof avatar decoration" />
                <FormSwitch value={spoofNameplate} onChange={v => { settings.store.spoofNameplate = v; setSpoofNameplate(v); }} description="Mirror the chosen nameplate onto your client-side profile." title="Spoof nameplate" />
                <FormSwitch value={spoofProfileEffect} onChange={v => { settings.store.spoofProfileEffect = v; setSpoofProfileEffect(v); }} description="Mirror the chosen profile effect onto your client-side profile." title="Spoof profile effect" />
                <FormSwitch value={spoofProfileFrame} onChange={v => { settings.store.spoofProfileFrame = v; setSpoofProfileFrame(v); }} description="Mirror the chosen profile frame onto your client-side profile." hideBorder title="Spoof profile frame" />
            </ModalContent>
            <ModalFooter className="fup-footer">
                <button className="fup-btn fup-btn-danger" onClick={clear} disabled={!target}>Clear</button>
                <button className="fup-btn fup-btn-ghost" onClick={modalProps.onClose}>Close</button>
            </ModalFooter>
        </ModalRoot>
    );
}
