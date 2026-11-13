/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalContent, ModalFooter, openModal,RenderModalProps } from "@utils/modal";
import { Button, Modal, React, Text } from "@webpack/common";

export interface StartupPromptInfo {
    lines: Array<{ title: string; detail: string; }>;
    onStart: () => void;
    onLater: () => void;
}

function Prompt({ modalProps, info, decide }: { modalProps: RenderModalProps; info: StartupPromptInfo; decide: (start: boolean) => void; }) {
    return (
        <Modal {...modalProps} size="md" className="mc-modal" title="Live clone - confirm start">
            <ModalContent className="mc-content">
                <Text variant="text-md/normal">
                    Live clone is enabled for these servers. Start it in <strong>this</strong> client?
                </Text>
                <div className="mc-list">
                    {info.lines.map((l, i) => (
                        <div key={i} className="mc-startup-line">
                            <span className="mc-name">{l.title}</span>
                            <span className="mc-cat">{l.detail}</span>
                        </div>
                    ))}
                </div>
                <Text variant="text-xs/normal" className="mc-hint">
                    “Start” first copies everything that was missed, then clones new messages instantly.
                    Choose “Not now” if another client of yours is already doing this - two clients cloning at once would post every message twice.
                </Text>
            </ModalContent>
            <ModalFooter>
                <div className="mc-footer">
                    <Button color={Button.Colors.PRIMARY} look={Button.Looks.LINK} onClick={() => decide(false)}>Not now</Button>
                    <Button color={Button.Colors.BRAND} onClick={() => decide(true)}>Start live clone</Button>
                </div>
            </ModalFooter>
        </Modal>
    );
}

export function openStartupPrompt(info: StartupPromptInfo) {
    let decided = false;
    openModal(props => {
        const decide = (start: boolean) => {
            if (!decided) {
                decided = true;
                if (start) info.onStart(); else info.onLater();
            }
            props.onClose();
        };
        return <Prompt modalProps={{ ...props, onClose: () => decide(false) }} info={info} decide={decide} />;
    });
}
