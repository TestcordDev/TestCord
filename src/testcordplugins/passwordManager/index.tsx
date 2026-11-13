/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { Flex } from "@components/Flex";
import SettingsPlugin from "@plugins/_core/settings";
import { TestcordDevs } from "@utils/constants";
import * as Modal from "@utils/modal";
import definePlugin, { type IconProps } from "@utils/types";
import { Button, React, Text, TextInput } from "@webpack/common";

import managedStyle from "./styles.css?managed";

function LockIcon({ height = 20, width = 20, className }: IconProps) {
    return (
        <svg className={className} aria-hidden="true" role="img" xmlns="http://www.w3.org/2000/svg" width={width} height={height} fill="none" viewBox="0 0 24 24">
            <path fill="currentColor" fillRule="evenodd" d="M6 9h1V6a5 5 0 0 1 10 0v3h1a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3Zm9-3v3H9V6a3 3 0 1 1 6 0Zm-1 8a2 2 0 0 1-1 1.73V18a1 1 0 1 1-2 0v-2.27A2 2 0 1 1 14 14Z" clipRule="evenodd" />
        </svg>
    );
}

interface PasswordEntry {
    id: string;
    title: string;
    username: string;
    password: string;
    url?: string;
    notes?: string;
    createdAt: number;
    updatedAt: number;
    twoFactorSecret?: string;
    twoFactorType?: "2fa_totp" | "2fa_hotp";
}

const DATA_KEY = "passwordManager.data";
const LEGACY_ENTRIES_KEY = "passwordManager.entries";
const LEGACY_HASH_KEY = "passwordManager.masterHash";
const SALT_KEY = "passwordManager.salt";
const VERIFIER_KEY = "passwordManager.verifier";
const PBKDF2_ITERATIONS = 600_000;
const VERIFIER_PLAINTEXT = "PasswordManager:v2:verified";
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function decodeBase32(secret: string): Uint8Array<ArrayBuffer> {
    const cleaned = secret.replace(/[\s=-]+/g, "").toUpperCase();
    if (!cleaned) throw new Error("Empty Base32 secret");

    const output = new Uint8Array(Math.floor((cleaned.length * 5) / 8));
    let buffer = 0;
    let bitsLeft = 0;
    let index = 0;

    for (let i = 0; i < cleaned.length; i++) {
        const val = BASE32_ALPHABET.indexOf(cleaned[i]);
        if (val === -1) throw new Error("Invalid Base32 character");
        buffer = (buffer << 5) | val;
        bitsLeft += 5;
        if (bitsLeft >= 8) {
            bitsLeft -= 8;
            output[index++] = (buffer >> bitsLeft) & 0xff;
        }
    }

    return output;
}

function normalizePasswords(raw: unknown): Record<string, PasswordEntry> {
    if (!raw || typeof raw !== "object") return {};
    if (Array.isArray(raw)) {
        const record: Record<string, PasswordEntry> = {};
        for (const item of raw) {
            if (item && typeof item === "object" && typeof (item as PasswordEntry).id === "string") {
                record[(item as PasswordEntry).id] = item as PasswordEntry;
            }
        }
        return record;
    }
    return { ...(raw as Record<string, PasswordEntry>) };
}

class PasswordManager {
    public passwords: Record<string, PasswordEntry> = {};
    private encryptionKey: CryptoKey | null = null;
    private _hasMasterPassword = false;
    private lockGeneration = 0;

    get hasMasterPassword(): boolean {
        return this._hasMasterPassword;
    }

    get isUnlocked(): boolean {
        return this.encryptionKey !== null;
    }

    lock() {
        this.lockGeneration++;
        for (const key of Object.keys(this.passwords)) {
            delete this.passwords[key];
        }
        this.passwords = {};
        this.encryptionKey = null;
    }

    async init() {
        this.lock();
        const [salt, verifier, legacyHash] = await Promise.all([
            DataStore.get<string>(SALT_KEY),
            DataStore.get<string>(VERIFIER_KEY),
            DataStore.get<string>(LEGACY_HASH_KEY)
        ]);
        this._hasMasterPassword = Boolean((salt && verifier) || legacyHash);
    }

