# Sunday coach pilot

One Planning Center Publishing channel, one speaker and one private Preach Flow account. No change to the streaming setup. Both switches default to off. Merging alone does not enable analysis.

## What happens

- Vercel calls GET /api/sunday each day at 23:00 UTC. Check that the deployment supports a 180 second function and the daily cron. Use the same shared CRON_SECRET for the scheduled request and the function.
- Publishing supplies the latest ten library entries. The job checks up to three recent YouTube recordings in the last seven days and selects the newest one with exactly one matching speaker ID and type. It ignores live stream URLs, titles as speaker identifiers, future dates and older weeks.
- The model receives only a normalized public YouTube URL, coaching instructions and the previous skill name from a fixed list. No Planning Center notes, manuscript, profile, private notes, Supabase credentials or other recordings are sent to the model. Video analysis can incur provider charges.
- Reports contain two short model-transcribed excerpts with estimated timestamps, an exercise and a reflection question. Verify them against the replay. This is a first coaching pass. It does not save a full transcript, verify exact quotes independently, compare the draft or grade delivery.
- My sermons and Sunday debrief show the most recent six records. The link to a manuscript requires exactly one title and Eastern publication date match. A mismatch leaves the report available without attaching it to a draft. Prep shows the latest exercise for a later dated sermon in the standard workflow. Existing debrief, publishing, export and manuscript data stay unchanged.

## Activate in stages

1. Start in an isolated deployment and database. Apply supabase/migrations/20261226_sunday_reports.sql. The new table has row level security and no direct access for anonymous or authenticated clients. Browser reads pass through the server, which verifies the session with Supabase Auth and checks the one enabled user.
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
| GEMINI_API_KEY, SERMON_VIDEO_MODEL | Server key and model ID supporting public YouTube URL input and JSON on generateContent |

3. Redeploy with discovery only. From a trusted environment issue a GET to /api/sunday using Authorization set to Bearer followed by the cron secret. Expect matched or no_match. This checks the Publishing endpoint and speaker association without creating a report or sending a video. Confirm the corresponding episode and ensure the on-demand recording is public and approved for processing. Keep private replays private.
4. After approval, enable analysis in the isolated deployment and invoke the same request once. Expect ready. Open the report as the configured pastor. Replay both excerpts, check the service, verify another account receives no reports and run again to confirm skipped. Confirm the next sermon shows the exercise. Repeat configuration on production only after review.
5. A waiting result can mean inaccessible video, provider timeout, or insufficient evidence. Check visibility, model support and quota. No feedback is generated from a description. Missing links are checked again on subsequent runs. A unique row and expiring claim limit repeated work. Waiting reviews have a six-hour cooldown, three total attempts and the same seven-day discovery window. A crashed worker can be reclaimed after 15 minutes. A provider may still bill an interrupted attempt.
6. To pause new processing remove SUNDAY_COACH_ANALYZE and redeploy. To hide reports too, remove SUNDAY_COACH_ENABLED. Reports remain in the dedicated table until deleted by an administrator or by account deletion. To reprocess a corrected recording after inspection, pause the job and remove only its specific owner and episode row before re-enabling. Editing a video link alone never overwrites an existing report.

## Verification

Run npm run build, node --test test/sunday.test.mjs and the repository browser workflow. Tests use simulated provider, Auth and database responses. The pilot requires a real Publishing API, PostgREST and video smoke test before rollout.

[Planning Center episodes](https://api.planningcenteronline.com/docs/apps/publishing/versions/2024-03-25/vertices/episode) · [Speakerships](https://api.planningcenteronline.com/docs/apps/publishing/versions/2024-03-25/vertices/speakership) · [Video input](https://ai.google.dev/gemini-api/docs/video-understanding#youtube)
