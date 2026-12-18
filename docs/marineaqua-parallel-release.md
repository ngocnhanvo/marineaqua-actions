# Marine Aqua production build parity

The build uses the Aqua Thanh Xuân release contract without copying its
WordPress data, credentials, repository, or host. Marine accepts only
marine-aqua.vn and admin.marine-aqua.vn. It keeps its compiled WordPress
sitemap, robots.txt, and llms.txt in every release.

The signed preflight overlaps dependency/cache setup. After Astro builds,
signed prepare and cleanup run concurrently with ZIP creation and FTPS.
ZIPs at least 1,000,000 bytes use four FTPS transfers with single-file fallback.
The signed PHP receiver merges and verifies the SHA-256 before any live swap.
A private previous-release snapshot is retained for rollback; access is not
published on the website. No raw .env is included.

Rollout order: validate offline against the exact PHP commit, release only
the PHP receiver, require its signed parallel capability, then use the same
production Build Website entry point to benchmark a warm cached build.
