import type { MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";

/** The API only returns JSON/SSE, so nothing it sends should ever be rendered, framed or scripted. */
const apiBaseHeaders = secureHeaders({
  contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
  strictTransportSecurity: "max-age=63072000; includeSubDomains",
  referrerPolicy: "strict-origin-when-cross-origin",
  crossOriginOpenerPolicy: "same-origin",
  crossOriginResourcePolicy: "same-origin",
  xFrameOptions: "DENY",
  permissionsPolicy: { camera: [], microphone: [], geolocation: [], payment: [] },
});

/**
 * The API's security headers, with one allowance: a route that sends `Referrer-Policy` itself keeps its own value. A shared link is its own key, and its answer says `no-referrer` (the default here
 * lets the address go on to a site on the same origin or to a secure one, which for such a link is too much).
 */
export const apiSecurityHeaders: MiddlewareHandler = async (c, next) => {
  let own: string | null = null;
  await apiBaseHeaders(c, async () => {
    await next();
    own = c.res.headers.get("Referrer-Policy");
  });
  if (own) c.res.headers.set("Referrer-Policy", own);
};

/** Nothing in the answer may be kept by a browser or a cache: set after the route has answered, whatever it answered. A route that already said `no-store` (`private, no-store`) keeps its words. */
export const noStore: MiddlewareHandler = async (c, next) => {
  await next();
  if (!/no-store/.test(c.res.headers.get("Cache-Control") ?? "")) c.header("Cache-Control", "no-store");
};

/**
 * The MCP server's own HTML pages (src/mcp/oauth.ts: sign-in, consent): they can never be framed (a consent button under someone else's page), load nothing from elsewhere and post only to
 * themselves. Only the headers named here are sent (the API's set above is for JSON, not pages).
 */
export const pageSecurityHeaders = secureHeaders({
  contentSecurityPolicy: { defaultSrc: ["'none'"], styleSrc: ["'unsafe-inline'"], imgSrc: ["'self'", "data:"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
  xFrameOptions: "DENY",
  // same-origin, not no-referrer: with no-referrer a browser sends "Origin: null" on the form post, and the post is then refused as cross-site; the app still gets no referrer
  referrerPolicy: "same-origin",
  xContentTypeOptions: true,
  crossOriginResourcePolicy: false,
  crossOriginOpenerPolicy: false,
  originAgentCluster: false,
  strictTransportSecurity: false,
  xDnsPrefetchControl: false,
  xDownloadOptions: false,
  xPermittedCrossDomainPolicies: false,
  xXssProtection: false,
  removePoweredBy: false,
});

/**
 * A link that is its own key (a shared report, a shared scan) is a credential: whoever reads a log line must not be able to open the page with it. The address as logged has the token cut out.
 * `/s/a/<token>` is the page a report's link opens (the browser asks the API with the same token, `/api/v1/audit/shared/<token>`).
 */
const TOKEN_PATHS: readonly RegExp[] = [/^(\/api\/v1\/audit\/shared\/)[^/]+/, /^(\/api\/v1\/litscan\/shared\/)[^/]+/, /^(\/s\/a\/)[^/]+/];
export function redactPath(path: string): string {
  for (const re of TOKEN_PATHS) if (re.test(path)) return path.replace(re, "$1:token");
  return path;
}

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export type LogLine = {
  level: "info" | "warn" | "error";
  msg: "request";
  requestId: string;
  method: string;
  /** Path only. Query strings carry user search text and OAuth codes, so they are never logged. */
  path: string;
  status: number;
  ms: number;
  cfRay?: string;
};

/**
 * Gives every request an id (echoed in `X-Request-Id` so a user can quote it in a bug report), then writes one structured
 * JSON log line per request. Logs never include query strings, cookies, headers or bodies.
 */
export function requestLog(write: (line: LogLine) => void = (l) => console.log(JSON.stringify(l))): MiddlewareHandler {
  return async (c, next) => {
    const supplied = c.req.header("x-request-id");
    const requestId = supplied && REQUEST_ID.test(supplied) ? supplied : crypto.randomUUID();
    c.set("requestId", requestId);
    const started = Date.now();
    try {
      await next();
    } finally {
      const status = c.res.status;
      c.res.headers.set("X-Request-Id", requestId);
      write({
        level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
        msg: "request",
        requestId,
        method: c.req.method,
        path: redactPath(new URL(c.req.url).pathname),
        status,
        ms: Date.now() - started,
        cfRay: c.req.header("cf-ray"),
      });
    }
  };
}
