/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { LazyComponent } from "@utils/lazyReact";
import { closeModal, Modals, openModalLazy } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";

import managedStyle from "./style.css?managed";

export const ModalRootdiv = LazyComponent(() => (Modals as any).ModalRoot);
export const settings = definePluginSettings({
    BackgroundColor: {
        type: OptionType.STRING,
        description: "Hex code of the backgorund. needs #",
        default: "#1a1b26"
    },
    onHomeClick: {
        type: OptionType.BOOLEAN,
        description: "run when the home button is click while already on the homepage",
        restartNeeded: true,
        default: true
    },
    text: {
        type: OptionType.STRING,
        description: "string to display on the idle page",
        default: ""
    },
    onIdle: {
        type: OptionType.BOOLEAN,
        description: "activate on idle",
        default: false
    }
}
);
let clickCount = 0;
let clickWindowStart = 0;

function openThing() {
    openModalLazy(async () => {
        return () => (
            <div className="custom-idle-div-page" style={{
                backgroundColor: settings.store.BackgroundColor
            }}
                onClick={() => {
                    closeModal("idle-modal");
                }}
            >
                <h1>{settings.store.text}</h1>
            </div>
        );
    }, {
        modalKey: "idle-modal"
    });
}
export default definePlugin({
    settings,
    managedStyle,
    flux: {
        IDLE: () => {
            if (settings.store.onIdle)
                openThing();
        }
    },
    id: "IdlePage",
    name: "IdlePage",
    description: "Shows a blank page when you go idle",
    tags: ["Appearance", "Customisation"],
    patches: [
        {
            find: "#{intl::DISCODO_DISABLED}",
            predicate() {
                return settings.store.onHomeClick;
            },
            replacement: {
                match: /onClick:(?:function)?\(\)(?:=>)?\{(?=.{0,300}"discodo")/,
                replace: "$&$self.startIdle();"
            }
        }
    ],

    authors: [TestcordDevs.x2b],
    stop() {
        clickCount = 0;
        clickWindowStart = 0;
    },
    startIdle() {
        const now = Date.now();
        if (now - clickWindowStart > 1000) {
            clickCount = 0;
            clickWindowStart = now;
        }
        if (++clickCount >= 3) {
            clickCount = 0;
            clickWindowStart = 0;
            openThing();
        }
    }
});