    async setMasterPassword(password: string) {
        const generation = this.lockGeneration;
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const key = await this.deriveKey(password, salt);
        const verifier = await this.encryptWithKey(key, { check: VERIFIER_PLAINTEXT });
        const encryptedEntries = await this.encryptWithKey(key, this.passwords);

        await DataStore.setMany([
            [DATA_KEY, encryptedEntries],
            [SALT_KEY, bytesToBase64(salt)],
            [VERIFIER_KEY, verifier]
        ]);
        await DataStore.del(LEGACY_HASH_KEY);
        await DataStore.del(LEGACY_ENTRIES_KEY);

        if (generation !== this.lockGeneration) return;
        this.encryptionKey = key;
        this._hasMasterPassword = true;
    }

    async unlock(password: string): Promise<boolean> {
        const generation = this.lockGeneration;
        const [saltB64, verifierB64] = await Promise.all([
            DataStore.get<string>(SALT_KEY),
            DataStore.get<string>(VERIFIER_KEY)
        ]);

        if (saltB64 && verifierB64) {
            try {
                const candidateKey = await this.deriveKey(password, base64ToBytes(saltB64));
                const checkObj = await this.decryptWithKey(candidateKey, verifierB64);
                if (checkObj?.check !== VERIFIER_PLAINTEXT) return false;

                const stored = await DataStore.get<string>(DATA_KEY) ?? await DataStore.get<string>(LEGACY_ENTRIES_KEY);
                const decrypted = stored ? await this.decryptWithKey(candidateKey, stored) : {};

                if (generation !== this.lockGeneration) return false;
                this.encryptionKey = candidateKey;
                this.passwords = normalizePasswords(decrypted);
                this._hasMasterPassword = true;
                return true;
            } catch {
                return false;
            }
        }

        const legacyHash = await DataStore.get<string>(LEGACY_HASH_KEY);
        if (!legacyHash) return false;

        const computedLegacyHash = await this.computeLegacySha256Hex(password);
        if (computedLegacyHash.length !== legacyHash.length) return false;
        let diff = 0;
        for (let i = 0; i < computedLegacyHash.length; i++) {
            diff |= computedLegacyHash.charCodeAt(i) ^ legacyHash.charCodeAt(i);
        }
        if (diff !== 0) return false;

        try {
            const legacyKey = await this.generateLegacyEncryptionKey(legacyHash);
            const stored = await DataStore.get<string>(DATA_KEY) ?? await DataStore.get<string>(LEGACY_ENTRIES_KEY);
            const migratedPasswords = stored
                ? normalizePasswords(await this.decryptWithKey(legacyKey, stored))
                : {};

            const salt = crypto.getRandomValues(new Uint8Array(16));
            const newKey = await this.deriveKey(password, salt);
            const verifier = await this.encryptWithKey(newKey, { check: VERIFIER_PLAINTEXT });
            const encryptedEntries = await this.encryptWithKey(newKey, migratedPasswords);

            await DataStore.setMany([
                [DATA_KEY, encryptedEntries],
                [SALT_KEY, bytesToBase64(salt)],
                [VERIFIER_KEY, verifier]
            ]);
            await DataStore.del(LEGACY_HASH_KEY);
            await DataStore.del(LEGACY_ENTRIES_KEY);

            if (generation !== this.lockGeneration) return false;
            this.encryptionKey = newKey;
            this.passwords = migratedPasswords;
            this._hasMasterPassword = true;
            return true;
        } catch (err) {
            console.error("[PasswordManager] Legacy migration failed:", err);
            return false;
        }
    }

    async verifyMasterPassword(password: string): Promise<boolean> {
        const [saltB64, verifierB64] = await Promise.all([
            DataStore.get<string>(SALT_KEY),
            DataStore.get<string>(VERIFIER_KEY)
        ]);
        if (!saltB64 || !verifierB64) return false;

        try {
            const candidateKey = await this.deriveKey(password, base64ToBytes(saltB64));
            const checkObj = await this.decryptWithKey(candidateKey, verifierB64);
            return checkObj?.check === VERIFIER_PLAINTEXT;
        } catch {
            return false;
        }
    }

