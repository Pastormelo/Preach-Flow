# Sunday coach pilot

One Planning Center Publishing channel, one speaker and one private Preach Flow account. No change to the streaming setup. Both switches default to off. Merging alone does not enable analysis.

## What happens

- Vercel calls GET /api/sunday each day at 23:00 UTC. Check that the deployment supports a 180 second function and the daily cron. Use the same shared CRON_SECRET for the scheduled request and the function.
- Publishing supplies the latest ten library entries. The job checks up to three recent YouTube recordings in the last seven days and selects the newest one with exactly one matching speaker ID and type. It ignores the Publishing live-stream field (video_url), titles as speaker identifiers, future dates and older weeks. Archived YouTube /live/ links in library_video_url are eligible.
- After claiming an episode, the server verifies that the replay is public, is no longer live, belongs to the configured YouTube channel and lasts at most two hours. It downloads a serving, non-draft English SRT track through the YouTube Data API. It prefers standard captions and accepts automatic captions.
- The first Gemini call receives the canonical public replay URL (for delivery, pacing, emphasis and clarity), the validated indexed and timestamped English caption track, coaching instructions and optionally the last practice skill, and selects two distinct passage IDs. The server derives every evidence quote and replay time from the captions. Lines marked with a dash remain visible for context but cannot be selected. A separate text-only call to the same model receives the draft feedback and IDs, the same indexed caption track and a list of eligible context IDs. It must keep the original two IDs and choose one eligible context ID. It checks for counterexamples across the sermon, revises unsupported criticism or withholds the review. Each call can incur usage charges. No personal notes, manuscript, profile, Planning Center description or credentials are sent to Gemini.
- Local matching requires two distinct excerpts shared verbatim with the draft and a third excerpt within three minutes (180 seconds) of the growth moment using precise caption timestamps, disjoint token spans and common source positions across time-overlapping rolling captions. Each must match 8 to 20 consecutive words in one unique place in the captions without crossing speaker-change (`>>`) or unknown/masked speech (`[inaudible]`, `[crosstalk]`, `[__]`) boundaries, which are also preserved in model inputs as `[speaker_change]` and `[unknown_speech]`. Matching ignores punctuation and case, decodes SRT entities and strips ambient non-speech markers (`[Music]`, `[Applause]`). The displayed words come from the captions. Links start at the first matching caption cue rounded down to a second. Missing, ambiguous, overlapping, cross-boundary or disconnected evidence withholds the report. Full captions are discarded after the invocation. Only verified feedback is shown. A temporary video draft is stored privately as described below.
- Listen in context links to the third excerpt. Caption matches establish where the words appear. Automatic captions can contain errors and the AI interpretation still needs pastoral judgment. Earlier reports remain readable with their original replay reminder. No existing report is automatically relabeled or regenerated.
- My sermons and Sunday debrief show the most recent six records. The link to a manuscript requires exactly one title and Eastern publication date match. A mismatch leaves the report available without attaching it to a draft. Prep shows the latest exercise for a later dated sermon in the standard workflow. Existing debrief, publishing, export and manuscript data stay unchanged.

## Pilot boundaries

Use a dedicated sermon channel. The pilot chooses only the newest matching recording in each check. A midweek devotional on a mixed channel could take precedence over Sunday's sermon. Confirm the channel during discovery. A Monday upload with a Sunday manuscript date can still produce feedback, but the manuscript shortcut stays hidden to avoid an incorrect link.

For recordings with captions extending to 30 minutes or more, video sampling is one frame every two seconds. The full audio is retained. Adjacent speech is grouped under fewer timestamps in both prompts, keeping every spoken cue and boundary. Local verification uses the original cue timings. The function logs prompt token counts when provided by Gemini.

