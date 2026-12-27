export type HostVersion = number[];

export function parseHostVersion(value: string): HostVersion {
    const parts = value.split(".");
    if (!parts.length || parts.some(part => !/^\d+$/.test(part))) {
        throw new Error(`Invalid desktop version: ${value}`);
    }
    const version = parts.map(Number);
    if (version.some(part => !Number.isSafeInteger(part) || part < 0)) {
        throw new Error(`Invalid desktop version: ${value}`);
    }
    return version;
}

export function compareHostVersions(left: readonly number[], right: readonly number[]) {
    if (!left.length || !right.length || [...left, ...right].some(part => !Number.isSafeInteger(part) || part < 0)) {
        throw new Error("Invalid desktop version.");
    }
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index++) {
        const difference = (left[index] ?? 0) - (right[index] ?? 0);
        if (difference) {
            return Math.sign(difference);
        }
    }
    return 0;
}
