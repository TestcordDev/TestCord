export interface TestcordAdmin {
    name: string;
    id: bigint;
}
export declare const TestcordAdmins: Readonly<{
    x2b: {
        name: string;
        id: bigint;
    };
    x2b2: {
        name: string;
        id: bigint;
    };
    nnenaza: {
        name: string;
        id: bigint;
    };
    xxx: {
        name: string;
        id: bigint;
    };
    kiara: {
        name: string;
        id: bigint;
    };
    DemonBoobs: {
        name: string;
        id: bigint;
    };
    mixi: {
        name: string;
        id: bigint;
    };
    dxrx99: {
        name: string;
        id: bigint;
    };
}>;
export declare const TestcordOwners: Readonly<{
    x2b: {
        name: string;
        id: bigint;
    };
    nnenaza: {
        name: string;
        id: bigint;
    };
    xxx: {
        name: string;
        id: bigint;
    };
    kiara: {
        name: string;
        id: bigint;
    };
    DemonBoobs: {
        name: string;
        id: bigint;
    };
    mixi: {
        name: string;
        id: bigint;
    };
    dxrx99: {
        name: string;
        id: bigint;
    };
}>;
export declare const TestcordDevelopers: Readonly<{
    x2b: {
        name: string;
        id: bigint;
    };
    x2b2: {
        name: string;
        id: bigint;
    };
    nnenaza: {
        name: string;
        id: bigint;
    };
    xxx: {
        name: string;
        id: bigint;
    };
    kiara: {
        name: string;
        id: bigint;
    };
    DemonBoobs: {
        name: string;
        id: bigint;
    };
    racify: {
        name: string;
        id: bigint;
    };
    mixi: {
        name: string;
        id: bigint;
    };
    dxrx99: {
        name: string;
        id: bigint;
    };
}>;
export declare const TestcordAdminsById: Record<string, TestcordAdmin>;
export declare const TestcordOwnersById: Record<string, TestcordAdmin>;
export declare const TestcordDevelopersById: Record<string, TestcordAdmin>;
export declare function isTestcordAdmin(userId: string): boolean;
export declare function isTestcordOwner(userId: string): boolean;
export declare function isTestcordDeveloper(userId: string): boolean;
