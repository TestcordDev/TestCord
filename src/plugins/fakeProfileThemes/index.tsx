/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

// This plugin is a port from Alyxia's Vendetta plugin
import "./styles.css";

import { definePluginSettings, Settings, useSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Divider } from "@components/Divider";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { Text } from "@components/Text";
import { getRealAccountId } from "@plugins/_api/badges/userBadgeAuth";
import { decode3y3ThemeColors, parseLocalThemeColors } from "@plugins/_api/cosmetics/cosmeticsModel";
import { buildNsTag, resolveNameColors } from "@testcordplugins/NameStyleChanger";
import { Devs } from "@utils/constants";
import { copyWithToast, fetchUserProfile } from "@utils/discord";
import { classes } from "@utils/misc";
import { useAwaiter } from "@utils/react";
import definePlugin, { OptionType } from "@utils/types";
import { User } from "@vencord/discord-types";
import { findByPropsLazy, findComponentByCodeLazy, findStoreLazy } from "@webpack";
import { AuthenticationStore, ColorPicker, React, UserProfileStore, UserStore, useState, useStateFromStores } from "@webpack/common";
import type { ComponentType, PropsWithChildren } from "react";

type ThemeColors = [primary: number, accent: number];

interface CachedDecodedThemeColors {
    decodedBio: string;
    themeColors: ThemeColors | null;
}

const decodedThemeColorsCache = new Map<string, CachedDecodedThemeColors>();

function appendNameStyleTag(message: string): string {
    try {
        const nsSettings = (Settings as any).plugins?.NameStyleChanger;
        if (!nsSettings?.enabled) return message;

        return message + buildNsTag({
            font: nsSettings.font,
            effect: nsSettings.effect,
            colors: nsSettings.customColors
                ? resolveNameColors(nsSettings.color1, nsSettings.color2)
                : null
        });
    } catch {
        return message;
    }
}

function encode([primary, accent]: ThemeColors): string {
    const message = appendNameStyleTag(
        `[#${(primary & 0xffffff).toString(16).padStart(6, "0")},#${(accent & 0xffffff).toString(16).padStart(6, "0")}]`
    );
    const padding = "";
    const encoded = Array.from(message)
        .map(x => x.codePointAt(0))
        .filter(x => x! >= 0x20 && x! <= 0x7f)
        .map(x => String.fromCodePoint(x! + 0xe0000))
        .join("");

    return (padding || "") + " " + encoded;
}

const settings = definePluginSettings({
    nitroFirst: {
        description: "Default color source if both are present",
        type: OptionType.SELECT,
        options: [
            { label: "Nitro colors", value: true, default: true },
            { label: "Fake colors", value: false },
        ]
    }
}).withPrivateSettings<{ testcordThemeColors?: Record<string, ThemeColors>; }>();

const PALETTE_SETTINGS = ["testcordThemeColors"] as const;

// I can't be bothered to figure out the semantics of this component. The
// functions surely get some event argument sent to them and they likely aren't
// all required. If anyone who wants to use this component stumbles across this
// code, you'll have to do the research yourself.
interface ProfileModalProps {
    user: User;
    pendingThemeColors: ThemeColors;
    onAvatarChange: () => void;
    onBannerChange: () => void;
    canUsePremiumCustomization: boolean;
    hideExampleButton: boolean;
    hideFakeActivity: boolean;
    isTryItOut: boolean;
}

const UserProfileSettingsStore = findStoreLazy("UserProfileSettingsStore");
const PremiumUtils = findByPropsLazy("canUsePremiumProfileCustomization");
const ProfileModal = findComponentByCodeLazy<ProfileModalProps>("isTryItOut:", "pendingThemeColors:", "pendingAvatarDecoration:", "EDIT_PROFILE_BANNER");

