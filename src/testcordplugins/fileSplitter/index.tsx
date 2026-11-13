/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { BaseText } from "@components/BaseText";
import { Flex } from "@components/Flex";
import { TestcordDevs } from "@utils/constants";
import {
    ModalCloseButton,
    ModalContent,
    ModalFooter,
    ModalHeader,
    ModalProps,
    ModalRoot,
    ModalSize,
    openModal,
} from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import {
    Button,
    React,
    useState,
} from "@webpack/common";

import managedStyle from "./style.css?managed";

const settings = definePluginSettings({
    chunkSize: {
        type: OptionType.NUMBER,
        description: "Chunk size in MB (1-100)",
        default: 10,
        isValid: (value: number) => value >= 1 && value <= 100,
    },
    autoRejoin: {
        type: OptionType.BOOLEAN,
        description: "Automatically join files after download",
        default: true,
    },
    showProgress: {
        type: OptionType.BOOLEAN,
        description: "Show split progress",
        default: true,
    },
});

interface FileChunk {
    blob: Blob;
    index: number;
    total: number;
    filename: string;
}

function sanitizeBatName(filename: string): string {
    return filename.replace(/[<>:"/\\|?*"%&^\r\n\0]/g, "_").replace(/[. ]+$/g, "") || "file";
}

