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
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Text } from "@components/Text";
import { getRealAccountId } from "@plugins/_api/badges/userBadgeAuth";
import { decode3y3ThemeColors, parseLocalThemeColors } from "@plugins/_api/cosmetics/cosmeticsModel";
import { buildNsTag, resolveNameColors } from "@testcordplugins/NameStyleChanger";
import { Devs } from "@utils/constants";
import { copyWithToast, fetchUserProfile } from "@utils/discord";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { useAwaiter } from "@utils/react";
import definePlugin, { OptionType } from "@utils/types";
import { User } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import { AuthenticationStore, ColorPicker, React, UserProfileStore, UserStore, useState, useStateFromStores } from "@webpack/common";

interface CachedDecodedThemeColors {
    decodedBio: string;
    themeColors: [number, number] | undefined;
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

function encode(primary: number, accent: number): string {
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
}).withPrivateSettings<{ testcordThemeColors?: Record<string, [number, number]>; }>();

const PALETTE_SETTINGS = ["testcordThemeColors"] as const;

// I can't be bothered to figure out the semantics of this component. The
// functions surely get some event argument sent to them and they likely aren't
// all required. If anyone who wants to use this component stumbles across this
// code, you'll have to do the research yourself.
interface ProfileModalProps {
    user: User;
    pendingThemeColors: [number, number];
    onAvatarChange: () => void;
    onBannerChange: () => void;
    canUsePremiumCustomization: boolean;
    hideExampleButton: boolean;
    hideFakeActivity: boolean;
    isTryItOut: boolean;
}

const ProfileModal = findComponentByCodeLazy<ProfileModalProps>("isTryItOut:", "pendingThemeColors:", "pendingAvatarDecoration:", "EDIT_PROFILE_BANNER");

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
    const existingColors = savedColors ?? decode3y3ThemeColors(UserProfileStore.getUserProfile(ownerId)?.bio) ?? [0, 0];
    const [color1, setColor1] = useState(existingColors[0]);
    const [color2, setColor2] = useState(existingColors[1]);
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
                    <li>&mdash; use the color pickers below to choose your colors</li>
                    <li>&mdash; click the "Copy 3y3" button</li>
                    <li>&mdash; paste the invisible text anywhere in your bio</li>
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
                            const colorString = encode(color1, color2);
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
        {
            find: "}getPreviewThemeColors(",
            replacement: [
                {
                    match: /(}getPreviewThemeColors\(.+?)this\.themeColors/,
                    replace: "$1$self.colorDecodeHook(this)"
                },
                {
                    match: /canEditThemes\(\){/,
                    replace: "$&return true;"
                }
            ],
        }
    ],

    colorDecodeHook(profile: any) {
        if (settings.store.nitroFirst && profile?.themeColors != null) {
            return profile?.themeColors;
        }

        if (profile?.bio != null) {
            const cached = decodedThemeColorsCache.get(profile.userId);
            if (cached != null && cached.decodedBio === profile.bio) {
                return cached.themeColors ?? profile?.themeColors;
            }

            const decodedThemeColors = decode3y3ThemeColors(profile.bio);
            if (decodedThemeColorsCache.has(profile.userId)) {
                decodedThemeColorsCache.delete(profile.userId);
            } else if (decodedThemeColorsCache.size >= 500) {
                const oldest = decodedThemeColorsCache.keys().next().value;
                if (oldest !== undefined) decodedThemeColorsCache.delete(oldest);
            }
            decodedThemeColorsCache.set(profile.userId, { decodedBio: profile.bio, themeColors: decodedThemeColors });

            if (decodedThemeColors != null) {
                return decodedThemeColors;
            }
        }

        return profile?.themeColors;
    },

    stop() {
        decodedThemeColorsCache.clear();
    }
});
