/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { Flex } from "@components/Flex";
import { Paragraph } from "@components/Paragraph";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { PluginNative } from "@utils/types";
import { findComponentByCodeLazy } from "@webpack";
import { Alerts, Button, FluxDispatcher, Toasts, UserProfileStore, UserStore } from "@webpack/common";
const native = VencordNative.pluginHelpers.Identity as PluginNative<typeof import("./native")>;

const CustomizationSection = findComponentByCodeLazy(".DESCRIPTION", "hasBackground:");

async function SetNewData() {
    const PersonData = JSON.parse(await native.RequestRandomUser());
    if (!PersonData || PersonData.error || !PersonData.name) {
        Toasts.show({ message: PersonData?.error || "Failed to fetch random identity.", id: Toasts.genId(), type: Toasts.Type.FAILURE });
        return;
    }

    const pfpBase64 = PersonData.picture?.large
        ? JSON.parse(await native.ToBase64ImageUrl({ imgUrl: PersonData.picture.large })).data ?? null
        : null;

    // holy moly
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_AVATAR", avatar: pfpBase64 });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_GLOBAL_NAME", globalName: `${PersonData.name.first} ${PersonData.name.last}` });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_PRONOUNS", pronouns: `${PersonData.gender === "male" ? "he/him" : PersonData.gender === "female" ? "she/her" : ""}` });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_BANNER", banner: null });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_ACCENT_COLOR", color: null });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_THEME_COLORS", themeColors: [null, null] });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_BIO", bio: `Hello! I am ${PersonData.name.first} ${PersonData.name.last}` });
}

async function SaveData() {
    const currentUser = UserStore.getCurrentUser();
    if (!currentUser?.id) {
        Toasts.show({ message: "Current user is not available.", id: Toasts.genId(), type: Toasts.Type.FAILURE });
        return;
    }

    const userData = UserProfileStore.getUserProfile(currentUser.id);
    if (!userData) {
        Toasts.show({ message: "User profile is not loaded yet. Open your profile first and try again.", id: Toasts.genId(), type: Toasts.Type.FAILURE });
        return;
    }

    // the getUserProfile function doesn't return all the information we need, so we append the standard user object data to the end
    const extraUserObject: any = { extraUserObject: currentUser };

    const pfp = currentUser.avatar
        ? JSON.parse(await native.ToBase64ImageUrl({ imgUrl: `https://cdn.discordapp.com/avatars/${userData.userId}/${currentUser.avatar}.webp?size=4096` })).data ?? null
        : null;
    const banner = userData.banner
        ? JSON.parse(await native.ToBase64ImageUrl({ imgUrl: `https://cdn.discordapp.com/banners/${userData.userId}/${userData.banner}.webp?size=4096` })).data ?? null
        : null;

    const fetchedBase64Data = {
        pfpBase64: pfp,
        bannerBase64: banner
    };

    await DataStore.set("identity-saved-base", JSON.stringify({ ...userData, ...extraUserObject, fetchedBase64Data }));
}

async function LoadData() {
    const userDataMaybeNull = await DataStore.get("identity-saved-base");
    if (!userDataMaybeNull) {
        Toasts.show({ message: "No saved base! Save one first.", id: Toasts.genId(), type: Toasts.Type.FAILURE });
        return;
    }

    const userData = JSON.parse(userDataMaybeNull);

    console.log(userData);

    const { pfpBase64, bannerBase64 } = userData.fetchedBase64Data;

    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_AVATAR", avatar: pfpBase64 });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_GLOBAL_NAME", globalName: userData.extraUserObject.globalName });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_PRONOUNS", pronouns: userData.pronouns });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_BANNER", banner: bannerBase64 });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_ACCENT_COLOR", color: userData.accentColor });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_THEME_COLORS", themeColors: userData.themeColors });
    FluxDispatcher.dispatch({ type: "USER_SETTINGS_ACCOUNT_SET_PENDING_BIO", bio: userData.bio });
}

function ResetCard() {
    return (
        <CustomizationSection
            title={"Identity"}
            hasBackground={true}
            hideDivider={false}
        >
            <Flex>
                <Button
                    onClick={() => {
                        Alerts.show({
                            title: "Hold on!",
                            body: <div>
                                <Paragraph>
                                    Saving your base profile will allow you to have a backup of your actual profile
                                </Paragraph>
                                <Paragraph>
                                    If you save, it will overwrite your previous data.
                                </Paragraph>
                            </div>,
                            confirmText: "Save Anyway",
                            cancelText: "Cancel",
                            onConfirm: SaveData
                        });
                    }}
                    size={Button.Sizes.MEDIUM}
                >
                    Save Base
                </Button>
                <Button
                    onClick={() => {
                        Alerts.show({
                            title: "Hold on!",
                            body: <div>
                                <Paragraph>
                                    Loading your base profile will restore your actual profile settings
                                </Paragraph>
                                <Paragraph>
                                    If you load, it will overwrite your current profile configuration.
                                </Paragraph>
                            </div>,
                            confirmText: "Load Anyway",
                            cancelText: "Cancel",
                            onConfirm: LoadData
                        });
                    }}
                    size={Button.Sizes.MEDIUM}
                >
                    Load Base
                </Button>
                <Button
                    onClick={SetNewData}
                    size={Button.Sizes.MEDIUM}
                >
                    Randomise
                </Button>
            </Flex>
        </CustomizationSection>
    );
}

export default definePlugin({
    id: "Identity",
    name: "Identity",
    description: "Allows you to edit your profile to a random fake person with the click of a button",
    tags: ["Utility", "Privacy"],
    authors: [TestcordDevs.x2b],
    ResetCard: ResetCard,
    patches: [
        {
            find: "DefaultCustomizationSections",
            replacement: {
                match: /"decoration"\),/,
                replace: "$&$self.ResetCard(),"
            }
        },
    ]
});
