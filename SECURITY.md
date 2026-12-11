# Security

## Reporting

Please don't open a public issue for a vulnerability. Use GitHub's private reporting:
**Security → Report a vulnerability** on https://github.com/bossartemii/lampo. You'll get an answer within a week.

## What matters most

- **Lampo Cloud** (`mcp/server.js` in HTTP mode): anything that reads files from the server, reaches its
  network, bypasses the watermark or payments, or leaks keys.
- **Specs are data, not code**: Lampo never evaluates a spec as JavaScript. Report any way a spec can run code.

## How the cloud treats specs

- Media must be `https://` URLs or `data:` URIs; local paths are refused.
- The server downloads media itself: 40 MB cap (`LAMPO_MEDIA_MAX_MB`), 20 s timeout, at most 4 redirects,
  and private or internal addresses are refused at connect time on every hop (IP literals included).
- Request bodies are capped at 1 MiB; anonymous use is rate-limited and watermarked.
- Rendered files are served through signed links that expire.