function FileSplitterModal({ modalProps }: { modalProps: ModalProps; }) {
    const [file, setFile] = useState<File | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const [progress, setProgress] = useState(0);
    const [chunks, setChunks] = useState<FileChunk[]>([]);

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const selectedFile = e.target.files?.[0];
        if (selectedFile) {
            setFile(selectedFile);
            setChunks([]);
            setProgress(0);
        }
    };

    const splitFile = async () => {
        if (!file) return;

        setIsProcessing(true);
        setProgress(0);

        try {
            const chunkSizeBytes = settings.store.chunkSize * 1024 * 1024; // Convert MB to bytes
            const totalChunks = Math.max(1, Math.ceil(file.size / chunkSizeBytes));
            const safeBaseName = sanitizeBatName(file.name);
            const newChunks: FileChunk[] = [];

            console.log(
                `🎯 File Splitter: Splitting ${file.name} (${(
                    file.size /
                    1024 /
                    1024
                ).toFixed(2)} MB) into ${totalChunks} chunks`
            );

            for (let i = 0; i < totalChunks; i++) {
                const start = i * chunkSizeBytes;
                const end = Math.min(start + chunkSizeBytes, file.size);
                const chunk = file.slice(start, end);

                newChunks.push({
                    blob: chunk,
                    index: i + 1,
                    total: totalChunks,
                    filename: `${safeBaseName}.part${i + 1}`,
                });

                setProgress(((i + 1) / totalChunks) * 100);

                if (settings.store.showProgress) {
                    console.log(
                        `🎯 File Splitter: Chunk ${i + 1}/${totalChunks} created`
                    );
                }
            }

            setChunks(newChunks);
            console.log(
                `✅ File Splitter: Successfully split ${file.name} into ${totalChunks} chunks`
            );
        } catch (error) {
            console.error("❌ File Splitter: Error splitting file:", error);
        } finally {
            setIsProcessing(false);
        }
    };

    const downloadChunk = (chunk: FileChunk) => {
        const url = URL.createObjectURL(chunk.blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = chunk.filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    const downloadAllChunks = () => {
        chunks.forEach(chunk => {
            setTimeout(() => downloadChunk(chunk), chunk.index * 100); // Stagger downloads
        });
    };

    const generateRejoinScript = () => {
        if (!file || chunks.length === 0) return;

        const safeFileName = sanitizeBatName(file.name);
        const parts = chunks.map(c => sanitizeBatName(c.filename));
        const lines = [
            "@echo off",
            "setlocal DisableDelayedExpansion",
            `set "rejoin=${safeFileName}.rejoining"`,
            `echo Rejoining ${safeFileName}...`,
            `copy /b "${parts[0]}" "%rejoin%" >nul || goto error`
        ];
        for (const part of parts.slice(1)) {
            lines.push(
                `copy /b "%rejoin%"+"${part}" "%rejoin%.new" >nul || goto error`,
                "move /y \"%rejoin%.new\" \"%rejoin%\" >nul || goto error"
            );
        }
        lines.push(
            `move /y "%rejoin%" "${safeFileName}" >nul || goto error`,
            "echo File rejoined successfully!",
            "pause",
            "exit /b 0",
            ":error",
            "echo Failed to rejoin the file. The original file was not replaced.",
            "pause",
            "exit /b 1"
        );
        const script = lines.join("\r\n");

        const blob = new Blob([script], { type: "text/plain" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `rejoin_${safeFileName}.bat`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    return (
        <ModalRoot {...modalProps} className="vc-filesplitter-modal" size={ModalSize.LARGE}>
            <ModalHeader>
                <BaseText size="lg" weight="semibold" style={{ flex: 1 }}>
                    🔪 File Splitter
                </BaseText>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>
            <ModalContent>
                <div style={{ padding: "16px" }}>
                    <BaseText size="md" style={{ marginBottom: "16px" }}>
                        Split large files into multiple parts to bypass size limits.
                    </BaseText>

                    <div style={{ marginBottom: "16px" }}>
                        <input
                            type="file"
                            onChange={handleFileSelect}
                            style={{ marginBottom: "8px" }}
                        />
                        {file && (
                            <BaseText size="sm" style={{ color: "var(--text-muted)" }}>
                                Selected file: {file.name} (
                                {(file.size / 1024 / 1024).toFixed(2)} MB)
                            </BaseText>
                        )}
                    </div>

                    {file && (
                        <div style={{ marginBottom: "16px" }}>
                            <Button
                                onClick={splitFile}
                                disabled={isProcessing}
                                color={Button.Colors.BRAND}
                            >
                                {isProcessing ? "Splitting in progress..." : "Split file"}
                            </Button>
                        </div>
                    )}

                    {isProcessing && (
                        <div style={{ marginBottom: "16px" }}>
                            <BaseText size="sm">Progress: {progress.toFixed(1)}%</BaseText>
                            <div
                                style={{
                                    width: "100%",
                                    height: "8px",
                                    backgroundColor: "var(--background-modifier-accent)",
                                    borderRadius: "4px",
                                    overflow: "hidden",
                                }}
                            >
                                <div
                                    style={{
                                        width: `${progress}%`,
                                        height: "100%",
                                        backgroundColor: "var(--brand-experiment)",
                                        transition: "width 0.3s ease",
                                    }}
                                />
                            </div>
                        </div>
                    )}

                    {chunks.length > 0 && (
                        <div>
                            <BaseText
                                size="md"
                                weight="semibold"
                                style={{ marginBottom: "12px" }}
                            >
                                Files created ({chunks.length} parts):
                            </BaseText>

                            <div style={{ marginBottom: "16px" }}>
                                <Button
                                    onClick={downloadAllChunks}
                                    color={Button.Colors.GREEN}
                                    style={{ marginRight: "8px" }}
                                >
                                    📥 Download all
                                </Button>
                                <Button
                                    onClick={generateRejoinScript}
                                    color={Button.Colors.PRIMARY}
                                    look={(Button as any).Looks.OUTLINED}
                                >
                                    🔧 Rejoin script
                                </Button>
                            </div>

                            <div style={{ maxHeight: "200px", overflowY: "auto" }}>
                                {chunks.map(chunk => (
                                    <div
                                        key={chunk.index}
                                        style={{
                                            display: "flex",
                                            justifyContent: "space-between",
                                            alignItems: "center",
                                            padding: "8px",
                                            backgroundColor: "var(--background-modifier-accent)",
                                            borderRadius: "4px",
                                            marginBottom: "4px",
                                        }}
                                    >
                                        <BaseText size="sm">
                                            {chunk.filename} (
                                            {(chunk.blob.size / 1024 / 1024).toFixed(2)} MB)
                                        </BaseText>
                                        <Button
                                            onClick={() => downloadChunk(chunk)}
                                            size={Button.Sizes.SMALL}
                                            color={Button.Colors.PRIMARY}
                                            look={Button.Looks.LINK}
                                        >
                                            Download
                                        </Button>
                                    </div>
                                ))}
                            </div>

                            <BaseText
                                size="sm"
                                style={{ color: "var(--text-muted)", marginTop: "12px" }}
                            >
                                💡 Download all .part files and run the .bat script to
                                reconstruct the original file.
                            </BaseText>
                        </div>
                    )}
                </div>
            </ModalContent>
            <ModalFooter>
                <Flex justifyContent="flex-end">
                    <Button
                        onClick={modalProps.onClose}
                        color={Button.Colors.PRIMARY}
                        look={(Button as any).Looks.OUTLINED}
                    >
                        Close
                    </Button>
                </Flex>
            </ModalFooter>
        </ModalRoot>
    );
}

export default definePlugin({
    id: "File Splitter",
    name: "File Splitter",
    description:
        "Split large files into multiple parts to bypass size limits and share them easily.",
    tags: ["Utility", "Chat"],
    authors: [TestcordDevs.x2b],
    settings,
    managedStyle,

    toolboxActions: {
        "File Splitter": () => {
            openModal(modalProps => <FileSplitterModal modalProps={modalProps as any} />);
        },
    },
});