function getDecodedThemeColors(profile: any): ThemeColors | null {
    if (profile?.bio == null) {
        return null;
    }

    const cached = decodedThemeColorsCache.get(profile.userId);
    if (cached != null && cached.decodedBio === profile.bio) {
        return cached.themeColors;
    }

    const themeColors = decode3y3ThemeColors(profile.bio) ?? null;
    if (decodedThemeColorsCache.has(profile.userId)) {
        decodedThemeColorsCache.delete(profile.userId);
    } else if (decodedThemeColorsCache.size >= 500) {
        const oldest = decodedThemeColorsCache.keys().next().value;
        if (oldest !== undefined) decodedThemeColorsCache.delete(oldest);
    }
    decodedThemeColorsCache.set(profile.userId, { decodedBio: profile.bio, themeColors });

    return themeColors;
}

interface ThemeColorTileProps {
    primaryColor: number;
    secondaryColor: number;
}

// Wraps Discord's two-color tile to add a copy button that uses the exact colors it displays
function ThemeColorPickerWithCopyButton({ Picker, ...tileProps }: { Picker: ComponentType<ThemeColorTileProps>; } & ThemeColorTileProps) {
    return (
        <>
            <Picker {...tileProps} />
            {/* Only the button is guarded, so an error in it never removes Discord's own picker */}
            <ErrorBoundary noop>
                {/* The section is a grid, so order places the button after all other children */}
                <div style={{ gridColumn: "1 / -1", order: 1 }}>
                    <Button
                        variant="secondary"
                        size="small"
                        onClick={() => copyWithToast(encode([tileProps.primaryColor, tileProps.secondaryColor]), "Copied 3y3 to clipboard!")}
                    >
                        Copy 3y3
                    </Button>
                </div>
            </ErrorBoundary>
        </>
    );
}

let ProfileEditorSection: ComponentType<PropsWithChildren<{ heading: string; disabled?: boolean; }>> = () => null;
let ThemeColorPicker: ComponentType<{ user: User; guildId?: string; disabled?: boolean; }> = () => null;

interface EditingPanelProps {
    user?: User;
    selectedGuildId?: string | null;
    isLoading?: boolean;
    isEditingDisabled?: boolean;
}

function FakeProfileThemeSection(props?: EditingPanelProps) {
    const user = props?.user;
    if (user == null || props?.selectedGuildId != null || PremiumUtils.canUsePremiumProfileCustomization(user)) {
        return null;
    }

    const disabled = props?.isLoading || props?.isEditingDisabled;

    return (
        <ProfileEditorSection heading="Fake Profile Theme" disabled={disabled}>
            <ThemeColorPicker user={user} disabled={disabled} />
        </ProfileEditorSection>
    );
}

function SettingsAboutComponentWrapper() {
    const ownerId = useStateFromStores([AuthenticationStore, UserStore], getRealAccountId);
    const [, , userProfileLoading] = useAwaiter(async () => ownerId ? fetchUserProfile(ownerId) : undefined, {
        fallbackValue: undefined,
        deps: [ownerId],
    });

    return !userProfileLoading && ownerId ? <SettingsAboutComponent key={ownerId} ownerId={ownerId} /> : null;
}

