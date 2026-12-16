/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RenderModalProps } from "@vencord/discord-types";
import { Modal, React } from "@webpack/common";

import { sendRemix } from ".";
import { disposeCanvas, exportImg } from "./editor/components/Canvas";
import { Editor } from "./editor/Editor";
import { resetBounds } from "./editor/tools/crop";
import { SendIcon } from "./icons/SendIcon";

type Props = {
    modalProps: RenderModalProps;
    close: () => void;
    url?: string;
    /** Set when the modal was opened from an intercepted upload. */
    onSendOriginal?: () => void;
};

function reset() {
    resetBounds();
    disposeCanvas();
}

async function closeModal(closeFunc: () => void, save?: boolean) {
    if (save) sendRemix(await exportImg());
    reset();
    closeFunc();
}

export default function RemixModal({ modalProps, close, url, onSendOriginal }: Props) {
    React.useEffect(() => () => {
        reset();
        if (url?.startsWith("blob:")) {
            try { URL.revokeObjectURL(url); } catch { }
        }
    }, [url]);

    const actions = [
        {
            text: (
                <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <SendIcon /> Send edited
                </span>
            ) as any,
            variant: "primary",
            onClick: () => closeModal(close, true)
        },
        ...(onSendOriginal ? [{ text: "Send original", variant: "secondary" as const, onClick: () => { onSendOriginal(); closeModal(close); } }] : []),
        {
            text: "Cancel",
            variant: "dangerPrimary",
            onClick: () => closeModal(close)
        }
    ];
    return (
        <Modal
            {...modalProps}
            size="lg"
            title="Remix"
            actions={actions}
        >
            <Editor url={url} />
        </Modal>
    );
}