    private async deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
        const keyMaterial = await crypto.subtle.importKey(
            "raw",
            new TextEncoder().encode(password),
            "PBKDF2",
            false,
            ["deriveKey"]
        );
        return await crypto.subtle.deriveKey(
            {
                name: "PBKDF2",
                salt,
                iterations: PBKDF2_ITERATIONS,
                hash: "SHA-256"
            },
            keyMaterial,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"]
        );
    }

    private async computeLegacySha256Hex(password: string): Promise<string> {
        const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
        return Array.from(new Uint8Array(hashBuffer))
            .map(b => b.toString(16).padStart(2, "0"))
            .join("");
    }

    private async generateLegacyEncryptionKey(hash: string): Promise<CryptoKey> {
        const matches = hash.match(/.{1,2}/g);
        if (!matches) throw new Error("Invalid legacy hash");
        const hashBuffer = new Uint8Array(matches.map(byte => parseInt(byte, 16)));
        return await crypto.subtle.importKey(
            "raw",
            hashBuffer,
            { name: "AES-GCM" },
            false,
            ["encrypt", "decrypt"]
        );
    }

    private async encryptWithKey(key: CryptoKey, data: unknown): Promise<string> {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const dataBuffer = new TextEncoder().encode(JSON.stringify(data));

        const encryptedBuffer = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv },
            key,
            dataBuffer
        );

        const encryptedArray = new Uint8Array(encryptedBuffer);
        const combined = new Uint8Array(iv.length + encryptedArray.length);
        combined.set(iv);
        combined.set(encryptedArray, iv.length);

        return bytesToBase64(combined);
    }

    private async decryptWithKey(key: CryptoKey, encryptedData: string): Promise<any> {
        const combined = base64ToBytes(encryptedData);
        if (combined.length <= 12) throw new Error("Invalid ciphertext");

        const iv = combined.slice(0, 12);
        const encryptedArray = combined.slice(12);

        const decryptedBuffer = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv },
            key,
            encryptedArray
        );

        return JSON.parse(new TextDecoder().decode(decryptedBuffer));
    }

    async save() {
        if (!this.encryptionKey) throw new Error("Password Manager is locked");
        await DataStore.set(DATA_KEY, await this.encryptWithKey(this.encryptionKey, this.passwords));
    }

    async addPassword(entry: Omit<PasswordEntry, "id" | "createdAt" | "updatedAt">) {
        const id = crypto.randomUUID();
        const now = Date.now();
        this.passwords[id] = {
            ...entry,
            id,
            createdAt: now,
            updatedAt: now
        };
        await this.save();
    }

    async updatePassword(id: string, updates: Partial<Omit<PasswordEntry, "id" | "createdAt">>) {
        const existing = this.passwords[id];
        if (!existing) return;
        this.passwords[id] = {
            ...existing,
            ...updates,
            id,
            createdAt: existing.createdAt,
            updatedAt: Date.now()
        };
        await this.save();
    }

    async deletePassword(id: string, masterPassword: string): Promise<boolean> {
        if (!await this.verifyMasterPassword(masterPassword)) {
            return false;
        }

        delete this.passwords[id];
        await this.save();
        return true;
    }

    async generateTOTPCode(secret: string, step = Math.floor(Date.now() / 30000)): Promise<string> {
        const time = new ArrayBuffer(8);
        const view = new DataView(time);
        view.setUint32(0, Math.floor(step / 0x100000000), false);
        view.setUint32(4, step >>> 0, false);

        return await this.generateHOTP(secret, time);
    }

    private async generateHOTP(secret: string, counter: ArrayBuffer): Promise<string> {
        try {
            const secretBytes = decodeBase32(secret);
            const key = await crypto.subtle.importKey(
                "raw",
                secretBytes,
                {
                    name: "HMAC",
                    hash: { name: "SHA-1" }
                },
                false,
                ["sign"]
            );
            const signature = await crypto.subtle.sign(
                "HMAC",
                key,
                counter
            );

            const hmac = new Uint8Array(signature);
            const offset = hmac[hmac.length - 1] & 0xf;
            const code =
                ((hmac[offset] & 0x7f) << 24) |
                ((hmac[offset + 1] & 0xff) << 16) |
                ((hmac[offset + 2] & 0xff) << 8) |
                (hmac[offset + 3] & 0xff);

            return (code % 1000000).toString().padStart(6, "0");
        } catch (err) {
            console.error("Failed to generate HOTP:", err);
            return "000000";
        }
    }
}

