# Storefront GA4: launch and reporting

The storefront uses the boolean `GA4_ENABLED` switch in `apps/storefront/wrangler.production.jsonc`. It defaults to `false`; the public Measurement ID `G-NTPT0R6Y60` does not enable analytics on its own. Keep the switch off until both gates below pass.

## Owner launch gates

1. In GA4, go to **Admin → Data streams → Web**, select the `https://thichmacdep.com.vn` stream with ID **`G-NTPT0R6Y60`**, and confirm **Enhanced Measurement is OFF**. Do not rely on disabling only automatic page views: site search and outbound click capture could expose search terms or prefilled Messenger URLs. Do not attach additional tags or destinations. Record the confirmation and time.
2. Run the offline regression suite, then both controlled **real tag** checks below. If a check fails, inspection is incomplete, or the real tag cannot be obtained or exercised without collection egress, **leave production off**.

From the repository root, with dependencies installed from the lockfile, use supported Node (CI uses Node 24; native `WebSocket` required), the repo-pinned pnpm, and current Google Chrome with headless and DevTools support. If Chrome isn't in a standard location, set `CHROME_PATH` to its absolute executable path. The local catalog regression needs loopback ports and Wrangler's local D1 tooling. The controlled test also needs loopback ports and `curl` with HTTPS access to the static loader only; it needs no Google credentials, Cloudflare account, or production access.

```sh
pnpm test:storefront && pnpm test:storefront:ssr && pnpm test:storefront:proxy && pnpm test:storefront:browser
```

Stop on the first failure. The browser checks must execute, not skip. The default browser suite uses an offline tag stub for the analytics scenario; it proves storefront wiring, not Google's runtime behavior.

For the real check, run the following in a subshell from the repository root. Download the fresh script for the exact stream directly from the static loader. Do not follow redirects, send cookies or a referrer, use a hand-edited script, or fetch any collection URL.

```sh
(
  set -eu
  tag="$(mktemp "${TMPDIR:-/tmp}/storefront-ga4-tag.XXXXXX")"
  trap 'rm -f "$tag"' EXIT
  curl -q --fail --silent --show-error --proto '=https' --max-time 30 \
    --output "$tag" 'https://www.googletagmanager.com/gtag/js?id=G-NTPT0R6Y60'
  STOREFRONT_GA4_REAL_TAG="$tag" \
    node --test --test-force-exit --test-name-pattern='^controlled real GA4 tag privacy boundary$' tests/storefront-browser.test.mjs
  STOREFRONT_GA4_REAL_TAG="$tag" STOREFRONT_GA4_COLLECTOR_FAILURE=1 \
    node --test --test-force-exit --test-name-pattern='^controlled real GA4 tag privacy boundary$' tests/storefront-browser.test.mjs
)
```

Require the named **controlled real GA4 tag privacy boundary** test to execute and pass in both modes. It serves the actual built Worker at the canonical HTTPS origin through DevTools request fulfillment (no public navigation), with synthetic catalog data and the same analytics bindings as production except for the fixture-only switch. Consent is granted through the real UI. The browser serves the downloaded loader bytes for the exact tag URL. The normal mode inspects collection and simulates a successful response locally; the failure mode aborts collection and inspects the tag's fallback attempt. Neither mode forwards collection. A deny-all loopback proxy and blocked external name resolution backstop interception, including other browser targets. If a run is interrupted by a Chrome connection error, rerun that mode on its own; it must pass before launch. Never allow a hit through to make the test pass.

The check inspects attempted initialization, engagement/lifecycle, search and other SPA navigation, copy, Messenger, and fixed product-detail TikTok profile clicks: URL/query, request bodies, and the HTTP `Referer` exposed by interception (and network headers when available). It deliberately seeds private-looking location/fragment, search, campaign, referrer, clipboard text, and prefilled Messenger URL values. Expect only synthetic locations, no raw private values, outbound URLs, or HTTP referrer, one page view per eligible visit, and no new attempts after route exclusion or withdrawal, including visibility changes and pagehide. The TikTok event must include the stable `product_id` and no `chat_channel`. It does not test ingestion, dashboards, or what a server would return to an allowed collection request. Record the date, revision, Chrome version, stream settings and test result; a blocked or inconclusive run is not launch approval.

## Switch off and recheck

To launch after verification, change `GA4_ENABLED` to `true` in the storefront production config, merge the change into `main`, and manually run **Deploy production** through [GitHub Actions](production-ci.md). On the live storefront, verify the tag stays unloaded before opt-in. Then allow analytics, open a product, and check **Reports → Realtime** on the GA4 property for page and product events. If verification fails, roll back.

To roll back, set `GA4_ENABLED: false` in the storefront production config and authorize a manual rollout using the same reviewed deployment process. Verify a fresh browser load has no tag, queue or analytics cookie created even with a previously saved opt-in. Enabled SSR HTML is marked non-cacheable, but an already-open document can retain its prior configuration and loaded tag until it reloads or closes; switching off does not recall in-flight or historical hits or remotely clear browser cookies. Visitors can withdraw via storefront analytics settings. Reconfirm Enhanced Measurement is off and rerun both checks before enabling again after changes to the stream, tagging settings, or collection code.

## Device traffic, contact intent, and profile clicks

- In GA4 **Reports → Tech → Tech details** (or a free-form Exploration), use the native **Device category** dimension and **Sessions** metric for the same date range, filtered to the storefront web stream if the property has others. Compare `desktop : mobile` as `desktop sessions : mobile sessions`. For each category's share of measured traffic, divide its Sessions by all selected storefront Sessions; show tablet separately, not as mobile. If reporting a desktop/mobile-only split, divide each by `desktop + mobile` and label tablet/other as excluded. Show no ratio if mobile Sessions is zero. These are sessions from measured, opted-in traffic, not all visits, unique people, or a census of browsers. No custom device dimension is needed.
- Use **Event name** and **Event count** to compare `page_view`, `view_item` (stable `item_id`), `inquiry_copy` (successful clipboard write), and `outbound_chat` (Messenger or Instagram chat link activation). Copy and chat show contact **intent**, not conversations sent, completed sales, or purchases.
- Report `tiktok_profile_click` separately. It counts activation of the fixed TikTok profile CTA on product detail, not other social links, a confirmed TikTok visit, or a chat.
- If breakdowns are useful, the owner can optionally register event-scoped custom dimensions under **Admin → Custom definitions** for `product_id` (copy, chat, or TikTok clicks) and `chat_channel` (chat only); `view_item` already uses the built-in item ID. Custom dimensions are not retroactive. Never create dimensions for clipboard text, search terms, or outbound URLs.
