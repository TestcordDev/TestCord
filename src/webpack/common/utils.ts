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

import { Logger } from "@utils/Logger";
import type * as t from "@vencord/discord-types";
import { _resolveReady, filters, find, findByCodeLazy, findByPropsLazy, findLazy, mapMangledModule, mapMangledModuleLazy, proxyLazyWebpack, waitFor } from "@webpack";
import type * as TSPattern from "ts-pattern";

const logger = new Logger("WebpackCommon");

export let FluxDispatcher: t.FluxDispatcher;
waitFor(["dispatch", "subscribe"], m => {
    FluxDispatcher = m;
    // Non import access to avoid circular dependency.
    // Deferred because the Vencord global may not be assigned yet when
    // this waitFor fires during webpack patching (before the IIFE returns).
    queueMicrotask(() => Vencord?.Plugins?.subscribeAllPluginsFluxEvents?.(m));

    const cb = () => {
        m.unsubscribe("CONNECTION_OPEN", cb);
        _resolveReady();
    };
    m.subscribe("CONNECTION_OPEN", cb);
});

export let ComponentDispatch: any;
waitFor(["dispatchToLastSubscribed"], m => ComponentDispatch = m);

export const Constants: t.Constants = mapMangledModuleLazy('ME:"/users/@me"', {
    Endpoints: filters.byProps("USER", "ME"),
    UserFlags: filters.byProps("STAFF", "SPAMMER"),
    FriendsSections: m => m.PENDING === "PENDING" && m.ADD_FRIEND
});

export const RestAPI: t.RestAPI = findLazy(m => typeof m === "object" && m.del && m.put);
export const moment: typeof import("moment") = findByPropsLazy("parseTwoDigitYear");

const fallbackOrdinal = (value: number) => {
    const lastDigit = value % 10;
    return `${value}${Math.floor(value % 100 / 10) === 1 ? "th" : lastDigit === 1 ? "st" : lastDigit === 2 ? "nd" : lastDigit === 3 ? "rd" : "th"}`;
};

// Moment stores string ordinal templates as `_ordinal` and exposes a shared
// prototype `ordinal()` that does `this._ordinal.replace('%d', number)`. When a
// locale ends up with `_ordinal` undefined (ordinal stored as a function that
// shadows the prototype, or ordinal deleted during config merge), that
// prototype method throws "Cannot read properties of undefined (reading
// 'replace')" and crashes the whole view (Discord's useSubtitle / MMMM Do YYYY
// path). Harden the prototype once — no per-locale wrapping, no try/catch on the
// hot path — so a missing `_ordinal` falls back instead of throwing.
waitFor(["parseTwoDigitYear"], moment => {
    try {
        const proto = Object.getPrototypeOf(moment.localeData());
        if (proto && typeof proto.ordinal === "function" && !proto.__testcordOrdinalHardened) {
            const originalProto = proto.ordinal;
            proto.ordinal = function (number: any, ...rest: any[]) {
                if (this?._ordinal == null) return fallbackOrdinal(Number(number));
                return originalProto.call(this, number, ...rest);
            };
            proto.__testcordOrdinalHardened = true;
        }
    } catch {}

    // `localeData()` returns locale instances whose *own* `ordinal` property can
    // end up non-callable (locale config merge edge cases, external locale
    // definitions), and eval'd moment format closures call
    // `this.localeData().ordinal(n)` — a broken own property throws
    // "localeData.ordinal is not a function" even with a hardened prototype.
    // Ensure every locale object handed out has a callable `ordinal`; one
    // typeof check per call, assignment only when broken.
    const toOrdinalFn = (ord: unknown) =>
        typeof ord === "string" && ord.includes("%d")
            ? (n: number) => ord.replace("%d", String(n))
            : fallbackOrdinal;

    const ensureOrdinal = (locale: any) => {
        // `moment.locale()` without args returns the abbr string — leave primitives alone.
        if (!locale || typeof locale !== "object") return locale;
        if (typeof locale.ordinal !== "function") locale.ordinal = fallbackOrdinal;
        // Discord's DateUtils (formatDate) compiles `Function("d", "localeData", ...)`
        // from `localeData()._config` and the generated body calls
        // `localeData.ordinal(...)` for Mo/Do/wo/Qo. Its wrapper copies
        // `_config.ordinal` verbatim, so a config whose `ordinal` key was dropped
        // or left as a '%d.' string pattern throws "localeData.ordinal is not a function"
        // and takes the whole view down.
        // Repairing the config here runs before DateUtils builds (and caches) a
        // formatter, so a broken locale heals on first read instead of crashing.
        const config = locale._config;
        if (config && typeof config.ordinal !== "function") config.ordinal = toOrdinalFn(config.ordinal);
        return locale;
    };

    for (const method of ["defineLocale", "updateLocale", "locale"] as const) {
        const original = moment[method];
        if (typeof original !== "function") continue;
        moment[method] = function (locale: string, config: any, ...args: any[]) {
            if (config && typeof config === "object" && typeof config.ordinal !== "function") {
                config = { ...config, ordinal: toOrdinalFn(config.ordinal) };
            }
            return ensureOrdinal(original.call(this, locale, config, ...args));
        };
    }

    const originalLocaleData = moment.localeData;
    if (typeof originalLocaleData === "function") {
        moment.localeData = function (...args: any[]) {
            return ensureOrdinal(originalLocaleData.apply(this, args));
        };
    }

    const origInstanceLocaleData = (moment as any).fn?.localeData;
    if (typeof origInstanceLocaleData === "function") {
        (moment as any).fn.localeData = function (...args: any[]) {
            return ensureOrdinal(origInstanceLocaleData.apply(this, args));
        };
    }

    try {
        ensureOrdinal(moment.localeData());
    } catch {}
});

