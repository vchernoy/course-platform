# One fixed Python loop inside a real local Course Platform reader (#383)

**Research only. This is not a production execution feature or an approval to deploy it.** These files materialize a temporary Next.js application from the real Course Platform source, with a disposable route, a synthetic source registry, and an independently reviewed private ActiveMD WASI package. Nothing is installed into Course Platform's actual runtime dependencies. No live source, trust allowlist, domain, reader route, server authentication or production CSP changes. There are no binaries, runtime archives, account data or screenshots in this PR. The existing #383 implementation/activation issue remains open.

## What is actually integrated

The fixture renders Course Platform's unmodified `SiteFrame`, `SitePageArticle`, `compileSitePageMdx`, source resolver, page access checks, `LegacyInputsProvider` and site styles using Next's real server rendering and React hydration. The four-line Python fence is an ordinary literal Markdown block, still readable with JS disabled. The separate host-owned runner control is mounted **only** after all of the following checks: one fixed synthetic site/page identity, the exact authored MDX digest, its public/open reader view, and the real `approvedPythonSite` source-resolution policy supplied with a **test-only** approval for the synthetic self source. A different page or source, query flag or altered MDX cannot mount the control. No document can declare a new runnable component or pass arbitrary source/asset locations to the runner. The synthetic site's static fence stays plain; existing production Python syntax highlighting remains independent and unchanged.

This is the real reader component/render/hydrate path, **not** the deployed reader's URL, layout, middleware, CDN or Clerk session. A disposable root layout deliberately omits Clerk/telemetry; signed-in/out branches use explicit synthetic reader structs and a host-only HttpOnly SameSite=Strict cookie. No real account is used. Other repository routes are not part of this test. The development server binds only to loopback and must not be exposed. The test-only config enforces a narrow CSP on the fixture route (Next development requires inline bootstrap/eval and local HMR), not a recommended production parent policy.

