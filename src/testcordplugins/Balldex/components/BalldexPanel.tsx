/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "@components/settings/tabs/health/styles.css";

import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { SettingsTab, wrapTab } from "@components/settings";
import { Margins } from "@utils/margins";
import { React, useState } from "@webpack/common";

import { BallIdentifier } from "./BallIdentifier";
import { CatchesTab } from "./CatchesTab";

type BalldexTabKey = "catches" | "identifier";

function BalldexPanel() {
    const [activeTab, setActiveTab] = useState<BalldexTabKey>("catches");

    return (
        <SettingsTab>
            <div style={{ marginBottom: "1rem" }}>
                <Heading>Ballsdex</Heading>
                <Paragraph color="text-subtle" className={Margins.bottom8}>
                    Track sniped balls, manage catch history, and identify countryballs by their features.
                </Paragraph>
            </div>

            <div className="vc-health-nav">
                <button
                    className={`vc-health-nav-item ${activeTab === "catches" ? "vc-health-nav-item-active" : ""}`}
                    onClick={() => setActiveTab("catches")}
                >
                    Catches
                </button>
                <button
                    className={`vc-health-nav-item ${activeTab === "identifier" ? "vc-health-nav-item-active" : ""}`}
                    onClick={() => setActiveTab("identifier")}
                >
                    Identifier
                </button>
            </div>

            <div className="vc-health-tab-content">
                {activeTab === "catches" && <CatchesTab />}
                {activeTab === "identifier" && <BallIdentifier />}
            </div>
        </SettingsTab>
    );
}

export default wrapTab(BalldexPanel, "Ballsdex");