export const useDrag = findByCodeLazy("useDrag::spec.begin was deprecated");
// you cant make a better finder i love that they remove display names sm
export const useDrop = findByCodeLazy(".disconnectDropTarget()", ".dropTargetOptions=");

export const { match, P }: { match: typeof TSPattern["match"], P: typeof TSPattern["P"]; } = mapMangledModuleLazy("@ts-pattern/matcher", {
    match: filters.byCode("return new"),
    P: filters.byProps("when")
});

export const lodash: typeof import("lodash") = findByPropsLazy("debounce", "cloneDeep");

export const i18n = mapMangledModuleLazy(['defaultLocale:"en-US"', /initialLocale:\i/], {
    t: m => m?.[Symbol.toStringTag] === "IntlMessagesProxy",
    intl: m => m != null && Object.getPrototypeOf(m)?.withFormatters != null
}, true);

export let SnowflakeUtils: t.SnowflakeUtils;
waitFor(["fromTimestamp", "extractTimestamp"], m => SnowflakeUtils = m);

export let Parser: t.Parser;
waitFor("parseTopic", m => Parser = m);
export let Alerts: t.Alerts;
waitFor(["show", "close"], m => Alerts = m);

// `as const` keeps `Toasts.Type.SUCCESS` a literal type, so it stays assignable to the
// `ToastType` union that `showToast` takes. Without it these widen to `string` and every
// call site errors.
const ToastType = {
    MESSAGE: "message",
    SUCCESS: "success",
    FAILURE: "failure",
    CUSTOM: "custom",
    CLIP: "clip",
    LINK: "link",
    FORWARD: "forward",
    BOOKMARK: "bookmark",
    CLOCK: "clock"
} as const;

type ToastTypeValue = (typeof ToastType)[keyof typeof ToastType];

const ToastPosition = {
    TOP: 0,
    BOTTOM: 1
} as const;

export interface ToastData {
    message: string,
    id?: string,
    /**
     * Toasts.Type
     */
    type?: string,
    options?: ToastOptions;
}

export interface ToastOptions {
    /**
     * Toasts.Position
     */
    position?: number;
    component?: React.ReactNode,
    duration?: number;
}

// Discord collapsed the old toast type strings into three variants. Unknown types fall
// back to the neutral one instead of rendering an empty toast.
const TOAST_VARIANTS: Record<string, t.ToastVariant> = {
    success: "success",
    failure: "critical",
    error: "critical",
    danger: "critical",
    warning: "critical",
    warn: "critical"
};

