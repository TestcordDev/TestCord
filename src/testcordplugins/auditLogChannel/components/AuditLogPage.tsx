/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { LogIcon } from "@components/Icons";
import { findByCodeLazy, findByPropsLazy, findComponentByCodeLazy, findLazy, findStoreLazy } from "@webpack";
import { GuildStore, useEffect, useRef, UserStore, useStateFromStores } from "@webpack/common";

const PageWrapper = findComponentByCodeLazy("forumOrHome]:null");
const mainClasses = findByPropsLazy("chat", "threadSidebarOpen");
const headerClasses = findByPropsLazy("header", "innerHeader", "tabBar");

const AuditLogModule = findByPropsLazy("vcAuditLogComponent");
const getAuditLog = (): any => AuditLogModule?.vcAuditLogComponent;

const GuildSettingsAuditLogStore = findStoreLazy("GuildSettingsAuditLogStore");
const ThemeStore = findStoreLazy("ThemeStore");
const StreamerModeStore = findStoreLazy("StreamerModeStore");

const logsParser = findByCodeLazy("AUTO_MODERATION_ADD_KEYWORDS:case");

const HeaderBarComponents = findLazy(m => ["Icon", "Title", "Divider", "Caret"].every(i => Object.prototype.hasOwnProperty.call(m, i)));

export default function AuditLogPage({ guildId }: { guildId: string; }) {
    const guild = useStateFromStores([GuildStore], () => GuildStore.getGuild(guildId), [guildId]);

    const theme = useStateFromStores([ThemeStore], () => ThemeStore?.theme);
    const streamerMode = useStateFromStores([StreamerModeStore], () => Boolean(StreamerModeStore?.enabled));

    const actionFilter = useStateFromStores([GuildSettingsAuditLogStore], () => GuildSettingsAuditLogStore?.actionFilter);
    const groupedFetchCount = useStateFromStores([GuildSettingsAuditLogStore], () => GuildSettingsAuditLogStore?.groupedFetchCount ?? 0);
    const hasError = useStateFromStores([GuildSettingsAuditLogStore], () => Boolean(GuildSettingsAuditLogStore?.hasError));
    const hasOlderLogs = useStateFromStores([GuildSettingsAuditLogStore], () => Boolean(GuildSettingsAuditLogStore?.hasOlderLogs));
    const isInitialLoading = useStateFromStores([GuildSettingsAuditLogStore], () => Boolean(GuildSettingsAuditLogStore?.isInitialLoading));
    const isLoading = useStateFromStores([GuildSettingsAuditLogStore], () => Boolean(GuildSettingsAuditLogStore?.isLoading));
    const isLoadingNextPage = useStateFromStores([GuildSettingsAuditLogStore], () => Boolean(GuildSettingsAuditLogStore?.isLoadingNextPage));
    const logs = useStateFromStores([GuildSettingsAuditLogStore], () => GuildSettingsAuditLogStore?.logs);
    const userIdFilter = useStateFromStores([GuildSettingsAuditLogStore], () => GuildSettingsAuditLogStore?.userIdFilter);

    const prevModeratorsRef = useRef<any[]>([]);
    useEffect(() => {
        prevModeratorsRef.current = [];
    }, [guildId]);

    const moderators = useStateFromStores([GuildSettingsAuditLogStore, UserStore], () => {
        const next = (GuildSettingsAuditLogStore?.userIds ?? [])
            .map((e: string) => UserStore.getUser(e))
            .filter(Boolean);
        const prev = prevModeratorsRef.current;
        if (prev.length === next.length && prev.every((u, idx) => u === next[idx])) {
            return prev;
        }
        prevModeratorsRef.current = next;
        return next;
    }, [guildId]);

    const AuditLogComponent = getAuditLog();
    if (!AuditLogComponent) return null;

    const IconComponent = HeaderBarComponents?.Icon;
    const TitleComponent = HeaderBarComponents?.Title;

    return <div className={mainClasses?.chat}>
        <PageWrapper
            className={headerClasses?.header}
            innerClassName={headerClasses?.innerHeader}
            hideSearch={true}
            channelId="audit-log"
            guildId={guildId}
            toolbar={[]}
        >
            {IconComponent ? <IconComponent icon={LogIcon} /> : null}
            {TitleComponent ? <TitleComponent>Audit Log</TitleComponent> : null}
        </PageWrapper>
        <AuditLogComponent
            key={guildId}
            guildId={guildId}
            guild={guild}
            moderators={moderators}
            isInitialLoading={isInitialLoading}
            isLoading={isLoading}
            isLoadingNextPage={isLoadingNextPage}
            showLoadMore={groupedFetchCount > 2}
            hasError={hasError}
            hasOlderLogs={hasOlderLogs}
            logs={logs != null && guild != null && typeof logsParser === "function" ? logsParser(logs, guild) ?? [] : []}
            actionFilter={actionFilter}
            userIdFilter={userIdFilter}
            theme={theme}
            hide={streamerMode}
        />
    </div>;
}
