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

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Devs } from "@utils/constants";
import { makeLazy } from "@utils/lazy";
import { Logger } from "@utils/Logger";
import { classes, isAnyPluginDev } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { i18n, React, useEffect, useState } from "@webpack/common";
import presetQuotesText from "file://quotes.txt";

import Plugins from "~plugins";

import { JokeKey, localizeJoke } from "./jokes";
import { MiddleFinger } from "./MiddleFinger";
import spectrumStyle from "./style.css?managed";

const presetQuotes = presetQuotesText.split("\n").map(quote => /^\s*[^#\s]/.test(quote) && quote.trim()).filter(Boolean) as string[];
const noQuotesQuote = "Did you really disable all loading quotes? What a buffoon you are...";

const settings = definePluginSettings({
    replaceEvents: {
        description: "Should this plugin also apply during events with special event themed quotes? (e.g. Halloween)",
        type: OptionType.BOOLEAN,
        default: true
    },
    enablePluginPresetQuotes: {
        description: "Enable the quotes preset by this plugin",
        type: OptionType.BOOLEAN,
        default: true
    },
    enableDiscordPresetQuotes: {
        description: "Enable Discord's preset quotes (including event quotes, during events)",
        type: OptionType.BOOLEAN,
        default: false
    },
    additionalQuotes: {
        description: "Additional custom quotes to possibly appear, separated by the below delimiter",
        type: OptionType.STRING,
        default: "",
        multiline: true
    },
    jokeStrings: {
        description: "Replace six interface labels with localized jokes, including mock billing and code-redemption warnings. These are jokes, not security notices.",
        type: OptionType.BOOLEAN,
        default: false
    },
    loadingIllustration: {
        description: "Replace the loading illustration with the FunnyDiscord middle-finger SVG.",
        type: OptionType.BOOLEAN,
        default: false
    },
    developerVoiceSpectrum: {
        description: "Cycle plugin developers' names through the color spectrum in voice channels. Reduced motion keeps a static color.",
        type: OptionType.BOOLEAN,
        default: false
    },
    additionalQuotesDelimiter: {
        description: "Delimiter for additional quotes",
        type: OptionType.STRING,
        default: "|",
    },
});

let running = true;
const lifecycleListeners = new Set<() => void>();
const originalQuotes = new Map<string[], string[]>();
const getPluginAuthorIds = makeLazy(() => new Set(Object.values(Plugins).flatMap(plugin => plugin.authors.map(author => String(author.id)))));
const VOICE_SETTINGS = ["developerVoiceSpectrum"] as const;
const ILLUSTRATION_SETTINGS = ["loadingIllustration"] as const;

function useRunning() {
    const [active, setActive] = useState(running);
    useEffect(() => {
        const update = () => setActive(running);
        lifecycleListeners.add(update);
        update();
        return () => { lifecycleListeners.delete(update); };
    }, []);
    return active;
}

const DeveloperVoiceName = ErrorBoundary.wrap(function DeveloperVoiceName({ originalComponent, userId, className, ...props }: { originalComponent: React.ElementType; userId: string; className?: string; [key: string]: unknown; }) {
    const { developerVoiceSpectrum } = settings.use(VOICE_SETTINGS);
    const active = useRunning();
    const developer = isAnyPluginDev(userId) || getPluginAuthorIds().has(userId);
    return React.createElement(originalComponent, { ...props, className: classes(className, active && developerVoiceSpectrum && developer && "vc-loading-quotes-spectrum") });
}, { noop: true });

const LoadingIllustration = ErrorBoundary.wrap(function LoadingIllustration({ originalComponent, ...props }: { originalComponent: React.ElementType; [key: string]: unknown; }) {
    const { loadingIllustration } = settings.use(ILLUSTRATION_SETTINGS);
    const active = useRunning();
    return React.createElement(active && loadingIllustration ? MiddleFinger : originalComponent, props);
}, { noop: true });

export default definePlugin({
    id: "LoadingQuotes",
    name: "LoadingQuotes",
    description: "Replace Discords loading quotes",
    tags: ["Appearance", "Fun", "Customisation"],
    authors: [Devs.Ven, Devs.KraXen72, Devs.UlyssesZhan],

    settings,
    managedStyle: spectrumStyle,

    start() {
        running = true;
        for (const quotes of originalQuotes.keys()) this.mutateQuotes(quotes);
        lifecycleListeners.forEach(update => update());
    },

    stop() {
        running = false;
        for (const [quotes, originals] of originalQuotes) quotes.splice(0, quotes.length, ...originals);
        lifecycleListeners.forEach(update => update());
    },

    LoadingIllustration,
    DeveloperVoiceName,
    joke(original: string, key: JokeKey) {
        return localizeJoke(original, key, i18n.intl.currentLocale, running && settings.store.jokeStrings);
    },
    troubleshooting(original: string) {
        return original.replace("troubleshooting guide", this.joke("troubleshooting guide", "TROUBLESHOOTING_GUIDE"));
    },

    patches: [
        {
            find: "#{intl::LOADING_DID_YOU_KNOW}",
            replacement: [
                {
                    match: /_loadingText.+?(?=(\i)\[.{0,10}\.random)/,
                    replace: "$&$self.mutateQuotes($1),"
                },
                {
                    match: /_eventLoadingText.+?(?=(\i)\[.{0,10}\.random)/,
                    replace: "$&$self.mutateQuotes($1),",
                    predicate: () => settings.store.replaceEvents
                },
                {
                    match: /(?<=\(0,\i\.jsx\)\()(\i\.\i),\{(?=[^}]{0,200}?setRef:this\.setVideoRef)/,
                    replace: "$self.LoadingIllustration,{originalComponent:$1,"
                }
            ]
        },
        ...([
            ["SETTINGS_NOTICE_MESSAGE", "MODS_EAT_YOU"],
            ["USER_SETTINGS_CUSTOMIZE_PROFILE_EXAMPLE_BUTTON", "I_AM_USELESS"],
            ["SWITCH_ACCOUNTS_MODAL_SUBHEADER", "SIGN_IN_SIGN_OUT_NEVER_COME_BACK"],
            ["APPLICATION_ENTITLEMENT_CODE_REDEMPTION_PROMPT", "CODE_REDEMPTION_STEAL_DATA"],
            ["BILLING_TRANSACTION_HISTORY_CATEGORY", "CREDIT_CARD_STEAL_HISTORY"]
        ] as const).map(([intlKey, jokeKey]) => ({
            find: `#{intl::${intlKey}}`,
            replacement: {
                match: new RegExp(String.raw`\i\.intl\.string\([^()]{0,100}?#{intl::${intlKey}}\)`),
                replace: `$self.joke($&,"${jokeKey}")`
            }
        })),
        {
            find: "Need help? Check out our ",
            replacement: {
                match: /(?<=children:)"(?:\\.|[^"\\\r\n]){0,300}troubleshooting guide(?:\\.|[^"\\\r\n]){0,300}"/,
                replace: "$self.troubleshooting($&)"
            }
        },
        {
            find: "#{intl::GUEST_NAME_SUFFIX})]",
            replacement: {
                match: /(?<=\(0,\i\.jsxs\)\()(\i(?:\.\i)?|"span"|"div"),\{(?=.{0,150}?children:\[.{0,200}?#{intl::GUEST_NAME_SUFFIX})/,
                replace: "$self.DeveloperVoiceName,{originalComponent:$1,userId:arguments[0].user.id,"
            }
        }
    ],

    mutateQuotes(quotes: string[]) {
        try {
            if (!originalQuotes.has(quotes)) originalQuotes.set(quotes, [...quotes]);
            const originals = originalQuotes.get(quotes);
            if (originals) quotes.splice(0, quotes.length, ...originals);
            if (!running) return;
            const { enableDiscordPresetQuotes, additionalQuotes, additionalQuotesDelimiter, enablePluginPresetQuotes } = settings.store;

            if (!enableDiscordPresetQuotes)
                quotes.length = 0;

            if (enablePluginPresetQuotes)
                quotes.push(...presetQuotes);

            quotes.push(...additionalQuotes.split(additionalQuotesDelimiter).filter(Boolean));

            if (!quotes.length)
                quotes.push(noQuotesQuote);
        } catch (e) {
            new Logger("LoadingQuotes").error("Failed to mutate quotes", e);
        }
    }
});