interface ToastsExports {
    showToast: (data: t.ToastData) => void;
    popToast(surface?: string): void;
}

let cachedToasts: ToastsExports | undefined;
let lastToastLookup = 0;
let lastToastId: string | undefined;

// the pair is only exported together by Discord's own toast module
function isToastsModule(mod: Partial<ToastsExports> | undefined): mod is ToastsExports {
    return typeof mod?.showToast === "function" && typeof mod?.popToast === "function";
}

// The toast actions are mangled exports of the module owning the toast store, so map
// them out of that module instead of trusting either property name.
// A miss is never cached, since the module may simply not be loaded yet.
function resolveToasts(): ToastsExports | undefined {
    if (cachedToasts) return cachedToasts;

    // resolving walks the whole module cache, so don't retry on every call
    const now = Date.now();
    if (now - lastToastLookup < 250) return undefined;
    lastToastLookup = now;

    try {
        const mod = mapMangledModule(".currentToastMap.get(", {
            showToast: filters.byCode(".currentToastMap.get("),
            popToast: filters.byCode(".delete(")
        }) as Partial<ToastsExports>;
        if (isToastsModule(mod)) return (cachedToasts = mod);

        const fallbackShow = mod?.showToast
            ?? find(filters.byCode(".currentToastMap.get(", "setState"), { isIndirect: true })
            ?? find(filters.byCode(".currentToastMap.get("), { isIndirect: true });
        if (typeof fallbackShow === "function") {
            const fallbackPop = typeof mod?.popToast === "function"
                ? mod.popToast
                : find(filters.byCode("currentToastMap", ".delete("), { isIndirect: true });
            const resolved = {
                showToast: fallbackShow,
                popToast: typeof fallbackPop === "function" ? fallbackPop : () => { }
            };
            if (typeof fallbackPop === "function") cachedToasts = resolved;
            return resolved;
        }
    } catch {
        // dev builds throw out of findModuleId when an anchor is missing
    }

    logger.warn("Failed to find Discord's toast module. This toast cannot be shown.");
    return undefined;
}

// the legacy surface only carries message/type/options, so it is converted to the
// `{text, variant, ...}` entry the native toast store renders
export function createToast(message: string, type: string, options?: ToastOptions): t.ToastData {
    const { position, component, duration } = options ?? {};
    return {
        text: message,
        variant: TOAST_VARIANTS[type] ?? "default",
        position: position === ToastPosition.BOTTOM ? "bottom" : "top",
        duration,
        __dangerouslyRenderContent: component == null ? undefined : () => component
    };
}

/**
 * Testcord keeps the legacy `{message, type, options}` toast surface on top of Discord's
 * normalised entry point. Upstream replaced this with the newer store shape, but
 * `Toasts.genId()` is used pervasively across the plugin and settings code and has no
 * equivalent there, so both shapes stay exported.
 */
export const Toasts = {
    Type: ToastType,
    Position: ToastPosition,
    genId: () => (Math.random() || Math.random()).toString(36).slice(2),

    show(data: ToastData | t.ToastData) {
        const toasts = resolveToasts();
        if (!toasts) return;

        if ("message" in data) {
            // the store holds one toast per surface, so a repeated id means update in
            // place: replace the current entry instead of queueing every progress step
            if (data.id && data.id === lastToastId) toasts.popToast();
            lastToastId = data.id;
            toasts.showToast(createToast(data.message, data.type ?? ToastType.MESSAGE, data.options));
        } else {
            lastToastId = undefined;
            toasts.showToast(data);
        }
    },
    pop() {
        resolveToasts()?.popToast();
    },
    create: createToast,
    createToast
};

/**
 * Show a simple toast. If you need more options, use Toasts.show manually
 */
export function showToast(data: t.ToastData): void;
export function showToast(message: string, type?: ToastTypeValue, options?: ToastOptions): void;
export function showToast(messageOrData: string | t.ToastData, type: ToastTypeValue = ToastType.MESSAGE, options?: ToastOptions) {
    if (typeof messageOrData === "string") {
        Toasts.show({ message: messageOrData, type, options });
    } else {
        Toasts.show(messageOrData);
    }
}

