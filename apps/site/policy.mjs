// What zuna.chat allows itself, for build.mjs to put in each page and site-check.mjs to serve them with.

/** In a meta tag, so it goes wherever the pages are served. A meta tag can't hold frame-ancestors. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  // A download button asks GitHub for the latest release when it's pressed (downloads.ts).
  "connect-src 'self' https://api.github.com",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** What the server sends with every page, as "Hosting" in docs/SITE.md asks. */
export const HEADERS = {
  "content-security-policy": `${CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`,
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};
