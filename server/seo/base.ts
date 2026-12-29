// Values other SEO files use while they load. This file imports nothing, so they are always ready,
// whichever file is loaded first (gateway, workflows and SEO import each other).
export const fail = (message: string, status = 409) => Object.assign(new Error(message), { status, safe: true });
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

// How SEO reaches the workspace's own tools. The gateway hands these over when it loads, so SEO
// doesn't import the gateway (which itself imports SEO).
type Gateway = Pick<typeof import("../gateway.js"), "callGatewayTool" | "gatewayTools">;
let given: Gateway | undefined;
export const useGateway = (g: Gateway) => void (given = g);
export const gateway = (): Gateway => {
  if (!given) throw new Error("The gateway hasn't loaded yet.");
  return given;
};