export const UserUtils = {
    getUser: findByCodeLazy(".USER(")
};

export const UploadManager = findByPropsLazy("clearAll", "addFile");
export const UploadHandler = {
    promptToUpload: findByCodeLazy("Unexpected mismatch between files and file metadata") as (files: File[], channel: t.Channel, draftType: Number) => Promise<void>
};

export const ApplicationAssetUtils = mapMangledModuleLazy("getAssetImage: size must === [", {
    fetchAssetIds: filters.byCode('.startsWith("http:")', ".dispatch({"),
    getAssetFromImageURL: filters.byCode("].serialize(", ":null"),
    getAssetImage: filters.byCode("getAssetImage: size must === ["),
    getAssets: filters.byCode(".assets")
});

export const NavigationRouter: t.NavigationRouter = mapMangledModuleLazy("transitionTo - Transitioning to", {
    transitionTo: filters.byCode("transitionTo -"),
    transitionToGuild: filters.byCode("transitionToGuild -"),
    back: filters.byCode("goBack()"),
    forward: filters.byCode("goForward()"),
});
export const ChannelRouter: t.ChannelRouter = mapMangledModuleLazy('"Thread must have a parent ID."', {
    transitionToChannel: filters.byCode(".openTextInVoiceIfVoiceChannel"),
    transitionToThread: filters.byCode('"Thread must have a parent ID."')
});

export const SettingsRouter: t.SettingsRouter = mapMangledModuleLazy('type:"USER_SETTINGS_MODAL_OPEN"', {
    openUserSettings: filters.byCode('type:"USER_SETTINGS_MODAL_OPEN"')
});

export const PermissionsBits: t.PermissionsBits = findLazy(m => typeof m.ADMINISTRATOR === "bigint");

