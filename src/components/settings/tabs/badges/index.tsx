/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Divider } from "@components/Divider";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { SettingsTab, wrapTab } from "@components/settings/tabs/BaseTab";
import BadgeAPI from "@plugins/_api/badges";
import { UserBadgeAuthPanel } from "@plugins/_api/badges/UserBadgeAuthModal";
import TestcordHelper from "@testcordplugins/TestcordHelper";
import { Margins } from "@utils/margins";
import { React, showToast, Toasts, UserProfileStore, useState } from "@webpack/common";

function TestcordBadgesTab() {
    const settings = useSettings([
        "plugins.TestcordHelper.enableCustomBadges",
        "plugins.TestcordHelper.showGlobalSpoofedBadges",
        "plugins.TestcordHelper.showSharedCosmeticBadges",
        "plugins.TestcordHelper.enabledOGIcon"
    ]);
    const helperSettings = settings.plugins.TestcordHelper;
    const [refetching, setRefetching] = useState(false);

    async function handleRefetch() {
        if (refetching) return;
        setRefetching(true);
        try {
            await BadgeAPI.refetchBadges();
            showToast("Refetched badges!", Toasts.Type.SUCCESS);
        } catch {
            showToast("Couldn't refetch badges.", Toasts.Type.FAILURE);
        } finally {
            setRefetching(false);
        }
    }

    return (
        <SettingsTab>
            <Heading tag="h2" className={Margins.bottom8}>
                Account Verification
            </Heading>
            <Card style={{ padding: 16 }}>
                <UserBadgeAuthPanel />
            </Card>

            <Divider className={Margins.top20} />

            <Heading tag="h2" className={Margins.top20}>
                Badge Layout &amp; Sync
            </Heading>
            <Paragraph className={Margins.bottom16}>
                Reorder the badges on your profile, share cosmetic badges with other Testcord users, or force a fresh sync from the badge server.
            </Paragraph>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <Button
                    variant="primary"
                    size="small"
                    onClick={() => BadgeAPI.openBadgeLayoutEditor()}
                >
                    Arrange My Badges
                </Button>
                <Button
                    variant="secondary"
                    size="small"
                    disabled={refetching}
                    onClick={() => void handleRefetch()}
                >
                    {refetching ? "Refetching..." : "Refetch Badges"}
                </Button>
            </div>

            <Divider className={Margins.top20} />

            <Heading tag="h2" className={Margins.top20}>
                Display Options
            </Heading>
            <Paragraph className={Margins.bottom16}>
                Control how Testcord badges and OG icons show up in Discord.
            </Paragraph>

            <FormSwitch
                title="Custom Testcord Badges"
                description="Show custom badges assigned by Testcord on user profiles."
                value={helperSettings.enableCustomBadges ?? true}
                hideBorder
                onChange={v => {
                    helperSettings.enableCustomBadges = v;
                    UserProfileStore.emitChange();
                }}
            />

            <FormSwitch
                title="Shared Cosmetic Badges"
                description="Show badges other Testcord users share, such as spoofed Nitro and Game Time. Turn on Show Global Spoofed Badges in TestcordHelper first. This does not affect your own badges."
                value={Boolean(helperSettings.showGlobalSpoofedBadges && (helperSettings.showSharedCosmeticBadges ?? true))}
                disabled={!helperSettings.showGlobalSpoofedBadges}
                hideBorder
                onChange={v => helperSettings.showSharedCosmeticBadges = v}
            />

            <FormSwitch
                title="Chat OG Icon"
                description="Show the OG icon next to usernames in chat for verified OG users (linked before 2027)."
                value={helperSettings.enabledOGIcon ?? true}
                hideBorder
                onChange={v => {
                    helperSettings.enabledOGIcon = v;
                    TestcordHelper.syncOGIcon();
                }}
            />
        </SettingsTab>
    );
}

export default wrapTab(TestcordBadgesTab, "Testcord Badges");
