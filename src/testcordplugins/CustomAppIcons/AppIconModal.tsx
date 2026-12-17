/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { showToast, TextInput, Toasts, useState } from "@webpack/common";

import { addCustomIcon, isValidIconUrl } from "./store";

function AppIconModal(props: RenderModalProps) {
    const [name, setName] = useState("");
    const [imageUrl, setImageUrl] = useState("");
    const [previewError, setPreviewError] = useState(false);

    const trimmedName = name.trim();
    const trimmedUrl = imageUrl.trim();
    const validUrl = isValidIconUrl(trimmedUrl);
    const canSubmit = trimmedName.length > 0 && validUrl;

    function handleAdd() {
        if (!canSubmit) return;
        addCustomIcon(trimmedName, trimmedUrl);
        showToast("Added custom app icon!", Toasts.Type.SUCCESS);
        props.onClose();
    }

    return (
        <ModalRoot {...props} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <Heading tag="h2" style={{ flexGrow: 1, margin: 0 }}>
                    Add a Custom App Icon
                </Heading>
                <ModalCloseButton onClick={props.onClose} />
            </ModalHeader>
            <ModalContent style={{ display: "flex", flexDirection: "column", gap: "16px", paddingTop: "16px", paddingBottom: "16px" }}>
                <div>
                    <Heading tag="h5" style={{ marginBottom: "4px" }}>Name</Heading>
                    <Paragraph style={{ marginBottom: "8px" }}>
                        This name will be shown as the tooltip in the App Icons list.
                    </Paragraph>
                    <TextInput
                        placeholder="My Custom App Icon"
                        value={name}
                        onChange={setName}
                    />
                </div>

                <div>
                    <Heading tag="h5" style={{ marginBottom: "4px" }}>Image URL</Heading>
                    <Paragraph style={{ marginBottom: "8px" }}>
                        Paste an http(s) or data:image URL (.webp, .png, .jpg, .gif, .ico, Discord CDN links, etc.).
                    </Paragraph>
                    <TextInput
                        placeholder="https://cdn.discordapp.com/emojis/1098881040900173895.gif"
                        value={imageUrl}
                        onChange={val => {
                            setImageUrl(val);
                            setPreviewError(false);
                        }}
                    />
                    {trimmedUrl && !validUrl && (
                        <Paragraph style={{ color: "var(--text-danger)", marginTop: "6px" }}>
                            Enter a valid http://, https://, or data:image/ URL.
                        </Paragraph>
                    )}
                </div>

                {validUrl && (
                    <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                        <div
                            style={{
                                width: "60px",
                                height: "60px",
                                borderRadius: "12px",
                                overflow: "hidden",
                                background: "var(--background-secondary-alt)",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                flexShrink: 0
                            }}
                        >
                            {!previewError ? (
                                <img
                                    src={trimmedUrl}
                                    alt={trimmedName || "Custom app icon preview"}
                                    style={{ width: "60px", height: "60px", objectFit: "cover" }}
                                    onError={() => setPreviewError(true)}
                                />
                            ) : (
                                <Paragraph style={{ color: "var(--text-danger)", textAlign: "center", fontSize: "11px" }}>
                                    Failed
                                </Paragraph>
                            )}
                        </div>
                        <Paragraph style={{ color: previewError ? "var(--text-danger)" : "var(--text-muted)" }}>
                            {previewError
                                ? "Could not load image preview. Double-check the URL."
                                : "Preview (60x60)"}
                        </Paragraph>
                    </div>
                )}
            </ModalContent>
            <ModalFooter style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
                <Button
                    variant="secondary"
                    onClick={props.onClose}
                >
                    Cancel
                </Button>
                <Button
                    variant="primary"
                    onClick={handleAdd}
                    disabled={!canSubmit}
                >
                    Add Icon
                </Button>
            </ModalFooter>
        </ModalRoot>
    );
}

export default AppIconModal;
