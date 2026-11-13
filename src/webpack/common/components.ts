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

import { TextCompat } from "@components/BaseText";
import { ButtonCompat } from "@components/Button";
import { Divider } from "@components/Divider";
import { FormSwitch as FormSwitchCompat } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { TooltipFallback } from "@components/TooltipFallback";
import { LazyComponent } from "@utils/lazyReact";
import * as t from "@vencord/discord-types";
import { filters, find, findCssClassesLazy, mapMangledCssClasses, mapMangledModuleLazy, proxyLazyWebpack, waitFor } from "@webpack";

import { waitForComponent } from "./internal";
import { React } from "./react";

export const Forms = {
    // TODO: Stop using this and use Heading/Paragraph directly
    FormTitle: Heading,
    FormText: Paragraph,
    /** @deprecated don't use this */
    FormSection: "section" as any, // Backwards compat since Vesktop uses this
    /** @deprecated use `@components/Divider` */
    FormDivider: Divider as any, // Backwards compat since Vesktop uses this
};

// Stub for plugins that use Forms.FormText.Types
(Forms.FormText as any).Types = {
    DESCRIPTION: "description",
    ERROR: "error",
    SUCCESS: "success",
    WARNING: "warning",
    DEFAULT: "default",
};

// TODO: Stop using this and use Paragraph/Span directly
export const Text = TextCompat;
export const Button = ButtonCompat;
/** @deprecated Use FormSwitch from Vencord */
export const Switch = FormSwitchCompat as never;

const isManaCheckbox = filters.componentByCode('"data-mana-component":"checkbox"');
const isLegacyCheckbox = filters.componentByCode('"data-toggleable-component":"checkbox');
export const Checkbox = waitForComponent<t.Checkbox>("Checkbox", m => isManaCheckbox(m) || isLegacyCheckbox(m));

export const Tooltip = waitForComponent<t.Tooltip>("Tooltip", m => m.prototype?.shouldShowTooltip && m.prototype.render, TooltipFallback);

// FIXME: t.TextInput was for the old void components, and is not 100% correct for the mana component
export const TextInput = waitForComponent<t.TextInput>("TextInput", filters.componentByCode('setHasValue?.(""!==', '="text",'));
export const TextArea = waitForComponent<t.TextArea>("TextArea", filters.componentByCode("!0,rows:", "showRemainingCharacterCount:"));
export const Select = waitForComponent<t.Select>("Select", filters.componentByCode('selectionMode:"single",onSelectionChange:', "isSelected:"));

const isLegacySearchableSelect = filters.componentByCode('?"multiple":"single",required:');
const isManaCombobox = filters.componentByCode("hideTags:", "wrapTags:", "maxOptionsVisible:");
const isManaSelect = filters.componentByCode('"data-mana-component":"select"');
const RawSearchableSelect = waitForComponent<t.SearchableSelect>(
    "SearchableSelect",
    m => isLegacySearchableSelect(m) || isManaCombobox(m) || isManaSelect(m)
);

// Adapts legacy Void SearchableSelect props (options without id, multi, onChange, renderOptionPrefix)
// onto Discord's Mana Combobox when the legacy component has been removed.
export const SearchableSelect: t.SearchableSelect = ((props: any) => {
    const Wrapped = RawSearchableSelect.$$vencordGetWrappedComponent?.();
    if (Wrapped && isLegacySearchableSelect(Wrapped)) {
        return React.createElement(RawSearchableSelect, props);
    }

    const {
        options,
        value,
        onChange,
        onSearchChange,
        multi,
        isDisabled,
        maxVisibleItems,
        renderOptionPrefix,
        renderOptionSuffix,
        ...rest
    } = props;

    const idByValue = new Map<any, string>();
    const valueById = new Map<string, any>();
    const adaptedOptions = Array.isArray(options)
        ? options.map((opt: any, idx: number) => {
            const id = String(opt?.id ?? opt?.key ?? (opt?.value !== "" && (typeof opt?.value === "string" || typeof opt?.value === "number") ? opt.value : idx));
            idByValue.set(opt?.value, id);
            valueById.set(id, opt?.value);
            return { ...opt, id };
        })
        : options;
    const toId = (value: any) => idByValue.has(value) ? idByValue.get(value) : value;
    const toValue = (id: any) => id != null && valueById.has(String(id)) ? valueById.get(String(id)) : id;

    const formatOption = rest.formatOption ?? ((renderOptionPrefix || renderOptionSuffix)
        ? (opt: any) => ({
            ...opt,
            leading: renderOptionPrefix ? renderOptionPrefix(opt) : opt?.leading,
            trailing: renderOptionSuffix ? renderOptionSuffix(opt) : opt?.trailing,
        })
        : undefined);

    return React.createElement(RawSearchableSelect as any, {
        ...rest,
        options: adaptedOptions,
        value: multi && Array.isArray(value) ? value.map(toId) : toId(value),
        selectionMode: rest.selectionMode ?? (multi ? "multiple" : "single"),
        wrapTags: rest.wrapTags ?? (multi ? true : undefined),
        disabled: rest.disabled ?? isDisabled,
        maxOptionsVisible: rest.maxOptionsVisible ?? maxVisibleItems,
        formatOption,
        onQueryChange: rest.onQueryChange ?? onSearchChange,
        onSearchChange,
        onSelectionChange: rest.onSelectionChange ?? (onChange
            ? (selected: any) => onChange(multi
                ? (Array.isArray(selected) ? selected : selected == null ? [] : [selected]).map(toValue)
                : toValue(selected))
            : undefined),
    });
}) as t.SearchableSelect;
export const Slider = waitForComponent<t.Slider>("Slider", filters.componentByCode("markDash", "this.renderMark("));
export const Popout = waitForComponent<t.Popout>("Popout", filters.componentByCode("ref:this.ref,", "renderPopout:this.renderPopout,"));
export const Dialog = waitForComponent<t.Dialog>("Dialog", filters.componentByCode('role:"dialog",tabIndex:-1'));
export const TabBar = waitForComponent("TabBar", filters.componentByCode("ref:this.tabBarRef,className:"));
// TODO: remake this component
export const Clickable = waitForComponent<t.Clickable>("Clickable", filters.componentByCode("this.context?this.renderNonInteractive():"));
export const Avatar = waitForComponent<t.Avatar>("Avatar", filters.componentByCode(".size-1.375*"));
export const UserSummaryItem = waitForComponent("UserSummaryItem", filters.componentByCode("defaultRenderUser", "showDefaultAvatarsForNullUsers"));

