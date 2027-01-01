# Lesson recordings with Bunny Stream

Lesson recordings (Zoom, 200–400 MB, 2–4 h) are hosted on [Bunny Stream](https://bunny.net/stream/) and played in lessons with `<VideoPlayer>`. Only enrolled students get a working player: the lesson page checks enrollment, then signs a short-lived embed link on the server. Tracking issue: #4. Related: [MDX authoring](./mdx-authoring.md#videoplayer), [Content layout](./content-layout.md#videosyaml).

## One-time setup (per Bunny library)

1. **Create a video library** in the Bunny dashboard: Stream → Add Video Library. Pick the main region your students are in. One library per customer is a good default.
2. **Encoding** (library → Encoding): limit output resolutions to **720p and lower**. Zoom screen recordings don't benefit from 1080p, and the cap keeps the bandwidth bill low.
3. **Security** (library → Security). **Enable direct play: off** (it lets anyone with the video id watch on Bunny's play page).
   - **Embed view token authentication: on.** Without a valid `token` + `expires`, the player shows 403.
   - **CDN token authentication: on.** This protects the stream files themselves (HLS playlists and segments), so a stream URL copied from the browser can't be shared.
   - **Allowed domains:** `activepress.app` (and, while it still serves the site, the old `course-platform.vchernoy.xyz`; plus `localhost` while testing locally). Add every domain an author site is served on, too.
   - **Block direct url file access: on**, so files only load when referred from an allowed domain.
   - In **Encoding**, turn **MP4 fallback** and **Serve MP4 fallback files** off, so there's no downloadable MP4. Keep **Early-Play** and **Serve original files** off: both expose the original upload.
4. **Copy the token key.** In the same Security page, "Token authentication key": add it in Vercel (Project → Settings → Environment Variables, Production + Preview, *Sensitive*) as:
   - `BUNNY_STREAM_TOKEN_KEY`: used for every library, **or**
   - `BUNNY_STREAM_TOKEN_KEY_<libraryId>`: a key for one library. This variant wins, so each customer can have their own library and key.
   - Optional `BUNNY_STREAM_TOKEN_TTL_SECONDS` (default `21600` = 6 h, allowed 60 s to 24 h). This is how long one signed player link works. An open lesson page renews its link before it expires (see [Link renewal](#link-renewal-on-an-open-page)), so the TTL no longer has to cover a full viewing: it now only limits how long a link copied out of the page keeps working, and it can safely be shorter, e.g. `3600`–`7200` (1–2 h). The default stays 6 h.

   The key must never go in `videos.yaml`, MDX or any repository.
5. **Register the library with its customer** in `config/sources.yaml` of the platform repo:

   ```yaml
   customers:
     - id: vchernoy
       bunnyLibraries: ["123456"]   # Bunny library ids this customer owns
       sources: [...]
   ```

   Links are signed only for a lesson whose offering belongs to the customer listing the library. A library can be listed by one customer only. An unlisted library renders unsigned (and won't play with token auth on), so one customer's content or admin preview can never mint links to another customer's recordings.
6. **Redeploy** so the variable and config take effect.

## Adding a recording (each lesson)

With [uploads from the admin](#uploading-from-the-admin) set up, an owner does this on the course's admin page. By hand:

1. Upload the Zoom MP4 to the library (Videos → Upload), and wait until encoding finishes.
2. Open the video and copy its **Video ID** (a GUID). The **Library ID** is shown on the library's API page.
3. Add an entry to the offering's `videos.yaml`:

   ```yaml
   videos:
     lesson-01-recording:
       provider: bunny
       libraryId: "123456"
       videoId: "0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123"
       title: "Lesson 1 recording"
   ```

4. Reference it in the lesson MDX:

   ```mdx
   <VideoPlayer assetId="lesson-01-recording" />
   ```

5. Commit and push the content repo. No code change is needed per video.

## How the protection works

- **Lesson access:** the lesson route renders only for an enrolled student (Clerk sign-in + `students.yaml`). `VideoPlayer` is a server component, so the signing happens on the server after that check, and the key never reaches the browser.
- **Customer scope:** the player is told which customer the lesson's offering belongs to, by server code (MDX props can't set it). It signs only for libraries in that customer's `bunnyLibraries`. This also covers admin preview, which renders submitted MDX.
- **Embed link:** `https://player.mediadelivery.net/embed/{libraryId}/{videoId}?token=…&expires=…`, where `token = SHA256_HEX(key + videoId + expires)` ([Bunny docs](https://docs.bunny.net/stream/token-authentication)). After `expires`, the link stops working, so a link copied out of the page is only useful for a few hours.
- **Link renewal:** an open page asks the server for a new link before the old one expires, and the server repeats every check above. See below.
- **Stream files:** CDN token authentication covers the HLS files the player loads ([Bunny docs](https://docs.bunny.net/cdn/security/token-authentication/advanced)).
- **Validation:** library and video ids are validated (numeric library id, GUID video id), so content can't point the player anywhere else.
- **Not signed:** a library outside the lesson's customer logs `bunny_library_not_in_scope`. With a missing key, the player still renders an unsigned link and logs `bunny_unsigned_embed`. That only plays while the library has token authentication **off**, which means the video is effectively public. Keep token auth on for paid courses.

This is not DRM: an enrolled student can still screen-record. Bunny offers DRM (MediaCage) as a paid add-on if that ever matters.

## Link renewal on an open page

A student may keep a lesson open longer than the link's TTL, pausing and rewinding. So that they don't hit an error on a seek or after a long pause, the page renews the signed link in place (`components/mdx/RenewingBunnyPlayer.tsx`, server side `POST /api/video-link`, `lib/video-link-renew.ts`):

- **When:** once less than 10 minutes or 10% of the TTL is left, whichever is larger (at most half the TTL). A paused video is swapped to the new link at once. A playing video keeps the old link until 5% of the TTL (5–60 s) before expiry, then reloads briefly and continues; pausing in the meantime swaps at once.
- **How:** the player iframe is replaced with the new link, then sent to the same position, and played again if it was playing, through Bunny's player.js postMessage API (`ready`, `timeupdate`, `play`, `pause`, `error` events; `setCurrentTime`, `play`). The new link also carries `t=<seconds>`, Bunny's start-time parameter.
- **After a sleep** (a laptop closed overnight, a background tab whose timers were paused): when the tab is shown or focused again, or the student presses play, an expired link is renewed and the video resumes at the last position the page saw. After a sleep it stays paused unless play was pressed.
- **Back/forward:** a page restored from the router cache keeps the link it was first rendered with, which may have expired long ago. Bunny's error page then sends no player.js messages, so a player that stays silent for 10 s after loading is renewed, once until a player answers again. A player mounted by a client navigation (more than a minute after the page first loaded) also renews at once when a conservative estimate leaves less than the renewal lead.
- **What the server checks:** the page sends only the offering, the lesson and the video's asset id from `videos.yaml`. The server checks sign-in (Clerk) and access to the offering, that the lesson is one this viewer can open now (the same code as the lesson route, `lib/lesson-access.ts`), that the asset is a video that lesson page actually renders (`lib/lesson-videos.ts`: a `<VideoPlayer assetId>` in its MDX that survives the page's own plugins (one inside a `<template>`, which the HTML allowlist removes, doesn't count), the module's recording on its first page, or a `<VideoPlayer assetId>` in `live.mdx` while the live session leads that page) and a Bunny row of the offering's `videos.yaml`, that the library is in the customer's `bunnyLibraries`, and the student's `recordingsUntil` date. It never signs a library or video id sent by the browser, nor a video of another page, such as a draft or scheduled one (`asset_not_in_lesson`).
- **Same origin, signed out:** the route is outside the middleware's protected paths, so a signed-out browser gets "Sign in again to keep watching" instead of a 404; Clerk is checked in the route. Like the other POST routes, it refuses a foreign `Origin`; it also refuses a cross-site `Sec-Fetch-Site` and anything but a JSON body (which a cross-site form can't send).
- **No answer** (offline, server errors): retried after 30 s, then 60 s; wake, play and pause wait for that backoff too. After three failures in a row the player keeps the current link and asks the student to reload the page. Two successful renewals are always at least 30 s apart (less for a TTL under a minute).
- **Clocks:** the expiry is counted as the server's time left from the browser's own now, so a browser clock that is fast or slow doesn't matter.
- **Refused:** the player is replaced by the message the page would show ("You do not have access to this offering.", "This recording was available until …", and so on). Logs carry only a code, such as `[video-link] recording_closed`, never who asked.
- **Time played:** the same player also reports about how long a recording has been playing, for the student's course log ([course-log.md](course-log.md)). It changes nothing about the player.
- **Not renewed:** Bunny videos written inline in MDX (`provider="bunny"` props instead of an `assetId`), unsigned embeds (no key, or a library outside the customer), the admin preview, and other providers. These render exactly as before.

**Code.** The component shows the player and the notes. What it does is in [`components/mdx/bunny-player/`](../components/mdx/bunny-player/), one module for each job, with unit tests (`tests/bunny-*.spec.ts`): `renewal-rules` decides when to ask for a new link (no timer, request or page in it), `renewals` has the timer and the request, `playback` the position and how the next player goes on from it, `silence-watch` the 10 seconds without a message, `player-js` the messages to and from the player, and `watch-page` the page being shown, hidden or left. `start-player` connects them, and reports the time played with [`lib/watch-time.ts`](../lib/watch-time.ts).

## Checks to run on a real library

Do these once per library after setup, and again if security settings change:

1. Signed in as an enrolled student, the lesson video plays.
2. Opening the embed URL **without** `token`/`expires` returns 403.
3. A copied embed URL stops working after `expires`. To test quickly, set `BUNNY_STREAM_TOKEN_TTL_SECONDS=60`, then restore it.
4. Renewal on an open page: set `BUNNY_STREAM_TOKEN_TTL_SECONDS=120` (renewal starts 60 s after the page opens), open a lesson, play a minute and pause. Wait 3 minutes, then seek and play: the video continues from where it was paused, with no error. In the network tab, a POST to `/api/video-link` appears about a minute after opening, and the iframe's `token`/`expires` change. Also leave it playing past 2 minutes: it reloads once, shortly before expiry, and keeps playing from the same place. Restore the TTL afterwards.
5. The `.m3u8` playlist URL seen in the browser's network tab fails when opened without a CDN token or from another site.
6. Signed out, or as a non-enrolled user, the lesson page itself is refused, so no signed link is ever produced.

## Cost

Bunny bills per GB: about $0.01/GB stored per month and $0.01/GB delivered in North America and Europe, with a $1/month minimum and free standard encoding. For one course (50 students, 9 recordings, each watched twice, 4 months), the estimate is **$4–25** in total, against about $200 on Cloudflare Stream. The working is in #4.

## Uploading from the admin

**Admin → Offerings → the course → Lesson recordings.** An owner picks a video file for a module whose recording slot (`video:` in `offering.yaml`) has no entry in `videos.yaml` yet. The browser sends it straight to Bunny, and the recording is published right after the upload, with the next deploy (about 15 minutes), without waiting for encoding. Editors and viewers don't see the section, and the server refuses them.

### Setup (once per library)

Uploads need the library's **API key**. It is not the token key from the setup above: it can add, change and delete every video in the library, so treat it like a password.

1. In the Bunny dashboard: **Stream → the video library → API**, copy **API Key**.
2. In Vercel: **Project → Settings → Environment Variables → Add**:
   - Key: `BUNNY_STREAM_API_KEY_<libraryId>`, with the library's number from `bunnyLibraries` in `config/sources.yaml` (for library 824856: `BUNNY_STREAM_API_KEY_824856`). There is no variable for all libraries.
   - Value: the API key.
   - Environments: **Production** only. Mark it **Sensitive**.
3. **Redeploy.** The section then shows an "Upload recording" button for each empty slot.

It also needs what other parts of the admin already use: the publish token of the course's repository (`publish.tokenEnv`, [Publishing as a commit](./admin-authoring.md#publishing-as-a-commit-to-the-content-repository)), Redis ([User state](./user-state.md)) and a `videos.yaml` in the course's folder (the course template has one). When something is missing, the section says what in one line.

### What happens

- **Start.** The server checks that the person owns the course and that the slot is empty in the repository's current `videos.yaml`, creates a video in the library of the course's customer (the browser never names a library), and signs an upload for that one video, valid for 24 hours ([Bunny docs](https://bunny.net/docs/stream/tus-resumable-uploads)). The API key stays on the server.
- **Upload.** Over TUS (`tus-js-client`): short drops are retried, after a longer one the owner presses Resume, or it goes on by itself when the browser is back online. When Bunny can't take the file for the moment (HTTP 408, 409, 423, 429 or a server error), the upload also waits for Resume; other refusals end it. The tab must stay open; the page asks before it is left. The percentage counts what the browser has sent. Bunny may have received a little less, so after a pause or a drop it can step back: the upload goes on from what Bunny has. A paused upload can also be cancelled, after a question; its empty video is then listed as unfinished (below).
- **Finish.** When Bunny has the whole file, the server adds the entry to `videos.yaml` with a commit (`lib/videos-yaml-commit.ts`). It edits the repository's current file, keeps the other entries and the comments, tries once more if the file changes meanwhile, and never replaces an entry. If the commit fails, "Try again" repeats only this step.
- **Limit.** 20 new videos per owner and UTC day, counted in Redis. A start that Bunny refuses doesn't count; one without a clear answer does, because the video may exist. Without Redis no upload starts.
- **Size.** Bunny's signature doesn't cover the file's size, so there is no enforced size limit.

### Encoding and unfinished uploads

The section lists what was uploaded from it until it can be watched: encoding progress, or that Bunny couldn't encode the file. It also lists:

- **An upload that never finished** (the tab was closed, or it was cancelled): an empty video stays in Bunny. Upload the file again, unless the lesson has its recording by now, and delete the empty one in Bunny; nothing is deleted automatically. The line disappears once the video is gone.
- **A complete upload that isn't in the course** (the tab was closed at the end): "Publish this upload" adds it.

**What students see while Bunny encodes:** the player Bunny shows for such a video. If a player sends no message for 10 seconds, also after one new link, a note under it says to reload or to check that nothing blocks the video, and that a recording added today may still be being prepared (`components/mdx/RenewingBunnyPlayer.tsx`). It can show under any Bunny video, for example with an ad blocker, and goes as soon as the player answers. It isn't verified yet that Bunny's player always answers within that time, so the note is worded to be harmless under a video that plays. To avoid that stretch, upload before announcing the recording.

### Not possible from here yet

Replacing a recording, creating a missing `videos.yaml`, and slots that no module names (videos used only in MDX) still go through Bunny's dashboard and the repository, as in [Adding a recording](#adding-a-recording-each-lesson). To upload again after a failed encoding, remove the entry from `videos.yaml` first. Tracked in #20.

### Checks to run on a real library

1. Upload a short video into a test course's empty slot: progress moves, "Published" appears, the repository gets one commit, and the lesson plays it after the next deploy. This also shows that Bunny accepts requests from the site's own address (CORS).
2. During a larger upload, press Pause, then Resume: it continues from about the same percentage. Do the same by switching Wi-Fi off and on.
3. While a new video is still encoding, open the lesson as a student: Bunny's own message or the note under the player is shown.
   Then open a lesson with an older recording and wait half a minute: there is no note, and the player doesn't reload.
4. Close the tab in the middle of an upload and open the page again: the unfinished upload is listed.
