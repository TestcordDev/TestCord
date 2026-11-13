/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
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

import { Link } from "@components/Link";
import { TestcordDevs } from "@utils/constants";
import { localStorage } from "@utils/localStorage";
import { closeAllModals, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { Button, FluxDispatcher, Forms, React, showToast, Toasts } from "@webpack/common";

import AppIconModal from "./AppIconModal";

interface AppIcon {
    id: string;
    iconSource: string;
    name: string;
    isPremium: boolean;
}

interface AppIconData {
    UZ: AppIcon[];
    QA: Record<string, AppIcon>;
}

const AppIconData = findByPropsLazy("UZ", "QA") as AppIconData;

const AppIconStore = findByPropsLazy("getCurrentDesktopIcon");
const EditorFooterClasses = findByPropsLazy("editorFooter");

function loadStoredAppIcons(): AppIcon[] {
    try {
        const parsed = JSON.parse(localStorage.getItem("vc_app_icons") || "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function removeAppIcon() {
    const current_icon = AppIconStore.getCurrentDesktopIcon();
    let icons = loadStoredAppIcons();
    const index = icons.findIndex(icon => current_icon === icon.id);
    if (index !== -1) {
        icons = icons.filter(icon => icon.id !== current_icon);
        delete AppIconData.QA[current_icon];
        const uzIndex = AppIconData.UZ.findIndex(icon => current_icon === icon?.id);
        if (uzIndex !== -1) {
            AppIconData.UZ.splice(uzIndex, 1);
        }
        localStorage.setItem("vc_app_icons", JSON.stringify(icons));
        const fallbackId = AppIconData.UZ[0]?.id ?? "AppIcon";
        showToast("Icon successfully deleted!", Toasts.Type.SUCCESS);
        FluxDispatcher.dispatch({
            type: "APP_ICON_UPDATED",
            id: fallbackId
        });
    } else {
        showToast("Cannot delete native App Icons!", Toasts.Type.FAILURE);
        return;
    }

}

export default definePlugin({
    id: "CustomAppIcons",
    name: "CustomAppIcons",
    description: "Add/upload your own custom (In-)App Icon(s).",
    tags: ["Customisation", "Appearance"],
    authors: [TestcordDevs.x2b, TestcordDevs.nnenaza],
    patches: [
        {
            find: /\i\.\i\.APP_ICON_UPSELL/,
            replacement: [
                {
                    match: /\w+\.jsx\)\(\w+,{markAsDismissed:\w+,isCoachmark:\w+}\)/,
                    replace(str) {
                        return str + ",$self.addButtons()";
                    }
                }
            ]
        }
    ],

    start() {
        const appIcons = loadStoredAppIcons();
        for (const icon of appIcons) {
            if (!icon?.id) continue;
            if (!AppIconData.QA[icon.id]) {
                AppIconData.UZ.push(icon);
            }
            AppIconData.QA[icon.id] = icon;
        }
    },
    stop() {
        const appIcons = loadStoredAppIcons();
        if (!appIcons.length) return;
        const currentIcon = AppIconStore?.getCurrentDesktopIcon?.();
        let removedCurrent = false;
        for (const icon of appIcons) {
            if (!icon?.id) continue;
            if (icon.id === currentIcon) removedCurrent = true;
            delete AppIconData.QA[icon.id];
            const idx = AppIconData.UZ?.findIndex?.(i => i?.id === icon.id) ?? -1;
            if (idx !== -1) AppIconData.UZ.splice(idx, 1);
        }
        if (removedCurrent && AppIconData.UZ?.[0]?.id) {
            FluxDispatcher.dispatch({
                type: "APP_ICON_UPDATED",
                id: AppIconData.UZ[0].id
            });
        }
    },
    addButtons() {

        const { editorFooter } = EditorFooterClasses;
        return (
            <>
                <Button color={Button.Colors.BRAND} size={Button.Sizes.MEDIUM} className={editorFooter} onClick={() => {
                    openModal(props => <AppIconModal {...props as any} />);
                }}>
                    Add Custom App Icon
                </Button>
                <Button color={Button.Colors.RED} size={Button.Sizes.MEDIUM} className={editorFooter} onClick={removeAppIcon}>
                    Remove Custom selected App Icon
                </Button>
            </>
        );
    },

    settingsAboutComponent: () => {
        return (
            <>
                <Forms.FormTitle>
                    <Forms.FormTitle>How to use?</Forms.FormTitle>
                </Forms.FormTitle>
                <Forms.FormText>
                    <Forms.FormText>Go to <Link href="/settings/appearance" onClick={e => { e.preventDefault(); closeAllModals(); FluxDispatcher.dispatch({ type: "USER_SETTINGS_MODAL_SET_SECTION", section: "Appearance" }); }}>Appearance Settings</Link> tab.</Forms.FormText>
                    <Forms.FormText>Scroll down to "In-app Icons" and click on "Preview App Icon".</Forms.FormText>
                    <Forms.FormText>And upload your own custom icon!</Forms.FormText>
                    <Forms.FormText>You can only use links when you are uploading your Custom Icon.</Forms.FormText>
                </Forms.FormText>
            </>
        );
    }
});