After a successful video call the worker saves a validated draft, source fingerprint, earliest verification time and expiry in the server-only video_checkpoint column under the active lease. The independent check starts at least 65 seconds after video review. A retry downloads captions again, checks eligibility and the fingerprint, and skips video. Changed inputs or expired drafts stop the retry. Success, explicit model withholds and safety blocks clear the draft. After transient errors or a rejected context passage it is reusable for up to 72 hours. Passage verification errors do not schedule automatic retries. The next authenticated analysis sweep for that scope clears expired content. If analysis is disabled indefinitely, clear abandoned checkpoints when retiring the pilot. The one-shot lock still requires operator action to resume a withheld check. Preserve video_checkpoint when resetting the specific failed captionRecheck.

The video request uses low resolution and structured JSON. Caption retrieval has up to 20 seconds, video review up to 120 and context review up to 40. All steps share a 165-second work deadline within the 180-second function. If the delay and at least ten seconds for verification cannot fit, the worker saves the draft for a later retry. Confirm performance, usage and excerpt accuracy on a representative long recording before rollout. The app trims whitespace and allows up to 20% extra text for each field without cutting off quotes. Missing evidence, duplicate timestamps or excessive text still fail validation. Transient provider failures keep retries available up to three attempts; explicit provider blocks and deterministic verification failures mark the job terminal (`attempts = 3`) to avoid unnecessary paid video reprocessing.

The UI keeps successful reads for three minutes in memory. Failed reads can retry on the next render. An account change discards cached reports and expanded panels. Diagnostic entries tagged [sunday] (`stage_ok`, `caption_failure`, `review_failure`, `run_waiting`) contain fixed allowlisted labels, reason codes, status codes and non-identifying counts or timings only—never raw provider enum strings, sermon text, quotes, video IDs or credentials. The migration rejects unfinished rows without a retry time. If upgrading an older staging table, inspect existing invalid jobs before applying it. Avoid rescheduling an already billed request.

## Activate in stages

1. Start in an isolated deployment and database. Apply supabase/migrations/20261226_sunday_reports.sql followed by supabase/migrations/20261228_sunday_video_checkpoint.sql before deployment. The new table has row level security and no direct access for anonymous or authenticated clients. Browser reads pass through the server, which verifies the session with Supabase Auth and checks the one enabled user.
2. Set server environment variables only. Never put keys in the app, a pull request or chat. Keep the service role key out of untrusted preview builds.

| Variable | Value |
| --- | --- |
| SUPABASE_URL, SUPABASE_ANON_KEY | Existing Supabase configuration |
| SUPABASE_SERVICE_ROLE_KEY | Server-only service role key for the same database |
| PREACHFLOW_COACH_USER_ID | Supabase Auth UUID of the pastor who opted in |
| CRON_SECRET | A long random secret for Vercel Cron |
| PCO_APP_ID, PCO_SECRET | Planning Center personal access token application ID and secret from a church account with minimum necessary Publishing access |
| PCO_CHANNEL_ID | Publishing channel ID |
| PCO_SPEAKER_ID, PCO_SPEAKER_TYPE | Publishing speaker ID and type, Person or Guest |
| SUNDAY_COACH_ENABLED | Set to true to enable discovery and private reads |
| SUNDAY_COACH_ANALYZE | Leave unset during discovery. Set to true only after authorizing the video pilot |
| GEMINI_API_KEY, SERMON_VIDEO_MODEL | Server key and model ID supporting public YouTube URL input, MEDIA_RESOLUTION_LOW and responseJsonSchema on generateContent |
| YOUTUBE_CHANNEL_ID | YouTube channel ID beginning with UC. This differs from PCO_CHANNEL_ID. |
| YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN | Dedicated Google OAuth client and channel-authorized refresh token. See below. |