export const { zustandCreate } = mapMangledModuleLazy(["useSyncExternalStoreWithSelector:", "Object.assign"], {
    zustandCreate: filters.byCode(/=>(\i)\?\i\(\1/)
});

export const { zustandPersist } = mapMangledModuleLazy(".onRehydrateStorage)?", {
    zustandPersist: filters.byCode(/(\(\i,\i\))=>.+?\i\1/)
});

export const MessageActions = findByPropsLazy("editMessage", "sendMessage");
export const MessageCache = findByPropsLazy("clearCache", "_channelMessages");
export const openUserProfileModal: t.OpenUserProfileModal = findByCodeLazy('type:"USER_PROFILE_MODAL_OPEN"');
// Testcord keeps the mangled-module form alongside the byCode lookup above, because
// plugins reach for `UserProfileActions.openUserProfileModal`.
export const UserProfileActions: { openUserProfileModal: t.OpenUserProfileModal } = mapMangledModuleLazy(".log(`Failed to fetch profile for $", {
    openUserProfileModal: filters.byCode('type:"USER_PROFILE_MODAL_OPEN"')
});
export const InviteActions = findByPropsLazy("resolveInvite");
export const ChannelActionCreators = findByPropsLazy("openPrivateChannel");

export const VoiceActions = findByPropsLazy("toggleSelfMute");
export const GuildActions = findByPropsLazy("setServerMute", "setServerDeaf");
export const ChannelActions = findByPropsLazy("selectChannel", "selectVoiceChannel");
export const DraftActions = findByPropsLazy("saveDraft", "changeDraft");
export const PinActions: { pinMessage: (...args: any[]) => any; unpinMessage: (...args: any[]) => any; } = proxyLazyWebpack(() => {
    try {
        return findLazy(m => m?.pinMessage && m?.unpinMessage) as any;
    } catch {
        return { pinMessage() { }, unpinMessage() { } } as any;
    }
});

export const IconUtils: t.IconUtils = findByPropsLazy("getGuildBannerURL", "getUserAvatarURL");

export const ColorUtils = mapMangledModuleLazy("Invalid hex color format", {
    rgbToHex: filters.byCode(".toString(16).slice(1)"),
    hexToRgba: filters.byCode("`rgba(${"),
    hexToRgb: filters.byCode(".rgb();return"),
    rgbToHsl: filters.byCode("saturation:", "lightness:"),
    mixColors: filters.byCode(".substring(1,3),16)"),
    hexWithAlpha: filters.byCode("Invalid hex color format"),
    getDominantColor: filters.byCode("hex:", "hsv:"),
    generatePalette: filters.byCode("360/("),
});

export const ImageUtils = mapMangledModuleLazy("Input data is not a valid image.", {
    extractColors: filters.byCode('"number"==typeof'),
    fileToDataURL: filters.byCode("Result must be a string"),
    dataURLToBlob: filters.byCode("new Uint8Array("),
    dataURLToFile: filters.byCode("new File(["),
    fitDimensions: filters.byCode("minWidth:", "minHeight:"),
    loadImage: filters.byCode('addEventListener("load"'),
    isAnimatedPNG: filters.byCode("File is not a PNG"),
    base64Size: filters.byCode("Input data is not a valid image."),
});

export const ReadStateUtils = mapMangledModuleLazy('type:"ENABLE_AUTOMATIC_ACK",', {
    ackChannel: filters.byCode(".isForumLikeChannel(")
});

export const ExpressionPickerStore: t.ExpressionPickerStore = mapMangledModuleLazy("expression-picker-last-active-view", {
    openExpressionPicker: filters.byCode(/setState\({activeView:(?:(?!null)\i),activeViewType:/),
    closeExpressionPicker: filters.byCode("setState({activeView:null"),
    toggleMultiExpressionPicker: filters.byCode(".EMOJI,"),
    toggleExpressionPicker: filters.byCode(/\i\.activeView===\i&&\i\.activeViewType===\i&&/),
    setExpressionPickerView: filters.byCode(/setState\({activeView:\i,lastActiveView:/),
    setSearchQuery: filters.byCode("searchQuery:"),
    useExpressionPickerStore: filters.byCode(/\(\i,\i=\i\)=>/)
});

export const PopoutActions: t.PopoutActions = mapMangledModuleLazy('type:"POPOUT_WINDOW_OPEN"', {
    open: filters.byCode('type:"POPOUT_WINDOW_OPEN"'),
    close: filters.byCode('type:"POPOUT_WINDOW_CLOSE"'),
    setAlwaysOnTop: filters.byCode('type:"POPOUT_WINDOW_SET_ALWAYS_ON_TOP"'),
});

export const UsernameUtils: t.UsernameUtils = findByPropsLazy("useName", "getGlobalName");
export const DisplayProfileUtils: t.DisplayProfileUtils = mapMangledModuleLazy(/=\i\.getUserProfile\(\i\),\i=\i\.getGuildMemberProfile\(/, {
    getDisplayProfile: filters.byCode(".getGuildMemberProfile("),
    useDisplayProfile: filters.byCode(/\[\i\.\i,\i\.\i],\(\)=>/)
});

export const DateUtils: t.DateUtils = mapMangledModuleLazy("millisecondsInUnit:", {
    calendarFormat: filters.byCode('<-1?"sameElse":'),
    dateFormat: filters.byCode('<2?"nextDay":"sameElse";'),
    isSameDay: filters.byCode(/Math\.abs\(\i-\i\)/),
    diffAsUnits: filters.byCode("days:0", "millisecondsInUnit")
});

export const MessageTypeSets: t.MessageTypeSets = findByPropsLazy("REPLYABLE", "FORWARDABLE");

export const fetchApplicationsRPC = findByCodeLazy('"Invalid Origin"', ".application");

export const CloudUploader = findLazy(m => m.prototype?.trackUploadFinished) as typeof t.CloudUpload;

export const URLUtils: t.URLUtils = findByPropsLazy("URL_REGEX", "makeUrl", "isDiscordUrl");
export const Humanize: t.Humanize = findByPropsLazy("filesize", "relativeTime", "ordinal");
export const EmojiUtils: t.EmojiUtils = findByPropsLazy("getEmojiColors", "getURL");