export let ColorPicker: t.ColorPicker = () => null;
export function setColorPicker(component: t.ColorPicker) {
    ColorPicker = component;
}

export let RoleMemberPopout: t.RoleMemberPopout = () => null;
export function setRoleMemberPopout(component: t.RoleMemberPopout) {
    RoleMemberPopout = component;
}

export let NewCustomizationSection: t.ComponentSection = () => null;
export function setNewCustomizationSection(component: t.ComponentSection) {
    NewCustomizationSection = component;
}

export let createScroller: ((scrollbarClassName: string, fadeClassName: string, customThemeClassName: string) => t.ScrollerThin) | undefined;
export function setCreateScroller(cs: NonNullable<typeof createScroller>) {
    createScroller = cs;
}

export let createListScroller: (scrollBarClassName: string, fadeClassName: string, someOtherClassIdkMan: string, resizeObserverClass: typeof ResizeObserver) => t.ListScrollerThin;
waitFor(filters.byCode("getScrollerNode:", "resizeObserver:", "sectionHeight:"), m => createListScroller = m);

const listScrollerClassnames = ["thin", "auto", "fade"] as const;
export const scrollerClasses = findCssClassesLazy("thin", "auto", "fade", "customTheme", "none");

const isListScroller = filters.byClassNames(...listScrollerClassnames);
const isNotNormalScroller = filters.byClassNames("customTheme");
export const listScrollerClasses = proxyLazyWebpack(() => {
    const mod = find(m => isListScroller(m) && !isNotNormalScroller(m), { topLevelOnly: true });
    if (!mod) return {} as Record<typeof listScrollerClassnames[number], string>;

    return mapMangledCssClasses(mod, listScrollerClassnames);
});

export const ScrollerNone = LazyComponent(() => createScroller?.(scrollerClasses.none, scrollerClasses.fade, scrollerClasses.customTheme)!);
export const ScrollerThin = LazyComponent(() => createScroller?.(scrollerClasses.thin, scrollerClasses.fade, scrollerClasses.customTheme)!);
export const ScrollerAuto = LazyComponent(() => createScroller?.(scrollerClasses.auto, scrollerClasses.fade, scrollerClasses.customTheme)!);

export const ListScrollerThin = LazyComponent(() => createListScroller?.(listScrollerClasses.thin, listScrollerClasses.fade, "", ResizeObserver)!);
export const ListScrollerAuto = LazyComponent(() => createListScroller?.(listScrollerClasses.auto, listScrollerClasses.fade, "", ResizeObserver)!);

export const FocusLock = waitForComponent<t.FocusLock>("FocusLock", filters.componentByCode(".containerRef,{disableReturn:"));

export let useToken: t.useToken;
waitFor(m => {
    if (typeof m !== "function") {
        return false;
    }

    const str = String(m);
    return str.includes(".resolve({theme:") && str.includes('"refresh-fast-follow-avatars"') && !str.includes("useMemo");
}, m => useToken = m);

export const MaskedLink = waitForComponent<t.MaskedLink>("MaskedLink", filters.componentByCode("MASKED_LINK)"));
export const Timestamp = waitForComponent<t.Timestamp>("Timestamp", filters.componentByCode("#{intl::MESSAGE_EDITED_TIMESTAMP_A11Y_LABEL}"));
export const OAuth2AuthorizeModal = waitForComponent("OAuth2AuthorizeModal", filters.componentByCode("hasContentBackground", "nextStep", "onClose?.()"));

export const Animations = mapMangledModuleLazy(".assign({colorNames:", {
    Transition: filters.componentByCode('["items","children"]', ",null,"),
    animated: filters.byProps("div", "text")
});