3. Redeploy with discovery only. From a trusted environment issue a GET to /api/sunday using Authorization set to Bearer followed by the cron secret. Expect matched or no_match. This checks the Publishing endpoint and speaker association without creating a report or sending a video. Confirm the corresponding episode and ensure the on-demand recording is public and approved for processing. Keep private replays private.
4. After approval, enable analysis in the isolated deployment and invoke the same request once. Expect ready. Open the report as the configured pastor. Replay both excerpts, check the service, verify another account receives no reports and run again to confirm skipped. Confirm the next sermon shows the exercise. Repeat configuration on production only after review.
5. A waiting result can mean inaccessible video, missing captions, provider timeout or insufficient evidence. Check the fixed stage label in logs (captions, video or context). Check visibility, model support and quota. No feedback is generated from a description. Missing links are checked again on subsequent runs. A unique row and expiring claim limit repeated work. Waiting reviews have a six-hour cooldown, three total attempts and the same seven-day discovery window. A crashed worker can be reclaimed after 15 minutes. A provider may still bill an interrupted attempt.
6. To pause new processing remove SUNDAY_COACH_ANALYZE and redeploy. To hide reports too, remove SUNDAY_COACH_ENABLED. Reports remain in the dedicated table until deleted by an administrator or by account deletion. To reprocess a corrected recording after inspection, pause the job and remove only its specific owner and episode row before re-enabling. Editing a video link alone never overwrites an existing report.

## One-time caption check for an earlier pilot report

Leave SUNDAY_COACH_RECHECK unset for normal discovery. For an approved recheck, keep weekly analysis off and set SUNDAY_COACH_RECHECK to the Planning Center episode ID and YouTube video ID, separated by a colon. Use the exact pair already stored on the enabled owner's ready report. Redeploy and run the existing authenticated cron once. A scheduled tick can also start this check. Enabling weekly analysis at the same time blocks both modes.

The target must still match a published video among the latest ten items on the configured channel. Only this mode relaxes the seven-day age limit. The job checks the speaker, public visibility and captions as usual and never falls back to a newer episode. It can incur the same provider charges as a new review. No change to the database schema is needed.

The original report stays in place. An atomic update inside the private report claims the check once. The app selects the new feedback only after verification. The job logs only a fixed outcome. A skipped result means the target has no eligible unchecked report. A no_match result means the feed or speaker no longer matches. A withheld result preserves the original feedback. A timeout can leave the check marked processing. Neither failure retries automatically. Remove SUNDAY_COACH_RECHECK and redeploy after the test. Inspect the result before considering another attempt.

## YouTube authorization before analysis

Discovery and existing report reads work without new credentials. Leave SUNDAY_COACH_ANALYZE off until the channel owner approves access and a pilot is scheduled. A Gemini API key cannot download YouTube caption tracks.

1. Enable YouTube Data API v3 in the approved Google Cloud project. Use a dedicated OAuth client and the [server-side offline authorization flow](https://developers.google.com/identity/protocols/oauth2/web-server#offline) with the account authorized to manage the church channel. Use the specific channel ID from YouTube Studio.
2. The [caption download endpoint](https://developers.google.com/youtube/v3/docs/captions/download) requires permission to edit captions. The Google scope https://www.googleapis.com/auth/youtube.force-ssl grants broader YouTube management privileges. Review the consent screen before granting it. This implementation only reads videos and captions, and never changes the channel, broadcasts, captions or visibility.
3. Keep the client secret and refresh token in server-only production secrets. Never put them in a browser bundle, repository or logs. Revoke the grant if retiring the integration.
4. An analysis run without complete credentials stops before claiming an episode. A discovery-only result confirms the Planning Center match only. Verify all three links with a public, channel-owned test replay before turning on weekly analysis.

## Verification

Run npm run build, node --test test/sunday.test.mjs and the repository browser workflow. Tests use simulated provider, Auth and database responses. The pilot requires a real Publishing API, PostgREST and video smoke test before rollout.

[Planning Center episodes](https://api.planningcenteronline.com/docs/apps/publishing/versions/2024-03-25/vertices/episode) · [Speakerships](https://api.planningcenteronline.com/docs/apps/publishing/versions/2024-03-25/vertices/speakership) · [Video input](https://ai.google.dev/gemini-api/docs/video-understanding#youtube)