const AddPasswordModal = ({ manager, onClose, ...props }: Modal.ModalProps & {
    manager: PasswordManager;
    onClose: () => void;
}) => {
    const [title, setTitle] = React.useState("");
    const [username, setUsername] = React.useState("");
    const [password, setPassword] = React.useState("");
    const [twoFactorSecret, setTwoFactorSecret] = React.useState("");
    const [saving, setSaving] = React.useState(false);

    return (
        <Modal.ModalRoot {...props}>
            <Modal.ModalHeader separator={false}>
                <Text variant="heading-lg/semibold">Add Password</Text>
            </Modal.ModalHeader>
            <Modal.ModalContent className="password-modal-content">
                <div className="password-modal-section">
                    <Text variant="heading-sm/medium" style={{ marginBottom: "8px" }}>Title</Text>
                    <TextInput
                        placeholder="e.g., Discord Account"
                        value={title}
                        onChange={e => setTitle(e)}
                    />
                </div>
                <div className="password-modal-separator" />
                <div className="password-modal-section">
                    <Text variant="heading-sm/medium" style={{ marginBottom: "8px" }}>Login Details</Text>
                    <Flex direction={Flex.Direction.VERTICAL as any} gap={10} {...({} as any)}>
                        <TextInput
                            placeholder="Username or Email"
                            value={username}
                            onChange={e => setUsername(e)}
                        />
                        <TextInput
                            placeholder="Password"
                            value={password}
                            onChange={e => setPassword(e)}
                            type="password"
                        />
                    </Flex>
                </div>
                <div className="password-modal-separator" />
                <div className="password-modal-section">
                    <Text variant="heading-sm/medium" style={{ marginBottom: "8px" }}>Two-Factor Authentication (Optional)</Text>
                    <TextInput
                        placeholder="2FA Secret Key (Base32)"
                        value={twoFactorSecret}
                        onChange={e => setTwoFactorSecret(e)}
                    />
                </div>
            </Modal.ModalContent>
            <Modal.ModalFooter className="password-modal-footer">
                <Flex justify={Flex.Justify.END as any} gap={10} {...({} as any)}>
                    <Button
                        color={Button.Colors.BRAND}
                        disabled={!title || !username || !password || saving}
                        onClick={async () => {
                            setSaving(true);
                            try {
                                await manager.addPassword({
                                    title,
                                    username,
                                    password,
                                    twoFactorSecret: twoFactorSecret || undefined,
                                    twoFactorType: twoFactorSecret ? "2fa_totp" : undefined
                                });
                                onClose();
                            } finally {
                                setSaving(false);
                            }
                        }}
                    >
                        Save
                    </Button>
                    <Button
                        color={Button.Colors.TRANSPARENT}
                        onClick={onClose}
                    >
                        Cancel
                    </Button>
                </Flex>
            </Modal.ModalFooter>
        </Modal.ModalRoot>
    );
};

const SetMasterPasswordModal = ({ manager, onSuccess, ...props }: Modal.ModalProps & {
    manager: PasswordManager;
    onSuccess?: () => void;
}) => {
    const [password, setPassword] = React.useState("");
    const [confirmPassword, setConfirmPassword] = React.useState("");
    const [error, setError] = React.useState("");
    const mountedRef = React.useRef(true);

    React.useEffect(() => () => { mountedRef.current = false; }, []);

    return (
        <Modal.ModalRoot {...props}>
            <Modal.ModalHeader separator={false}>
                <Text variant="heading-lg/semibold">Set Master Password</Text>
            </Modal.ModalHeader>
            <Modal.ModalContent className="password-modal-content">
                <div className="password-modal-section">
                    <Flex direction={Flex.Direction.VERTICAL as any} gap={10} {...({} as any)}>
                        <TextInput
                            placeholder="Master Password"
                            value={password}
                            onChange={e => setPassword(e)}
                            type="password"
                        />
                        <TextInput
                            placeholder="Confirm Master Password"
                            value={confirmPassword}
                            onChange={e => setConfirmPassword(e)}
                            type="password"
                        />
                        {error && <Text color="danger">{error}</Text>}
                    </Flex>
                </div>
            </Modal.ModalContent>
            <Modal.ModalFooter className="password-modal-footer">
                <Flex justify={Flex.Justify.END as any} gap={10} {...({} as any)}>
                    <Button
                        color={Button.Colors.BRAND}
                        disabled={!password || !confirmPassword}
                        onClick={async () => {
                            if (password !== confirmPassword) {
                                setError("Passwords don't match!");
                                return;
                            }
                            await manager.setMasterPassword(password);
                            if (!mountedRef.current) return;
                            onSuccess?.();
                            props.onClose();
                        }}
                    >
                        Save
                    </Button>
                    <Button
                        color={Button.Colors.TRANSPARENT}
                        onClick={props.onClose}
                    >
                        Cancel
                    </Button>
                </Flex>
            </Modal.ModalFooter>
        </Modal.ModalRoot>
    );
};

