/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RightArrow } from "@components/Icons";
import { Modal, openModal } from "@webpack/common";

interface StartupPromptInfo {
    lines: Array<{ src: string; tgt: string; pairId: string; detail: string; }>;
    onStart(): void;
    onLater(): void;
}

export function openStartupPrompt({ lines, onStart, onLater }: StartupPromptInfo) {
    let accepted = false;
    return openModal(props => (
        <Modal {...props} size="md" title="Start Live Clone?" actions={[
            { text: "Not now", variant: "secondary", onClick: props.onClose },
            { text: "Start Live Clone", variant: "primary", onClick: () => { accepted = true; onStart(); props.onClose(); } },
        ]}>
            <div className="vc-st-content">
                <p>Catch up on missed messages and copy new ones as they arrive. Only start if no other client is already doing this.</p>
                <ul className="vc-st-list">
                    {lines.map(({ src, tgt, pairId, detail }) => (
                        <li className="vc-st-record" key={pairId}>
                            <span className="vc-st-icon-label">{src}<RightArrow width={16} height={16} aria-label="to" />{tgt}</span>
                            <span className="vc-st-muted">{detail}</span>
                        </li>
                    ))}
                </ul>
            </div>
        </Modal>
    ), { onCloseCallback: () => { if (!accepted) onLater(); } });
}
