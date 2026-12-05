/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ConfirmModal } from "@components/ConfirmModal";
import { ErrorCard } from "@components/ErrorCard";
import { UpdateLogger } from "@utils/updater";
import { openModal, Parser } from "@webpack/common";

export function getErrorMessage(error: unknown) {
    if (typeof error === "string") return error;
    const e = error && typeof error === "object" ? error as {
        message?: string;
        cmd?: string;
        code?: string;
        path?: string;
        stderr?: string;
        stdout?: string;
    } : {};

    if (e.code === "ENOENT")
        return `Command \`${e.path || e.cmd || "unknown"}\` not found.\nMake sure it is installed and on your PATH, then fully quit and reopen Discord.`;

    if (e.message) {
        if (e.cmd) {
            const extra = e.stderr || e.message;
            return `An error occurred while running \`${e.cmd}\`:\n${extra}`;
        }
        return e.message;
    }

    if (e.code && e.cmd) {
        const { code, cmd, stderr } = e;

        const extra = stderr || `Code \`${code}\`. See the console for more info.`;

        return `An error occurred while running \`${cmd}\`:\n${extra}`;
    }

    if (e.stderr || e.stdout) return e.stderr || e.stdout || "";

    return "An unknown error occurred.\nPlease try again or see the console for more info.";
}

export function runWithDispatch(dispatch: React.Dispatch<React.SetStateAction<boolean>>, action: () => unknown, onError?: (e: unknown) => void) {
    return async () => {
        dispatch(true);

        try {
            await action();
        } catch (e) {
            UpdateLogger.error(e);
            onError?.(e);

            const err = getErrorMessage(e);

            openModal(props => (
                <ConfirmModal
                    {...props}
                    title="Oops!"
                    confirmText="OK"
                    variant="primary"
                >
                    <ErrorCard>
                        {err.split("\n").map((line, idx) =>
                            <div key={idx}>{Parser.parse(line)}</div>
                        )}
                    </ErrorCard>
                </ConfirmModal>
            ));
        } finally {
            dispatch(false);
        }
    };
}