const DeletePasswordModal = ({
    manager,
    passwordId,
    passwordTitle,
    onSuccess,
    ...props
}: Modal.ModalProps & {
    manager: PasswordManager;
    passwordId: string;
    passwordTitle: string;
    onSuccess: () => void;
}) => {
    const [masterPassword, setMasterPassword] = React.useState("");
    const [error, setError] = React.useState("");
    const mountedRef = React.useRef(true);

    React.useEffect(() => () => { mountedRef.current = false; }, []);

    return (
        <Modal.ModalRoot {...props}>
            <Modal.ModalHeader separator={false}>
                <Text variant="heading-lg/semibold">Delete Password</Text>
            </Modal.ModalHeader>
            <Modal.ModalContent className="password-modal-content">
                <div className="password-modal-section">
                    <Text>Are you sure you want to delete "{passwordTitle}"?</Text>
                    <Text>Enter your master password to confirm:</Text>
                    <TextInput
                        placeholder="Master Password"
                        value={masterPassword}
                        onChange={e => setMasterPassword(e)}
                        type="password"
                    />
                    {error && <Text color="danger">{error}</Text>}
                </div>
            </Modal.ModalContent>
            <Modal.ModalFooter className="password-modal-footer">
                <Flex justify={Flex.Justify.END as any} gap={10} {...({} as any)}>
                    <Button
                        color={Button.Colors.RED}
                        disabled={!masterPassword}
                        onClick={async () => {
                            const success = await manager.deletePassword(passwordId, masterPassword);
                            if (!mountedRef.current) return;
                            if (success) {
                                onSuccess();
                                props.onClose();
                            } else {
                                setError("Incorrect master password");
                            }
                        }}
                    >
                        Delete
                    </Button>
                    <Button
                        color={Button.Colors.TRANSPARENT}
                        onClick={props.onClose}
                    >
                        Cancel
                    </Button>
                </Flex>
            </Modal.ModalFooter>
        </Modal.ModalRoot>
    );
};

const ViewPasswordModal = ({
    manager,
    entry,
    ...props
}: Modal.ModalProps & {
    manager: PasswordManager;
    entry: PasswordEntry;
}) => {
    const [masterPassword, setMasterPassword] = React.useState("");
    const [showPassword, setShowPassword] = React.useState(false);
    const [error, setError] = React.useState("");
    const mountedRef = React.useRef(true);

    React.useEffect(() => () => { mountedRef.current = false; }, []);

    const verifyAndShow = async () => {
        const isValid = await manager.verifyMasterPassword(masterPassword);
        if (!mountedRef.current) return;
        if (isValid) {
            setShowPassword(true);
        } else {
            setError("Incorrect master password");
        }
    };

    return (
        <Modal.ModalRoot {...props}>
            <Modal.ModalHeader separator={false}>
                <Text variant="heading-lg/semibold">View Password for {entry.title}</Text>
            </Modal.ModalHeader>
            <Modal.ModalContent className="password-modal-content">
                <div className="password-modal-section">
                    {!showPassword ? (
                        <>
                            <Text>Enter your master password to view:</Text>
                            <TextInput
                                placeholder="Master Password"
                                value={masterPassword}
                                onChange={e => setMasterPassword(e)}
                                type="password"
                            />
                            {error && <Text color="danger">{error}</Text>}
                        </>
                    ) : (
                        <Flex direction={Flex.Direction.VERTICAL as any} gap={10} {...({} as any)}>
                            <div className="password-view-section">
                                <Text variant="heading-sm/medium">Username</Text>
                                <Text>{entry.username}</Text>
                            </div>
                            <div className="password-view-section">
                                <Text variant="heading-sm/medium">Password</Text>
                                <Text>{entry.password}</Text>
                            </div>
                            {entry.twoFactorSecret && (
                                <div className="password-view-section">
                                    <Text variant="heading-sm/medium">2FA Secret</Text>
                                    <Text>{entry.twoFactorSecret}</Text>
                                </div>
                            )}
                        </Flex>
                    )}
                </div>
            </Modal.ModalContent>
            <Modal.ModalFooter className="password-modal-footer">
                <Flex justify={Flex.Justify.END as any} gap={10} {...({} as any)}>
                    {!showPassword ? (
                        <Button
                            color={Button.Colors.BRAND}
                            disabled={!masterPassword}
                            onClick={verifyAndShow}
                        >
                            View
                        </Button>
                    ) : (
                        <Button
                            color={Button.Colors.BRAND}
                            onClick={props.onClose}
                        >
                            Close
                        </Button>
                    )}
                    <Button
                        color={Button.Colors.TRANSPARENT}
                        onClick={props.onClose}
                    >
                        Cancel
                    </Button>
                </Flex>
            </Modal.ModalFooter>
        </Modal.ModalRoot>
    );
};

