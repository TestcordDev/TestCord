/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Link } from "@components/Link";
import { Paragraph } from "@components/Paragraph";
import { TestcordDevs } from "@utils/constants";
import { closeAllModals, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { SettingsRouter, showToast, Toasts, useStateFromStores } from "@webpack/common";

import AppIconModal from "./AppIconModal";
import {
    activateStore,
    deactivateStore,
    getCustomIcons,
    isCustomIcon,
    removeCustomIcon,
    useCustomIconsVersion
} from "./store";

const AppIconStore = findByPropsLazy("getCurrentDesktopIcon");

function CustomAppIconControls() {
    useCustomIconsVersion();
    const currentIcon = useStateFromStores([AppIconStore], () => AppIconStore.getCurrentDesktopIcon());
    const canRemove = isCustomIcon(currentIcon);

    function handleRemove() {
        if (!currentIcon || !removeCustomIcon(currentIcon)) {
            showToast("Select a custom app icon first to remove it.", Toasts.Type.FAILURE);
            return;
        }
        showToast("Icon successfully deleted!", Toasts.Type.SUCCESS);
    }

    return (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
            <Button
                variant="primary"
                size="small"
                onClick={() => openModal(props => <AppIconModal {...props} />)}
            >
                Add Custom App Icon
            </Button>
            <Button
                variant="dangerPrimary"
                size="small"
                disabled={!canRemove}
                onClick={handleRemove}
            >
                Remove Selected Custom Icon
            </Button>
        </div>
    );
}

const WrappedCustomAppIconControls = ErrorBoundary.wrap(CustomAppIconControls, { noop: true });

export default definePlugin({
    id: "CustomAppIcons",
    name: "CustomAppIcons",
    description: "Add/upload your own custom (In-)App Icon(s).",
    tags: ["Customisation", "Appearance"],
    authors: [TestcordDevs.x2b, TestcordDevs.nnenaza],
    patches: [
        {
            // Inject custom icons into Discord's desktop icon catalog
            find: "iconSource:",
            replacement: {
                match: /(function \i\(\)\{return\[\i\(\),)(?=\{id:\i\.\i\.BRAND_DARK)/,
                replace: "$1...$self.getCustomIcons(),"
            }
        },
        {
            // Allow custom icons to persist and render without Nitro
            find: "AppIconPersistedStoreState",
            replacement: {
                match: /(function \i\((\i)\)\{return)(?=\(0,\i\.\i\)\(\2\)&&!\(0,\i\.\i\)\(\i\.\i\.APP_ICON\)\})/,
                replace: "$1 $self.isCustomIcon($2)||"
            }
        },
        {
            // Re-render icon grid when custom icons change and mount Add/Remove controls below it
            find: /isEditor:\i,renderCTAButtons:\i,iconSize:\i/,
            replacement: [
                {
                    match: /(?<=;)(?=return\(0,\i\.jsx\)\(\i\.Fragment,\{children:\(0,\i\.\i\)\(\)\.filter)/,
                    replace: "$self.useCustomIconsVersion();"
                },
                {
                    match: /(\(0,\i\.jsx\)\(\i\.\i,\{direction:"horizontal",wrap:!0,gap:8,style:\{marginTop:16\},children:\(0,\i\.jsx\)\(\i,\{disabled:\i,size:\i\}\)\}\))/,
                    replace: "$1,$self.renderButtons()"
                }
            ]
        },
        {
            // Mount Add/Remove controls below the In-app Icons grid in Appearance Settings
            find: ".APPEARANCE_IN_APP_ICON,",
            replacement: {
                match: /\(0,(\i)\.jsx\)\(("div",\{\.\.\.\i,ref:\i,children:)(\(0,\1\.jsx\)\(\i\.\i,\{direction:"horizontal",wrap:!0,gap:8,children:\(0,\1\.jsx\)\(\i\.\i,\{disabled:\i,size:\i\.\i\.SIZE_48\}\)\}\))\}\)/,
                replace: "(0,$1.jsxs)($2[$3,$self.renderButtons()]})"
            }
        }
    ],

    getCustomIcons,
    isCustomIcon,
    useCustomIconsVersion,

    renderButtons() {
        return <WrappedCustomAppIconControls />;
    },

    start() {
        activateStore();
    },

    stop() {
        let currentIcon: string | null | undefined;
        try {
            currentIcon = AppIconStore.getCurrentDesktopIcon?.();
        } catch {
            currentIcon = undefined;
        }
        deactivateStore(currentIcon);
    },

    settingsAboutComponent: () => (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <Heading tag="h4">How to use</Heading>
            <Paragraph>
                Go to{" "}
                <Link
                    href="/settings/appearance"
                    onClick={e => {
                        e.preventDefault();
                        closeAllModals();
                        SettingsRouter.openUserSettings("appearance_panel");
                    }}
                >
                    Appearance Settings
                </Link>
                {" "}and scroll down to the In-app Icons section.
            </Paragraph>
            <Paragraph>
                Click &ldquo;Add Custom App Icon&rdquo; to add an icon via an image URL or data URL, then select it from the list.
            </Paragraph>
        </div>
    )
});
