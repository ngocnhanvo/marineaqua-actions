# Marine Aqua warm build port

Aqua reference: Actions 6c704e6e715aeafbc2853a5640364bc768eabad3, Astro compile prefetch.
Marine already has exact-lock dependency restore, content-key Astro cache,
parallel signed preflight, single-file Python FTPS, and signed image/static
reuse. Warm reference is production run 50235392009: dependency and Astro
cache hit, Astro build 28 seconds, Products 3.763 seconds (0 changed);
upload step 14 seconds and activation step 10 seconds. The prior cold run is
not a suitable baseline for the prefetch change.

This port starts warm Info/Page/Product/TablePress reads when compilation
starts, bound to Marine's exact endpoints and pagination policy. It skips
cold/cacheAll/disabled-WooCommerce work, avoids Preview and later cursor
prefetch, and re-enters the original loader with normal retry on an early
failure. The signed deployment and rollback remain unchanged. Setting
MARINEAQUA_COMPILE_PREFETCH_ENABLED=false disables the port without changing
cache data. Capture the START count and HITs along with compile seconds,
product change count/cache source, upload and activation separately.

Build requests must use the verified marine-aqua.com domain. The production
workflow still verifies this value against ENV_FILE and uses its existing
signed target checks. No .io.vn fallback or TLS bypass is permitted. Do not
copy Aqua's multi-chunk uploader into Marine's distinct release protocol
without a verified PHP receiver and transport/rollback exercise.