const PasswordEntryComponent = ({ entry, manager, onDelete }: {
    entry: PasswordEntry;
    manager: PasswordManager;
    onDelete: () => void;
}) => {
    const [totpCode, setTotpCode] = React.useState<string>("");
    const [totpRemaining, setTotpRemaining] = React.useState<number>(() => 30 - (Math.floor(Date.now() / 1000) % 30));

    React.useEffect(() => {
        if (entry.twoFactorSecret && entry.twoFactorType === "2fa_totp") {
            let cancelled = false;
            let lastStep = -1;
            const updateCode = async () => {
                const now = Date.now();
                setTotpRemaining(30 - (Math.floor(now / 1000) % 30));
                const step = Math.floor(now / 30000);
                if (step === lastStep) return;
                lastStep = step;
                const code = await manager.generateTOTPCode(entry.twoFactorSecret!, step);
                if (cancelled) return;
                setTotpCode(code);
            };
            void updateCode();
            const interval = setInterval(() => void updateCode(), 1000);
            return () => { cancelled = true; clearInterval(interval); };
        }
    }, [entry.twoFactorSecret, entry.twoFactorType, manager]);

    const copyToClipboard = async (text: string) => {
        if (!manager.isUnlocked) return;
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const textarea = document.createElement("textarea");
            textarea.value = text;
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand("copy");
            document.body.removeChild(textarea);
        }
    };

    return (
        <div className="password-entry" key={entry.id}>
            <div>
                <Text variant="heading-sm/medium">{entry.title}</Text>
                <Text>{entry.username}</Text>
            </div>
            <div className="password-actions">
                <Button
                    size={Button.Sizes.SMALL}
                    color={Button.Colors.BRAND}
                    onClick={() => {
                        Modal.openModal((props: any) => (
                            <ViewPasswordModal
                                {...props}
                                manager={manager}
                                entry={entry}
                            />
                        ) as any);
                    }}
                >
                    View
                </Button>
                <Button
                    size={Button.Sizes.SMALL}
                    onClick={() => copyToClipboard(entry.password)}
                >
                    Copy Password
                </Button>
                {totpCode && (
                    <Button
                        size={Button.Sizes.SMALL}
                        onClick={() => copyToClipboard(totpCode)}
                    >
                        2FA: {totpCode} ({totpRemaining}s)
                    </Button>
                )}
                <Button
                    size={Button.Sizes.SMALL}
                    color={Button.Colors.RED}
                    onClick={() => {
                        Modal.openModal((props: any) => (
                            <DeletePasswordModal
                                {...props}
                                manager={manager}
                                passwordId={entry.id}
                                passwordTitle={entry.title}
                                onSuccess={onDelete}
                            />
                        ) as any);
                    }}
                >
                    Delete
                </Button>
            </div>
        </div>
    );
};

class PasswordManagerUI {
    private manager: PasswordManager;
    private forceUpdate: () => void;

    constructor(manager: PasswordManager) {
        this.manager = manager;
        this.forceUpdate = () => { };
    }

