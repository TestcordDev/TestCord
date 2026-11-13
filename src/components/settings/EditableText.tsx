/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Text } from "@components/Text";
import { React, useEffect, useRef, useState } from "@webpack/common";

interface EditableTextProps {
    value: string;
    onChange: (newValue: string) => void;
    className?: string;
}

export function EditableText({ value, onChange, className }: EditableTextProps) {
    const [editing, setEditing] = useState(false);
    const [tempValue, setTempValue] = useState(value);
    const inputRef = useRef<HTMLInputElement>(null);
    const skipBlurCommitRef = useRef(false);

    useEffect(() => {
        if (!editing) {
            setTempValue(value);
        } else if (inputRef.current) {
            inputRef.current.focus();
        }
    }, [editing, value]);

    return editing ? (
        <input
            ref={inputRef}
            className={className}
            value={tempValue}
            onChange={e => setTempValue(e.target.value)}
            onBlur={() => {
                if (skipBlurCommitRef.current) {
                    skipBlurCommitRef.current = false;
                    return;
                }
                setEditing(false);
                onChange(tempValue);
            }}
            onKeyDown={e => {
                if (e.key === "Enter") {
                    skipBlurCommitRef.current = true;
                    setEditing(false);
                    onChange(tempValue);
                } else if (e.key === "Escape") {
                    skipBlurCommitRef.current = true;
                    setTempValue(value);
                    setEditing(false);
                }
            }}
        />
    ) : (
        <Text
            className={className}
            onClick={() => {
                skipBlurCommitRef.current = false;
                setTempValue(value);
                setEditing(true);
            }}
            style={{ cursor: "pointer" }}
        >
            {value}
        </Text>
    );
}