function SettingsAboutComponent({ ownerId }: { ownerId: string; }) {
    const { enableExperimentalTestcordApi } = useSettings(["enableExperimentalTestcordApi"]);
    const { testcordThemeColors } = settings.use(PALETTE_SETTINGS);
    const savedColors = parseLocalThemeColors(testcordThemeColors?.[ownerId]);
    const [existingPrimary, existingAccent] = savedColors ?? decode3y3ThemeColors(UserProfileStore.getUserProfile(ownerId)?.bio) ?? [0, 0];
    const [color1, setColor1] = useState(existingPrimary);
    const [color2, setColor2] = useState(existingAccent);
    const isCurrentPalette = savedColors?.[0] === color1 && savedColors[1] === color2;

    return (
        <section>
            <Heading className={Margins.bottom8}>Usage</Heading>
            <Paragraph>
                After enabling this plugin, you will see custom colors in
                the profiles of other people using compatible plugins.{" "}
            </Paragraph>
            <Text size="sm" className={Margins.top8}>
                <strong>To set your own profile theme colors:</strong>
                <ul>
                    <li>&mdash; Use the color pickers below to choose your colors</li>
                    <li>&mdash; Click the "Copy 3y3" button</li>
                    <li>&mdash; Paste the invisible text anywhere in your bio</li>
                </ul>
                <Divider
                    className={classes(Margins.top8, Margins.bottom8)}
                />
                <Heading className={Margins.bottom8}>Color pickers</Heading>
                <Flex gap="1em">
                    <ColorPicker
                        color={color1}
                        label={
                            <Paragraph
                                size="xs"
                                style={{ marginTop: "4px" }}
                            >
                                Primary
                            </Paragraph>
                        }
                        onChange={(color: number) => {
                            setColor1(color);
                        }}
                    />
                    <ColorPicker
                        color={color2}
                        label={
                            <Paragraph
                                size="xs"
                                style={{ marginTop: "4px" }}
                            >
                                Accent
                            </Paragraph>
                        }
                        onChange={(color: number) => {
                            setColor2(color);
                        }}
                    />
                    <Button
                        onClick={() => {
                            const colorString = encode([color1, color2]);
                            copyWithToast(colorString);
                        }}
                        variant="secondary"
                        style={{ marginBottom: "auto" }}
                    >
                        Copy 3y3
                    </Button>
                </Flex>
                {enableExperimentalTestcordApi ? (
                    <>
                        <Paragraph className={Margins.top8}>
                            Use these colors in Testcord Cosmetics without editing your Discord bio. Nothing is published until you click Share Cosmetics there.
                        </Paragraph>
                        <Flex gap="1em" className={Margins.top8}>
                            <Button
                                variant="secondary"
                                disabled={isCurrentPalette}
                                onClick={() => {
                                    settings.store.testcordThemeColors = { ...settings.plain.testcordThemeColors, [ownerId]: [color1, color2] };
                                }}
                            >
                                {isCurrentPalette ? "Saved for Testcord Cosmetics" : "Use in Testcord Cosmetics"}
                            </Button>
                            {savedColors && (
                                <Button
                                    variant="secondary"
                                    onClick={() => {
                                        const palettes = { ...settings.plain.testcordThemeColors };
                                        delete palettes[ownerId];
                                        settings.store.testcordThemeColors = palettes;
                                    }}
                                >
                                    Clear local Testcord palette
                                </Button>
                            )}
                        </Flex>
                    </>
                ) : (
                    <Paragraph className={Margins.top8}>
                        Enable Experimental Testcord API Changes in Testcord settings to share these colors without editing your bio.
                    </Paragraph>
                )}
                <Divider
                    className={classes(Margins.top8, Margins.bottom8)}
                />
                <Heading className={Margins.bottom8}>Preview</Heading>
                <div className="vc-fpt-preview">
                    <ProfileModal
                        user={UserStore.getCurrentUser()}
                        pendingThemeColors={[color1, color2]}
                        onAvatarChange={() => { }}
                        onBannerChange={() => { }}
                        canUsePremiumCustomization={true}
                        hideExampleButton={true}
                        hideFakeActivity={true}
                        isTryItOut={true}
                    />
                </div>
            </Text>
        </section>);
}