    render = () => {
        const [, setUpdateKey] = React.useState({});
        const [unlockPassword, setUnlockPassword] = React.useState("");
        const [unlockError, setUnlockError] = React.useState("");
        const [unlocking, setUnlocking] = React.useState(false);
        this.forceUpdate = () => setUpdateKey({});

        if (!this.manager.hasMasterPassword) {
            return (
                <div className="password-manager-container">
                    <Flex direction={Flex.Direction.VERTICAL as any} gap={10} {...({} as any)}>
                        <Text variant="heading-lg/semibold">Password Manager Setup</Text>
                        <Text>Please set a master password to start using the password manager.</Text>
                        <Button
                            onClick={() => {
                                Modal.openModal((props: any) => (
                                    <SetMasterPasswordModal
                                        {...props}
                                        manager={this.manager}
                                        onSuccess={() => {
                                            this.forceUpdate();
                                        }}
                                    />
                                ) as any);
                            }}
                        >
                            Set Master Password
                        </Button>
                    </Flex>
                </div>
            );
        }

        if (!this.manager.isUnlocked) {
            const handleUnlock = async () => {
                if (!unlockPassword || unlocking) return;
                setUnlocking(true);
                setUnlockError("");
                try {
                    const ok = await this.manager.unlock(unlockPassword);
                    if (ok) {
                        setUnlockPassword("");
                        this.forceUpdate();
                    } else {
                        setUnlockError("Incorrect master password");
                    }
                } finally {
                    setUnlocking(false);
                }
            };

            return (
                <div className="password-manager-container">
                    <Flex direction={Flex.Direction.VERTICAL as any} gap={10} {...({} as any)}>
                        <Text variant="heading-lg/semibold">Password Manager Locked</Text>
                        <Text>Enter your master password to unlock your saved passwords.</Text>
                        <TextInput
                            placeholder="Master Password"
                            value={unlockPassword}
                            onChange={e => setUnlockPassword(e)}
                            onKeyDown={e => {
                                if (e.key === "Enter") void handleUnlock();
                            }}
                            type="password"
                        />
                        {unlockError && <Text color="danger">{unlockError}</Text>}
                        <Button
                            color={Button.Colors.BRAND}
                            disabled={!unlockPassword || unlocking}
                            onClick={handleUnlock}
                        >
                            {unlocking ? "Unlocking..." : "Unlock"}
                        </Button>
                    </Flex>
                </div>
            );
        }

        return (
            <div className="password-manager-container">
                <Flex {...({ justify: Flex.Justify.BETWEEN as any, align: Flex.Align.CENTER as any } as any)}>
                    <Text variant="heading-lg/semibold">Password Manager</Text>
                    <Flex gap={8} {...({} as any)}>
                        <Button
                            onClick={() => {
                                Modal.openModal((props: any) => (
                                    <AddPasswordModal
                                        {...props}
                                        manager={this.manager}
                                        onClose={() => {
                                            props.onClose();
                                            this.forceUpdate();
                                        }}
                                    />
                                ) as any);
                            }}
                        >
                            Add Password
                        </Button>
                        <Button
                            color={Button.Colors.PRIMARY}
                            onClick={() => {
                                this.manager.lock();
                                this.forceUpdate();
                            }}
                        >
                            Lock
                        </Button>
                    </Flex>
                </Flex>
                {Object.values(this.manager.passwords).map(entry => (
                    <PasswordEntryComponent
                        key={entry.id}
                        entry={entry}
                        manager={this.manager}
                        onDelete={this.forceUpdate}
                    />
                ))}
            </div>
        );
    };
}

export default definePlugin({
    id: "PasswordManager",
    name: "PasswordManager",
    description: "Securely store and manage your passwords",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.x2b],
    managedStyle,

    stopped: false,
    passwordManager: null as PasswordManager | null,
    ui: null as PasswordManagerUI | null,

    async start() {
        this.stopped = false;
        const manager = new PasswordManager();
        this.passwordManager = manager;
        await manager.init();
        if (this.stopped || !(this as any).started || this.passwordManager !== manager) {
            manager.lock();
            return;
        }
        this.ui = new PasswordManagerUI(manager);

        const { customEntries } = SettingsPlugin;
        if (customEntries) {
            const customEntry = {
                key: "passwordManager",
                title: "Password Manager",
                Component: () => this.ui?.render() ?? null,
                Icon: LockIcon
            };
            const existingIndex = customEntries.findIndex(entry => entry.key === "passwordManager");
            if (existingIndex !== -1) customEntries[existingIndex] = customEntry;
            else customEntries.push(customEntry);
        }
    },

    stop() {
        this.stopped = true;
        const { customEntries } = SettingsPlugin;
        const entry = customEntries.findIndex(entry => entry.key === "passwordManager");
        if (entry !== -1) customEntries.splice(entry, 1);

        this.passwordManager?.lock();
        this.passwordManager = null;
        this.ui = null;
    }
});