The runner module is the exact private packed export from reviewed upstream ActiveMD [#724](https://github.com/vchernoy/active-md/pull/724) / [#727](https://github.com/vchernoy/active-md/pull/727), at merge `f6b27480477a88381ef63e940a2370ee0dac9e84`. The only runtime import happens on explicit Run, after n is an integer in 0..100. The host sends the fixed authored four-line source, n, an empty fixture, and `lesson-values-v1`. The package's strict own-key/descriptor snapshot, exact source and dedicated-loopback mode remain unchanged. The asset server uses the reviewed `dedicatedRequest` and `loadPythonAssets` export for exactly three immutable, hash-checked bodies. This is a cross-site boundary, not just a worker or a different port on the same site: `http://localhost:4319` parent to `http://127.0.0.1:<ephemeral>` assets. The opaque iframe has `sandbox=allow-scripts` and no-referrer; its response contains its own hash-only script policy, `connect-src 'none'`, frame-ancestors exact parent, and a blob Worker. No document input, cookie, real user state or backend is available there. The fixture blocks external browser requests and asserts that none were attempted in its JS-enabled reader tests.

The host controls are React (not a document-controlled script). Run/Stop/Reset and pagehide/unmount cancellation use the actual package API and discard obsolete promises. The replay helper is copied verbatim by the materializer from upstream's pure prefix; values are recorded **before** each line and replayed only after an actual run. They are not live debugger steps or trustworthy grading evidence. No input/output/replay persistence or sharing is added. The ordinary private package also has a legacy generic research line-only API; the **trusted fixture** never exposes it as a document API or input, but arbitrary JavaScript already running in the trusted parent can import a publicly reachable local module. Source approval is not a defense against parent-origin compromise. Production packaging must narrow the exposed entry point further before activation.

## Reproduction

Use an isolated local workspace with no accounts/secrets. Start from Course Platform main `5d5f012646b7dd47c73c210e179cee381cec4e32` (or review/retest a newer checkout; the experiment was verified against this source). 14 key reader/renderer/trust/styles/package-file blobs were independently matched to this revision. Use reviewed ActiveMD merge `f6b27480477a88381ef63e940a2370ee0dac9e84`; the script rejects differences in its experimental subtree and source-build recipe. Node 22 is the repository CI target; tested locally with Node 24.24.0, Next 16.5.3, CP's unchanged ActiveMD 0.41.0 dependencies. No runtime dependencies are upgraded by these evidence files.

```sh
# CP = an authorized Course Platform checkout containing these evidence files
CP="$(pwd)"
# AM = a separate authorized ActiveMD checkout at the reviewed merge
AM=/absolute/path/to/active-md

# Build the private JS experiment using its pinned lock, not a published package.
(cd "$AM/experimental/python-wasi" && npm ci && npm run build && npx playwright install firefox)
# This fetches pinned official toolchain and source, builds CPython, and verifies notices.
ARTIFACT="$(mktemp -d)"
# The builder requires a fresh target path.
rmdir "$ARTIFACT"
bash "$AM/docs/evidence/708-opaque-wasi/build-source.sh" "$ARTIFACT"
cmp "$ARTIFACT/artifact.json" "$AM/experimental/python-wasi/artifact.json"

# Copy source directories ONLY into a new disposable folder, excluding config,
# content, external-content, generated, .env, Clerk credentials and git metadata.
FIXTURE="$(mktemp -d)"
printf 'synthetic-only\n' > "$FIXTURE/.cp383-disposable"
git -C "$CP" archive HEAD app components lib brand public scripts templates \
  package.json package-lock.json tsconfig.json next-env.d.ts postcss.config.mjs \
  | tar -x -C "$FIXTURE"
(cd "$FIXTURE" && npm ci)
node "$CP/docs/evidence/383-python-host/prepare.mjs" "$FIXTURE" "$AM"
node "$CP/docs/evidence/383-python-host/run-local.mjs" "$FIXTURE" "$AM" \
  "$ARTIFACT/python.zip" "$(mktemp -d)"
# The last argument is optional: local screenshots, never downloaded binaries.
# Remove the disposable fixture/source-build directory when done.
```

The materializer refuses a git checkout, missing explicit disposable marker, or visible credential/config directories (.env*, .clerk, .vercel and external-content). It creates a temporary root layout, test route and synthetic source only there. The runner creates and installs a local pack in a disposable consumer, copies only the browser runner to the disposable host, builds assets from the official local archive, starts a temporary separate asset server, and shuts down both servers. Its spawned Next process receives an explicit minimal environment (no application secrets). This is a local-only browser test; it is **not** invoked by the application's build or standard CI. Chromium uses the pinned Sparticuz browser with normal site/web security flags (the managed environment does not enable the OS sandbox); Firefox uses the pinned Playwright download. On a non-Linux cloud environment use the appropriate supported local Chromium/browser workflow rather than assuming these binaries are portable.

## Experiment evidence (both Chromium 158.0.8127.0 and Firefox 162.0.1)

Locally source-built CPython 3.14.11 with pinned WASI SDK24: archive 5,049,569 bytes, SHA256 `e16f8caf5e44037ee93b08da4a83a90543af9cc06f051315666f138b419fa813`, pinned manifest byte-identical. The three fetched body digests are checked by the same reviewed upstream host.

| Test | Observed |
|---|---|
| Real reader, signed-out and synthetic signed-in | Actual rendered site frame, article, account-link labels and reader controls. No real auth. |
| Static or foreign site (same literal source); query flags; modified approved source | Literal code visible, no Run component or runtime asset requests. |
| Approved before clicking Run or invalid n=101 | No request for parent runner or any of the three cross-site runtime assets. JS-disabled ordinary code is readable. |
| n=4 | Actual stdout 10; 11 line/value events. Event 3 before line 3 = n=4, total=0, value=1. Event 4 before line 2 = total=1; previous/next/reset operate on recorded data. |
| n=0 and n=100 | stdout 0 and 5050; n=100 gives first 32 events and clear incomplete-trace warning. |
| Stop during held genuine archive preflight, Reset and Next client navigation during fresh held preflight | Stopped/cleared state; no late output or remaining iframe, no state on the static route. |
| Asset boundary | Exact three CORS fetches, separate-site frame navigation, no cookie/Auth on any accepted request even when a synthetic HttpOnly cookie exists at parent; no asset-site cookie. Actual frame CSP and iframe sandbox/referrer attributes checked. No external JS-enabled browser request observed. |

The repeatable upstream dedicated-origin adversarial tests (see upstream experiment README) were rerun on the **same exact local archive** in Chromium and Firefox: compatibility/fresh state, file/socket/JS denials, wrong-window/origin spoofing, opaque browser primitives, Stop/deadlines, strict request/credential/header/CORS and wrong-parent ancestry, wrong CORS/hidden encoding/gzip/length/tampered response all passed. These tests are the source of the deeper guest limits, not a claim that this host run exercises every syscall. Fixed lesson bounds: 32 events, 1 KiB scalar-only trace, 0..100 n, exact names/ranges; same WASI caps: 64 MiB maximum linear memory, 4,096 bytes combined stdout/stderr, 3 s execution and 16 s external absolute deadlines, IO/descriptor/host-call limits. Worker termination, blocked file/network/JS access, memory growth and protocol fail-closed checks belong to the unchanged upstream runtime. No new worker implementation or guest channel is introduced here. Typical Next dev warning in existing ActiveDocument's package.json dependency import did not prevent compilation/rendering.

## Remaining gates (not completed by this work)

1. **Production origin architecture:** choose a genuinely separate site/registrable domain, no Clerk/session/storage/analytics/credentials/redirects, immutable allowlisted assets only. The reviewed package deliberately rejects non-loopback activation; do not bypass that check. Specify a production fixed-lesson-only public entrypoint, host-selected canonical source/version and exact source digest, no arbitrary user source, names, URL or host capabilities. Use an explicit rollout flag default off. Keep SSR/print/copy and normal articles untouched.
2. **Production parent and asset policies:** Course Platform currently enforces `frame-ancestors 'self'` and has a report-only full policy (see `next.config.ts`, `lib/content-security-policy.ts`), whose connect/frame lists do **not** authorize the research host. Review exact future HTTPS paths, no broad wildcard/blob additions to the host, no credentials/referrer/redirects, CDN byte-identical identity encoding, CORS-exposed size/type, response CSP, frame ancestors, header precedence, and fail-closed behavior in actual preview deployment. Test all signed-in/out paths using authorized disposable accounts and deployment rollback before release. A separate Worker alone is insufficient.
3. **Runtime distribution/rights and maintainability:** package is private loopback experiment, no binary committed or published. Pin and reproduce exact CPython/SDK artifacts, verify license/SBOM/notice provenance and linked inventory; bundle corresponding copyright/license notices and any applicable source-offer requirements, review CPython PSF licensing and bundled stdlib/vendor notices plus WASI SDK, LLVM/compiler-rt/wasi-libc, npm dependencies (including browser WASI shim / fflate / hashes), and any required redistribution obligations before distribution. Official build verified 137 source SBOM digests, 4 distinct source notices and 16 provenance files. Review linked inventory and complete the remaining SDK attestation/distribution gate from upstream; this is not legal clearance and no packages are being offered for arbitrary imports. Pin reproducible asset hashes and update policy, audit version bumps and vulnerability response.
4. **Residual safety:** WASM linear-memory cap is not a guaranteed whole-browser process/JS-heap cap; mobile/iOS WebKit and real low-memory devices, quotas/multi-tab abuse, actual origin/service-worker behavior, complete production auth/CDN policy and full independent security review remain outstanding. Browser OS process sandbox is also part of defense, and this local Chromium environment lacks it. User-controlled arbitrary code or editing, inputs beyond n, unrestricted stdin/packages, grading, live debugger and additional lessons are explicitly out of scope. Do not ship until these gates and rollout approval are resolved.

This is a design/evidence milestone for #383, not closure of that issue. Normal production builds and routes should be exactly unchanged by a merge of these files; keep the prototype unmerged until its independent review is complete.