export default definePlugin({
    id: "FakeProfileThemes",
    name: "FakeProfileThemes",
    description: "Allows profile theming by hiding the colors in your bio thanks to invisible 3y3 encoding",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.Alyxia, Devs.Remty],
    settings,
    settingsAboutComponent: SettingsAboutComponentWrapper,

    patches: [
        // Profile editor: Add button to copy fake profile theme colors
        {
            find: "UserProfileModalV2EditingPanel",
            replacement: [
                // Get the section wrapper
                {
                    match: /function (\i)\(\i\){let{heading:\i,description:\i,children:\i,/,
                    replace: "$self.ProfileEditorSection=$1;$&"
                },
                // Get Discord's theme color picker, which edits the pending theme colors the preview uses
                {
                    match: /function (\i)\(\i\){let{user:\i,guildId:\i,disabled:\i=!1}=\i,.{0,40}?{currentProfileThemeColors:/,
                    replace: "$self.ThemeColorPicker=$1;$&"
                },
                // Add a Fake Profile Theme section after Banner Color, which replaces Theme & Banner without Nitro
                {
                    match: /bannerErrorMessage:\i}\)\]}\):.{0,40}?\),/,
                    replace: "$&$self.FakeProfileThemeSection(arguments[0]),"
                },
                // Add a copy button to Discord's theme color tile, wherever it is rendered
                {
                    match: /(?<=\(0,\i\.jsx\)\()(\i),{(?=fieldA11yLabel:.{0,30}?#{intl::USER_SETTINGS_PROFILE_THEME})/,
                    replace: "$self.ThemeColorPickerWithCopyButton,{Picker:$1,"
                }
            ]
        },
        {
            find: "}getPreviewThemeColors(",
            replacement: [
                {
                    match: /(}getPreviewThemeColors\(.+?)this\.themeColors/,
                    replace: "$1$self.colorDecodeHook(this)"
                },
                // Only treat profiles with fake colors as themeable, otherwise Discord generates default colors for everyone
                {
                    match: /(?<=canEditThemes\(\){return )/,
                    replace: "$self.hasFakeThemeColors(this)||"
                }
            ],
        },
        // Picking fake colors without Nitro sets pending theme colors, which must not be sent when saving the profile
        {
            find: ".theme_colors=",
            replacement: {
                match: /void 0!==\i\.pendingThemeColors&&/,
                replace: "$&$self.shouldSaveThemeColors()&&"
            }
        },
        // Fake theme colors are never saved, so they shouldn't count as unsaved changes
        {
            find: "hasTryItOutChanges(){",
            replacement: [
                {
                    match: /(hasUnsavedChanges\(\){return Object\.values\(\i\)\.some\(\i=>)Object\.values\((\i)\)/,
                    replace: "$1Object.values($self.withoutFakeThemeColors($2))"
                },
                {
                    match: /Object\.values\((this\.getPendingChanges\(\i(?:\.\i)?\))\)/g,
                    replace: "Object.values($self.withoutFakeThemeColors($1))"
                }
            ]
        }
    ],

    set ProfileEditorSection(component: typeof ProfileEditorSection) {
        ProfileEditorSection = component;
    },

    set ThemeColorPicker(component: typeof ThemeColorPicker) {
        ThemeColorPicker = component;
    },

    ThemeColorPickerWithCopyButton,
    FakeProfileThemeSection: ErrorBoundary.wrap(FakeProfileThemeSection, { noop: true }),

    withoutFakeThemeColors(pendingChanges: Record<string, unknown>) {
        try {
            if (this.shouldSaveThemeColors()) {
                return pendingChanges;
            }

            return { ...pendingChanges, pendingThemeColors: undefined };
        } catch (e) {
            return pendingChanges;
        }
    },

    shouldSaveThemeColors() {
        try {
            return PremiumUtils.canUsePremiumProfileCustomization(UserStore.getCurrentUser());
        } catch (e) {
            return true;
        }
    },

    colorDecodeHook(profile: any) {
        try {
            if (settings.store.nitroFirst && profile?.themeColors != null) {
                return profile?.themeColors;
            }

            return getDecodedThemeColors(profile) ?? profile?.themeColors;
        } catch (e) {
            return profile?.themeColors;
        }
    },

    hasFakeThemeColors(profile: any) {
        try {
            if (getDecodedThemeColors(profile) != null) {
                return true;
            }

            // Let the profile editor preview the pending colors on our own profile.
            const isOwnProfile = profile?.userId === getRealAccountId();
            return isOwnProfile && UserProfileSettingsStore.getFormState() !== "CLOSED";
        } catch (e) {
            return false;
        }
    },

    stop() {
        decodedThemeColorsCache.clear();
    }
});
