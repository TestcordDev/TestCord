/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useRef, useState } from "@webpack/common";

/** Object URL that is revoked when replaced and when the component unmounts. */
export function useObjectUrl() {
    const [url, setUrl] = useState<string>();
    const current = useRef<string | undefined>(undefined);

    const update = (blob: Blob | null) => {
        if (current.current) URL.revokeObjectURL(current.current);
        current.current = blob ? URL.createObjectURL(blob) : undefined;
        setUrl(current.current);
    };

    useEffect(() => () => {
        if (current.current) URL.revokeObjectURL(current.current);
    }, []);

    return [url, update] as const;
}

/** Only pass values whose identity changes when the value really changes (state or useMemo), never fresh object literals. */
export function useDebounced<T>(value: T, ms: number): T {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), ms);
        return () => clearTimeout(timer);
    }, [value, ms]);
    return debounced;
}
