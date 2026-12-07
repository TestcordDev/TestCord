/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Margins } from "@components/margins";
import { Notice } from "@components/Notice";

function AutoRedeemWarning() {
    return (
        <>
            <Notice.Warning className={Margins.bottom8}>
                <strong>Automated redemption and external-service warning.</strong>
                <p>You are responsible for ensuring that every redemption attempt is authorized and complies with Discord&apos;s rules. Do not use automation, third-party CAPTCHA services, proxies, or webhooks to claim codes unfairly, evade safeguards, misuse another account, or expose personal data and credentials.</p>
                <p>Nothing in this notice excludes liability that cannot be excluded under applicable law.</p>
            </Notice.Warning>
            <Notice.Warning>
                Automatic CAPTCHA solving sends the site key, request data, Discord page URL, and optional proxy to the selected third-party service (NoneCap or VoidSolver) and may spend credits. For Discord&apos;s hCaptcha Enterprise challenges, using a sticky proxy can improve acceptance. If solving fails, AutoRedeem reports the error and retries with backoff.
            </Notice.Warning>
        </>
    );
}

export const AutoRedeemLegalWarning = ErrorBoundary.wrap(AutoRedeemWarning, { noop: true });
