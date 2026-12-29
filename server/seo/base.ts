// Values other SEO files use while they load. This file imports nothing, so they are always ready,
// whichever file is loaded first (gateway, workflows and SEO import each other).
export const fail = (message: string, status = 409) => Object.assign(new Error(message), { status, safe: true });
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
