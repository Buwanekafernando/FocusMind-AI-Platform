# FocusMind

**Project:** AI-Based Student Focus Monitoring, Emotion Analysis and Productivity System.

FocusMind is being restructured from a mental-health chatbot prototype into a browser-based study productivity and well-being application. The planned platform will use optional, browser-side face-api.js processing and study-session data. **The application does not use Generative AI, LLM APIs, RAG, or multi-agent systems.**

Phase 5 adds temporary, deterministic smart notifications and predefined study recommendations around the Phase 4 browser-side monitoring foundation. Task planning, persistent analytics, and database-backed session history remain future work.

## Current implementation

- React + Vite application with protected routes for Dashboard, Focus Workspace, Task Manager, Study Planner, Study Analytics, Session History, Well-being Center, and Settings.
- Existing registration, login, JWT protection, FastAPI configuration, MongoDB lifecycle, and health endpoint are retained.
- The Well-being Center displays local predefined support reminders by category.
- Focus Workspace loads MediaPipe for eye monitoring and face-api.js 0.22.2 for optional expressions. The development comparison also loads the face-api.js 68-point landmark model. Camera access requires an active temporary session and separate consent. Images, video, landmarks, and expression observations are not sent to the backend or persisted.
- The Focus Workspace supports session start, pause, resume, completion, cancellation, optional camera monitoring, face/no-face/multiple-face status, filtered expression estimates, temporary summary statistics, and camera-free sessions.
- Landmark readiness is reported separately from face-detector and expression-model readiness. If landmark loading fails, face and expression monitoring can continue. The optional mirrored landmark overlay is shown only for a valid one-face landmark result.
- During a consented active focus session, Focus Workspace calculates left/right EAR, classifies open/closed/uncertain eye states, tracks only continuous timestamped eye closures, and can show an EAR-based eye-closure percentage proxy over a 60-second rolling window. The experimental default threshold is 0.20 until optional personal calibration completes.
- Calibration, closure events, sampling quality, and session summaries remain in memory. The optional Web Audio alert is a repeating alarm capped at 15 seconds, enabled only after a user action, with volume, mute, test, dismissal, and incorrect-alert feedback controls. Camera-free sessions remain supported.
- Facial monitoring is experimental. Sustained eye closure may prompt the user to consider resting; it is not evidence of sleep, fatigue, diagnosis, concentration, or safety. There is no real-world accuracy claim.
- Live MongoDB connectivity, backend startup with local settings, and database-backed authentication remain unverified and deferred. The local JWT secret needs replacement, and the correct existing database name must be confirmed before connecting.

This is a study productivity tool, not a mental health treatment service. Facial expressions must not be treated as confirmed emotional states or diagnoses.

## Architecture

- Frontend: React, Vite, React Router, Axios, face-api.js.
- Backend: FastAPI, Pydantic, PyMongo, JWT, bcrypt.
- Database: MongoDB, preserving existing collections and historical data without migrations.
- Face processing: `frontend/src/services/faceModelService.js` shares independent model loads and supports controlled retry. `faceDetectionService.js` performs one face-detection pass per observation, adding 68-point landmarks on each pass and expression classification about once per second. Landmark groups are validated. `useCamera`, `useFaceMonitoring`, and `useMonitoringSession` coordinate camera, inference, and session lifecycle. Face/landmark inference targets 200 ms and adapts to measured latency without overlapping calls; expression classification runs about once per second and React updates about twice per second. These are targets, not measured hardware results. The five-second expression window requires three valid observations; confidence thresholds remain 0.60 face and 0.65 expression.
- Session statistics remain in memory. Monitoring duration excludes long inference gaps; expression distributions are observation-based. Face presence is not a focus score. The backend facial-observation endpoint is not called by the frontend.

Proposed future entities and relationships: a user owns settings, subjects, tasks, study goals, calibration profiles, and study sessions. A session can have facial-expression observations, drowsiness events, break sessions, well-being check-ins, notifications, and task progress. These are architecture notes only; Phase 2 creates no collections or migrations.

```text
backend/app/config.py          Validated environment settings
backend/app/database.py        MongoDB client lifecycle and shared collections
backend/app/routers/auth.py    Registration and login
backend/app/routers/face_emotion.py  Retired facial observation write endpoint
frontend/src/config/           Central product identity and route labels
frontend/src/data/             Local predefined support content
frontend/src/pages/            Application page foundations
frontend/public/models/        Retained face-api.js model assets
frontend/src/hooks/            Camera, monitoring, and session lifecycle
frontend/src/services/         Model loading and local face inference
frontend/src/utils/             Expression smoothing and session statistics
```

The landmark assets are `face_landmark_68_model-weights_manifest.json` and `face_landmark_68_model-shard1`, under `frontend/public/models/`. They were retrieved from the [official face-api.js model repository](https://github.com/justadudewhohacks/face-api.js-models/tree/master/face_landmark_68). The upstream repository does not identify a separate license for the weight files; confirm redistribution terms before distributing this application. The face-api.js library code is MIT licensed.

### Local face and performance diagnostics

From `frontend`, run `npm run dev` and open `http://localhost:5173/devtools/landmark-model-check.html`. This Vite development-only page loads the same local model service, detection service, landmark groups and camera hook as FocusMind. It is not a production route, is outside `public/`, and is excluded from `dist/`.

For positive inference, select a consented or otherwise authorized local image and choose **Analyze selected image**. The browser keeps the file in memory; clearing the image or leaving the page releases its temporary object URL. The result reports face count, detection confidence, box, expression probabilities, timestamp, and validated 68-point group counts. The page does not bundle a person's photo.

For webcam checks, first check the explicit local-processing consent box and then press **Start Camera Test**. Video only is requested. Press **Stop Camera Test**, or hide/close the page, to stop all tracks. Returning to a hidden tab does not restart monitoring. The all-landmarks, eyes-only, mouth-only, face-box-only and off overlays use the source frame coordinates and mirror the webcam preview.

The benchmark runs detector-only, detector plus 68-point landmarks, and detector plus landmarks and expressions in sequence, with two warm-up calls per pipeline and a selectable 10, 15 or 20 second measurement. It reports actual completed calls, failures, average/median/p95/maximum latency, achieved observations per second, input dimensions, browser and TensorFlow.js backend when exposed. Benchmark either a selected local image or a webcam that you have explicitly started. Results are specific to that source, browser, hardware, lighting and model input; a static-image result is not a webcam result, and one test does not establish general model accuracy. Phase 3.2's actual positive-face and device performance values require the developer to supply an authorized image or start a consenting webcam session in their browser.

Manual diagnostic checklist: confirm the camera is off on page open; select an authorized image and verify one face, finite 68 points, 6 points per eye and 20 mouth points; inspect all/eyes/mouth/box overlays; with explicit consent start the camera and check blinking, brief voluntary eye closure, mouth movement, face absence, multiple faces and poor lighting; stop the test and hide the tab to confirm tracks stop and do not restart; inspect DevTools Network to confirm there are no image, video or landmark submissions; run each benchmark without changing its input during measurement. Do not deliberately deprive yourself of sleep. Real webcam acceptance is pending until these steps are performed on an authorized device.

The current 200 ms face/landmark schedule is provisional and has not been benchmarked on target hardware. Eye monitoring requires at least 2 valid observations per second and gaps no greater than 750 ms; otherwise closure classification is suspended. Verify target-device p95 latency, continuity, and browser responsiveness before relying on the cadence. MongoDB/JWT/live backend verification remains deferred.

## Local setup

Prerequisites: Python 3.12.x, Node.js 20.19+ (or 22.12+), npm, and a reachable MongoDB server.

Do not overwrite a populated `.env`. Edit `backend/.env` locally to provide a fresh `SECRET_KEY` of at least 32 characters, a valid `MONGODB_URL`, and `DATABASE_NAME` matching the database that holds existing records. Legacy `DB_NAME` is not read by the application. MongoDB runtime validation is deferred; do not assume the default database is the correct one. No Gemini key is needed by the application. Remove any obsolete Gemini setting from the ignored local `.env` manually, and rotate any previously exposed credential that was real.

Copy `frontend/.env.example` to `frontend/.env` if you need a non-default API address. Vite variables are public and must not contain secrets.

Backend, from the repository root in PowerShell:

```powershell
cd backend
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Edit .env locally before starting.
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

Frontend, in another terminal:

```powershell
cd frontend
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```

The frontend defaults to `http://localhost:8000`. API documentation is at `/docs` and readiness is at `/api/health` when the configured backend and MongoDB are available.

## Checks

```powershell
cd backend
.\.venv\Scripts\python.exe -m pip check
.\.venv\Scripts\python.exe -m pytest -v
cd ..\frontend
npm test -- --reporter=dot
npm run lint
npm run build
npm audit --audit-level=low
```

Tests use mocked database dependencies; they do not verify live MongoDB or database-backed login. No paid API calls are used.

## Phase 3 camera privacy and limitations

- Start a session explicitly, then separately enable camera monitoring. Pausing/completing/cancelling, logout, leaving Focus Workspace, camera disconnection, and hiding the browser tab stop camera tracks. Hidden-tab monitoring requires a fresh consent action to resume.
- Camera requests video only at preferred 640x480 and up to 30 FPS. Browser device support and negotiated resolution vary. Camera monitoring requires HTTPS or localhost and `getUserMedia` support.
- Face-api.js upstream code is MIT licensed. Landmark model files come from the official model repository. The upstream model repository does not state a separate model-weight license; confirm redistribution terms before distributing the application.
- Expression outputs are predictions, not measured real-world accuracy or definitive internal emotion. They must not be used to infer concentration, distraction, diagnosis, or mental health. No face embeddings or person identities are created. No raw image, video, landmark, or observation data is stored or transmitted.
- Lighting and blur are not classified. Face box size and frame bounds provide only basic quality checks. Multiple detected faces suspend expression reporting.
- Temporary session data exists only in application memory and disappears when the page closes. There is no persistent session history or MongoDB integration.

## Deferred work and existing blockers

- Live MongoDB connectivity, backend startup with local settings, and database-backed authentication remain deferred. The local JWT secret needs replacement, and the correct existing database name must be confirmed before connecting.
- The old `chat_history` collection and existing records are left untouched, but the chatbot routes and interface are retired.
- The ignored local `.env` may still contain an obsolete Gemini setting. It was not overwritten. Previously exposed credentials should be rotated; removing a file from Git tracking does not erase earlier commits.
- The previously prepared normalized-email index script is retained but not run or applied in this phase. Its duplicate preflight and any index migration remain pending until the database is reachable and its name is confirmed.
- The Well-being Center is a static library. It does not infer needs from facial expressions and is not a substitute for professional support.

## Phase 4 drowsiness monitoring

`eyeAspectRatio.js` computes the six-point EAR for each eye as `(d(P2,P6) + d(P3,P5)) / (2 * d(P1,P4))`. It rejects malformed, nonfinite, degenerate, or substantially asymmetric eye measurements. An asymmetric wink is uncertain rather than bilateral closure. The experimental fallback threshold is 0.20. Both eyes must remain below the active threshold; a unilateral reading interrupts closure. The eye monitor also rejects pronounced off-angle head geometry using the eye centers and nose tip. Optional calibration collects an open-eye baseline and naturally blinking observations; a safe brief closed-eye sample is optional. Median and median absolute deviation produce the threshold. Open-only calibration uses 72% of the open baseline. Calibration remains in memory.

One non-overlapping face/landmark inference loop targets a 200 ms interval and lengthens its delay based on measured inference time. Expression classification runs around once per second; interface refresh is about twice per second. These are targets, not benchmark results. The monitor requires at least five valid observations averaging 2 Hz and rejects gaps over 750 ms before it will track sustained closure. Brief closure below 0.5 seconds does not alert; a continuously supported bilateral closure must reach 5 seconds to produce one event. Three validated events within five minutes are marked repeated.

The 60-second eye-closure calculation is an EAR-based proxy, not clinically validated PERCLOS. It uses valid closed-eye duration divided by valid eye-observation duration and remains unavailable until coverage reaches 30%. Missing faces, multiple faces, invalid landmarks, paused or hidden-tab time, and unsupported gaps are excluded. The optional MAR estimate uses inner-mouth points and reports prolonged mouth opening as a supplementary indicator only; it never alarms by itself. Head orientation is not implemented.

The local Web Audio alarm pulses at alternating pitches for up to 15 seconds and requires a user action to enable. Test alarm sound previews the same pattern. Reopening, invalid monitoring, dismissal, mute, or camera/session shutdown stops it. The app plays at most one alarm per continuous closure. Events and incorrect-alert feedback remain in memory. The feature is experimental and is neither a medical assessment nor a safety-critical monitor. No real-world drowsiness accuracy or false-alarm rate is claimed.

The development-only diagnostic page also offers a synthetic eye scenario. Its generated coordinates exercise calculations and state rules; they do not represent model output or verify real faces. Actual face/webcam inference, cadence, calibration usability, false alarms, and audio still require the Phase 10 manual acceptance checklist below. The production cadence has not been benchmarked on target hardware. MongoDB/JWT/live backend verification and model-weight redistribution licensing remain deferred.

## Phase 5 notifications and recommendations

`frontend/src/services/recommendationEngine.js` validates typed application events and applies deterministic rules. `notificationManager.js` coordinates in-memory notifications, priorities, active study time, reminder intervals, event deduplication, cooldowns, snoozes, dismissal, and feedback. `NotificationProvider` is mounted inside the authenticated application shell; no notification or preference records are sent to FastAPI or MongoDB. Future task and focus-timer event types are contracts only and currently have no producer.

Supported current event types include `PROLONGED_EYE_CLOSURE`, `REPEATED_EYE_CLOSURE`, `MONITORING_UNAVAILABLE`, `MONITORING_QUALITY_LOW`, `MONITORING_RECOVERED`, `STUDY_DURATION_REACHED`, session lifecycle events, and `WELLBEING_CHECKIN_SUBMITTED`. Task, study-goal, focus-interval, and break lifecycle names are reserved integration contracts. Event metadata is restricted to small scalar fields and approved string lists; facial image, video, frame, landmark, and embedding keys are excluded. Notifications contain an ID, rule and source event IDs, optional session ID, category, priority, copy, creation/expiry timestamps, read/dismissed/snoozed state, actions, audio status, and a deduplication key.

Default routine thresholds are 25 minutes for a short study break, 50 minutes for a longer break/stretch suggestion, 20 minutes for eye relaxation, 50 minutes for stretching, and 60 minutes for hydration. Thresholds use accumulated active session timestamps; paused time and time outside sessions are excluded. Compatible reminders are coalesced. One interrupted monitoring condition must persist for 10 seconds while the session and camera consent are active before guidance appears; recovery dismisses the obsolete notice. Camera-free sessions still receive routine study reminders.

Validated Phase 4 prolonged-closure events create a high-priority in-memory notification. The existing Phase 4 `AudioAlertService` remains the only playback path; Phase 5 does not play audio. The notification records whether playback started. Repeated events use predefined rest guidance. No message diagnoses sleepiness or asks a student to study through it.

The notification bell provides unread count, recent history, category filter, mark-read, mark-all-read, dismissal, eligible routine snoozing, optional drowsiness false-alert feedback, and clear-history controls. History is capped at 100 records and expires after 24 hours. Routine snooze options are 5, 10, and 15 minutes; expiry rechecks that the original session and rule are still active. Session completion clears pending routine snoozes and may add a low-priority completion note; cancellation does not. Notifications and settings reset on reload/logout. Settings interval bounds: break 5–240 minutes, hydration 10–240, eye relaxation 5–120, stretching 10–240; audio volume is 0–0.30. Preferences are temporary; persistence is deferred to Phase 8.

The Well-being Center offers an optional self-reported check-in with predefined support copy. The selected response exists only in the mounted page component; it is not included in an event, notification, API request, browser storage, or database. There is no mental-health score, facial-expression inference, chatbot, or Generative AI recommendation.

The development-only diagnostic page at `http://localhost:5173/devtools/landmark-model-check.html` now includes a synthetic notification scenario for reminders, duplicate suppression, snooze, monitoring recovery, drowsiness feedback, and completion. Its events and timestamps are mocked. Production build excludes this page. Run it with `cd frontend; npm.cmd run dev` and open the URL Vite prints if the port differs. Automated Phase 5 checks use fake timestamps; they do not establish reminder timing or usability on a real browser/device.

## Phase 6 focus sessions and timers

Focus Workspace provides Quick Focus (15/5 minutes), Pomodoro (25/5), Extended Focus (50/10), Deep Study (90/15), custom countdowns, and a stopwatch. Countdown bounds are 5–120 focus minutes, 1–30 short-break minutes, and 5–60 long-break minutes, with 1–12 focus cycles. Session title and optional subject label are local metadata. Break starts and next focus intervals can be manual or opted into automatic transitions. Timer completion sounds default off and require both the Settings preference and an explicit audio-enabling gesture.

One in-memory session controller is mounted above the application routes. Focus, stopwatch, and break timing continues across ordinary tab switches, browser minimization and app switches. The clock reconciles on return, and ordinary background timer time can count toward the daily goal. Camera suspension is independent. The Phase 6.5 section below describes the current session-scoped consent and camera resume behavior. Refreshing or closing the page, logout, or authentication expiry clears temporary history, daily-goal settings, and active session state.

Session history is bounded to the latest 100 records and remains in application memory. The Dashboard offers temporary 30/60/120/180 minute daily goals. Active focus time, break time, paused time, completed cycles, camera-consented coverage, and event counts are summaries only. They are not a focus score, evidence of learning, or a mental-health assessment. Facial measurements remain transient and are never stored in session history. MongoDB persistence and task linkage are future work; no database configuration or collection changed in Phase 6.

Phase 10 browser acceptance should additionally cover each timer preset/custom bound, stopwatch, pause/resume, breaks and skip, early end/cancel, automatic transition choices, navigation while active, hidden-tab timing and camera suspension, logout/refresh reset, daily goal notification once per threshold, timer sound preference and user gesture, and camera-free versus explicitly consented sessions. Existing camera manual acceptance remains required.

The existing development-only diagnostic page (`http://localhost:5173/devtools/landmark-model-check.html`) includes **Run synthetic focus timer, pause/resume, completion, and cancellation scenarios**. It uses the real session controller with a fake clock and synthetic configurations, and does not access a camera, account, backend, or database. It is excluded from production builds.

### Phase 6.1 webcam and alarm verification

1. Sign in locally, open **Focus Workspace**, start a session, and explicitly grant camera consent. With your face centered in good light, confirm that **Eye state** becomes **Open**, monitoring quality becomes **good**, and the two EAR values are visible. Blink normally and check that the duration returns to zero without an alarm.
2. If open and closed EAR values do not fall on opposite sides of the default 0.20 threshold, run **Start calibration** and follow the prompts. Check the displayed personal threshold. The closed-eye calibration sample is optional.
3. Select **Enable alarm audio**, adjust **Alarm volume**, and select **Test alarm sound**. Expect a repeating alternating-pitch preview lasting about 2.4 seconds. If playback fails, read the **Audio** status before retrying.
4. While seated, briefly close both eyes for less than five seconds and reopen. The counter should clear. Repeat and hold for about five seconds. The first valid sample at or after five seconds should show **Take a short break** and play the alarm. Check that reopening stops the sound and clears the warning, and that the notification history contains one entry for the closure.
5. Repeat in separate attempts to verify muting, dismissing, pausing, ending, disabling the camera, and losing a reliable view of the face each stop a live alarm. With audio muted, the visual warning should still appear. Turn visibly away or move out of frame before five seconds and confirm that the counter resets. An uninterrupted alarm is capped at 15 seconds of sound.
6. Start a camera-free session and verify that the timer works without camera permission. For a synthetic threshold and reopening check without a webcam or account, open `http://localhost:5173/devtools/landmark-model-check.html` and run the synthetic eye scenario.

## Phase 6.2 eye monitoring diagnostics

From the repository root in PowerShell, install the frontend dependencies and download Google's versioned development model. A separate download keeps the model bundle outside the repository and production build.

```powershell
cd frontend
npm.cmd ci
curl.exe --fail --location --output devtools/face_landmarker.task "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
Get-FileHash devtools/face_landmarker.task -Algorithm SHA256
npm.cmd run dev -- --host localhost --port 5173 --strictPort
```

The expected SHA-256 is `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`. Open [Eye monitoring diagnostics](http://localhost:5173/devtools/eye-monitoring.html). The page has no login, FastAPI, or MongoDB dependency. Both models read the same sampled webcam frame. The MediaPipe runtime and model load from localhost. Stopping the camera or hiding the tab releases the webcam and clears the previews, calibration measurements, and trial summaries. The page does not save or upload webcam data. The comparison page remains development-only. Phase 6.3 uses MediaPipe for eye monitoring in Focus Workspace and face-api.js for expressions.

1. Click **Test Alarm Sound** before turning on the camera. You should hear roughly 2.4 seconds of repeating tones. Adjust **Volume**, then choose **Enable audio** for live tests. Select which model is audible. Both still show independent visual warnings.
2. Check **I consent to local webcam processing**, click **Start camera**, and wait for both models to report ready. Sit facing the webcam with your eyes comfortably open. Confirm that frame IDs advance, the eye outlines follow your eyelids, and valid observations show **Open**. EAR labels are image-side; MediaPipe blendshape labels are anatomical.
3. For each model, click **Collect open-eye baseline** and follow the prompts through natural blinking. Then click **Collect closed-eye baseline** and close both eyes comfortably while the short sample is collected. Inspect the two baselines, active thresholds, accepted counts, and any rejection reasons. Open-only calibration marks the closed-eye response unverified. Raw EAR shows the latest predicted geometry. Validated EAR shows the same measurements after quality and continuity checks. There is no extra EAR smoothing.
4. In **Guided tests**, run **Open eyes**, **Natural blinking**, **Left-eye closure**, **Right-eye closure**, and **Short bilateral closure** in order. Allow the two-second preparation interval. The alarm should stay idle. A wink can display **Unavailable**. Compare the trial medians, accepted states, rejected samples, and latency.
5. Run **Five-second closure**, then **Reopening**, selecting each model as the audible source in separate attempts. With validated bilateral closure, expect one short-break warning and repeating sound on the first sample at or after five seconds. Reopen and check that the sound and warning stop. The alarm should stay silent with audio muted and stops after a maximum of 15 seconds. If the test fails, record the trial statistics and rejection reasons without screenshots or facial coordinates.
6. Turn away, out of frame, or introduce a consenting second subject. Confirm that unreliable observations interrupt closure. Mute or stop the camera while sounding. Separately verify pause, end, camera disable and camera-free sessions in the production Focus Workspace. Repeat the comparison with normal and dimmer light and with glasses if worn.

The comparison uses MediaPipe's CPU/WASM path with a two-face detection limit so it can reject multi-face observations. Its blink blendshapes are displayed and summarized for analysis. Both alarm paths use validated per-eye EAR. The two models run sequentially on each sampled frame, so the displayed cadence is the comparison workload. Main-thread contention, occlusion, and model geometry can limit closure evidence. A browser without frame callbacks falls back to increasing video playback time, which is a weaker freshness signal. Live calibration and alarm behavior require webcam verification.

The pinned `@mediapipe/tasks-vision@0.10.21` package declares Apache-2.0, as do Google's Face Mesh V2, Blendshape V2, and BlazeFace short-range model cards. This development setup downloads the official bundle directly and does not redistribute it. Confirm coverage and applicable license and notice obligations for the exact bundle, its metadata and runtime before redistribution. The license review does not change the existing status of the face-api.js weights.


## Phase 6.3 Focus Workspace production verification

Use the Phase 6.2 setup above to place the official versioned model at `frontend/devtools/face_landmarker.task`. From `frontend` run:

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run preview -- --host localhost --port 4173 --strictPort
```

The build stages the model and the pinned npm package's WASM loader files under `dist/mediapipe/`. A missing model produces a build warning and an unavailable eye-model state at runtime. Use HTTPS or localhost. Run the configured backend and sign in before opening `http://localhost:4173/focus`. Preview is for local verification.

1. Start a study session with camera consent unchecked. Verify elapsed time, pause, resume, and end, with no camera request.
2. In a new session, grant consent and verify **MediaPipe eye model** is **ready**. Turn on **Show MediaPipe eye landmarks** and check that the overlay follows the mirrored preview. **face-api.js expression model** is reported separately. Expand **Eye monitoring diagnostics** to check frame age, rejection reasons, valid observation rate, latency, and coverage.
3. Enable alarm audio, adjust the volume, and use **Test Alarm Sound**. Try open eyes, natural blinks, a wink, and a three-second bilateral closure. All should stay silent. Calibrate both eyes if your measured baseline warrants it.
4. While seated, scroll past the camera section and hold both eyes closed for up to six seconds. Verify **Take a short break** is visible in the viewport and the repeating sound starts on the first valid sample at or after five seconds. Reopen your eyes immediately and verify the sound and warning stop. Repeat three times and verify one event per sustained closure.
5. In separate trials, move out of frame, dismiss the warning, mute the alarm, revoke camera consent, pause, end, and leave the tab. Verify the applicable warning, audio, and camera stop conditions. Introduce a consenting second person and verify closure resets. Check network and browser storage for absence of facial data. Muting stops playback while preserving the visual warning.
6. Use the development [landmark diagnostics](http://localhost:5173/devtools/landmark-model-check.html) and select a webcam source and **Compare MediaPipe alone and combined**. Record accepted samples, valid Hz, longest valid gap, median and p95 by model, and browser refresh gaps. Confirm the focus timer remains responsive during the live preview test. The comparison page and its benchmark are excluded from the production preview.

MediaPipe is the sole eye source. Expressions run as lower-priority work in a dedicated CPU worker using MediaPipe face crops from the same camera stream. The expression worker uses the face-api.js expression network directly and avoids a second face-detection pass. One expression request may be in flight. Slow or failing expression work can be deferred without waiting on it in the eye scheduler. MediaPipe CPU/WASM eye inference runs on the main thread. A synchronous browser stall can still delay sampling, which interrupts continuous closure rather than crediting the gap. The MediaPipe eye path uses the tested pose and EAR thresholds, with two-face detection and an independent per-eye calibration. The previous experimental mouth-opening readout is unavailable on the MediaPipe path pending mapping validation.

### Phase 6.3 local benchmark

Headless Chrome 158 on Windows processed a 640 ? 480 canvas containing Google's public MediaPipe test portrait. Each run measured 10 seconds after warm-up. The test host was also running verification jobs. Inference times are milliseconds. The test measures positive-face throughput and browser refresh gaps for this still image, and actual webcam conditions require separate measurement.

| Pipeline | Valid samples / Hz | MediaPipe median / p95 | Longest valid gap | Browser refresh gap p95 / max |
| --- | ---: | ---: | ---: | ---: |
| MediaPipe alone | 40 / 3.97 | 234.8 / 298.3 | 307.6 | 266.7 / 300.0 |
| MediaPipe plus face-api.js worker | 39 / 3.85 | 247.6 / 329.3 | 350.7 | 266.7 / 333.4 |

The combined run completed one measured expression result in 4,418.3 ms. One sample is insufficient to characterize expression latency. The production preview used a synthetic stream of the same portrait, detected open eyes, advanced the timer, and released its only stream on pause. Webcam and speaker acceptance for `/focus` remains a manual check.

### Phase 6.3 redistribution status

The runtime uses exactly `@mediapipe/tasks-vision@0.10.21` and Google's Face Landmarker `float16/1` archive with the SHA-256 above. The SDK declares Apache-2.0 and Google's component cards and upstream discussion identify Apache-2.0 for the component models. Verify the applicable redistribution terms and notices for the exact shipped SDK and WASM binaries, bundled third-party components, and the archive's geometry metadata before publicly distributing the build. The ignored model file and generated preview build are for local integration verification.

- [MediaPipe SDK release license](https://github.com/google-ai-edge/mediapipe/blob/v0.10.21/LICENSE)
- [Upstream discussion of component licenses for the exact bundle](https://github.com/google-ai-edge/mediapipe-samples/issues/407)
- [Open question about exact archive metadata and WASM redistribution](https://discuss.ai.google.dev/t/mediapipe-face-landmarker-license-coverage-and-third-party-hosting-clarification/197824)

## Phase 6.4.1 background session verification

The session controller reconciles timestamps on periodic updates, visibility changes, browser focus, and page restoration. In a live document, ordinary callback gaps up to 90 seconds in the background can count toward daily goals and study reminders. Explicit freezes, unexplained clock differences, and callback gaps over five seconds in the foreground or 90 seconds in the background are tracked as unverified elapsed time. These spans advance the timer but give no goal or reminder credit. A forward wall-clock gap during a hidden or frozen period can supply elapsed time if the monotonic clock stopped. A foreground clock edit uses monotonic elapsed time. Browsers cannot always distinguish a short sleep from throttling, so elapsed time represents timer activity.

If an interval expires during an uncertain gap, reconcile the current interval once and wait for the user before beginning an additional interval. The browser delivers completion effects when it executes the reconciliation. It may delay them while the page is suspended. Manual pauses survive visibility changes. A hidden page releases its camera stream and clears the eye-closure counter and alarm. **Resume Camera** requires the same active interval, retained consent, a visible page, and a successful permission request.

### Manual acceptance in Focus Workspace

1. Run the local app, sign in, and open `http://localhost:5173/focus`. Start a countdown with the camera off. Compare with an external clock while switching tabs, minimizing, or working in another app for 10?30 seconds. On return, the timer should have advanced and still be running. Repeat with the stopwatch and an active break.
2. Manually pause and repeat the same actions. The timer should retain its paused reading until **Resume Session**. Verify **Take Break**, **Skip Break**, **End Session**, and **Cancel Session**.
3. Select one countdown cycle, enable completion sounds, and leave the tab shortly before the deadline. On return, verify one interval completion, one session history entry, and one completion sound when browser audio is enabled. A focus interval notice and a session-finished notice are distinct events. Repeatedly switch away and return to check for duplicates.
4. Try a sleep or browser suspension long enough to leave a timing gap. Check the **unverified elapsed time** message and confirm that the uncertain focus span does not increase daily-goal progress. If the interval finished, no further automatic intervals should be added for the uncertain span.
5. Enable the webcam and alarm audio. Hide the tab while monitoring is active. Check that the webcam and any active alarm stop. Return and verify the timer kept running and the webcam stays off until **Resume Camera**. After resuming, confirm that a fresh closure starts counting from zero and requires five new validated seconds. Repeat with site camera permission denied; the focus timer should remain usable.

### Consolidated Phase 10 manual acceptance

Use an authorized test account and camera only after explicit consent. Verify positive real-face inference, webcam permission/start/stop and hidden-tab behavior, landmark alignment, calibration usability, drowsiness accuracy and false alarms, target-device inference cadence/performance, and audio enable/mute/volume and alarm termination. Verify study reminder timing across active, paused, resumed, cancelled, and completed sessions; camera-free reminders; duplicate/cooldown behavior; snooze, dismiss, and recovery; notification priority/read/filter usability; and optional check-in behavior. Inspect browser network activity for facial data and well-being values. Also verify live MongoDB connectivity, JWT configuration and expiry, credential rotation, live backend integration, and model-weight redistribution licensing. None of these manual checks is claimed as passed by the automated tests.

## Roadmap

1. Project audit and stabilization (implementation and mocked verification complete; live MongoDB checks deferred).
2. Application restructuring and removal of Generative AI (implemented; mocked verification available).
3. Face detection and facial expression monitoring (landmark integration implemented; manual browser acceptance pending).
4. Drowsiness detection and personal calibration (experimental implementation complete; manual acceptance pending).
5. Smart alerts and rule-based recommendations.
6. Focus session and timer management.
7. Task management and study planning.
8. MongoDB session analytics and reporting.
9. UI/UX redesign and integration.
10. Testing, optimization and deployment.

Positive real-face inference, real webcam acceptance, actual target-device performance, false-alarm evaluation, calibration usability, and audio behavior remain pending for Phase 10. Do not treat the system as safety-critical. Manual MongoDB/JWT/backend verification and model-weight redistribution review also remain pending.

## Product development review

The UI foundation includes responsive navigation, a compact timer across workspace routes, local System/Light/Dark appearance, and a shared forest-green design. It uses Lucide React and serves Inter locally with its OFL notice. Dashboard totals and the Session History table come from the current browser session. Planned tasks, scheduling, and analytics have informational states. The account menu and authentication views use the existing authentication flow.

### Verify the redesigned workspace

1. Sign in to the local app and open Dashboard. Set a daily goal, start a focus session, and navigate back to Dashboard. Check that the top-bar timer advances. End the session and verify recent activity and Session History.
2. In Focus Workspace, switch between presets and stopwatch. Confirm the countdown opens at the full minute, then try manual pause, resume, break, end, and cancel. Enter and exit Focus mode.
3. Repeat the background checklist above. On a real device, minimize, switch applications, sleep and wake, and navigate back from a different page. Browser cache restoration and a hard reload differ because session state is in memory.
4. Enable camera monitoring with consent. Verify the preview, MediaPipe readiness, eye state, audio test, five-second warning, and Resume Camera after returning from a hidden tab.
5. At desktop, tablet, and phone widths, try collapsed and mobile navigation, notification dismissal, account menu, theme switching, the history filters, and the registration form. Check with keyboard navigation and reduced-motion enabled.

Development stops here for review. Phase 7 is the separate persistence and account profile phase.


## Phase 6.5 background camera monitoring

Start the backend using the local setup above. From `frontend`, run `npm.cmd run dev`, sign in, and open [Focus Workspace](http://localhost:5173/focus). Use the address printed by Vite if the port differs. For the production build, run `npm.cmd run build` and `npm.cmd run preview -- --host localhost --port 4173`, then open [the production preview](http://localhost:4173/focus). Follow the existing model setup above. Both camera access and browser notifications require a secure context or localhost.

The authenticated application owns one camera stream. The Focus Workspace preview attaches to that stream while the application continues monitoring across internal pages. Camera permission and permission to monitor outside the current tab/app are separate. The background choice lasts for the study session, defaults to off, and is cleared by consent revocation or the end of the session. Pause and break suspend capture and automatically recover on return to focus. Stop Camera, a browser freeze, and capture or permission failures require Resume Camera. The timer remains independent. During active focus with background permission, Chromium browsers that expose a window track processor can deliver frames without video painting. Other browsers can use fresh compositor callbacks when available. If delivery or execution stalls, eye state becomes unavailable once the page can run. Switching frame sources clears any current eye-closure timer. The expression worker stays in use for foreground monitoring and pauses expression inference while the page is hidden.

The technical diagnostics report validated and interrupted duration in memory while monitoring is authorized and focus is active. Pauses, breaks and camera-free time are outside that measurement window. Camera frames, landmarks, expression estimates and these monitoring metrics stay local and are never written to a database. Browser notifications are optional, require separate permission and show generic reminder text. Desktop notification support depends on the browser, OS and notification settings. FocusMind must still be running to generate an alert.

### Manual browser acceptance

1. Start a session without consenting. Switch tabs and visit Dashboard. Confirm the timer advances and **Camera disabled** remains visible with the camera indicator off.
2. Return to Focus Workspace and consent to the camera only. Verify the preview and **Monitoring active**. Switch tabs and return. Confirm the camera stopped, the timer advanced, and **Resume Camera** is available.
3. Resume the camera, enable background monitoring and enable alarm audio. Use **Test Alarm Sound** and set an audible volume. Navigate to Dashboard or Settings and confirm camera monitoring and the timer continue. Return to Focus Workspace and inspect frame source, freshness, inference latency and monitoring quality.
4. Test a separate browser tab, minimized browser and another application individually. While keeping your face within view, try normal blinking, single-eye closure and a three-second bilateral closure. Each should remain silent. Try a sustained closure and verify one alarm after five validated seconds if monitoring stays reliable. Reopen your eyes and verify the alarm stops. Repeat from another FocusMind page and check the global **Take a short break** warning.
5. Move out of frame, cover the camera, or let the system suspend. The app should report **Monitoring interrupted** and clear closure continuity, with no alarm from the gap. Record the browser and OS, the action, whether the camera stayed live, and the result. A frozen page cannot update until execution resumes.
6. Enable browser notifications separately and repeat the sustained-closure test while another tab or app is active. Check whether the OS displays the break warning. Also test denying permission and disabling the opt-in. The in-app warning and audio controls remain available independently.
7. Test **Stop Camera** from another FocusMind page. Verify the physical camera indicator goes off and the timer continues. Repeat for manual pause, break, end, cancel and logout. Resume focus after a break or pause and verify the camera restarts automatically. After **Stop Camera**, verify the camera stays off until **Resume Camera** is pressed. Start a new session and verify both camera and background consent are off.

### Phase 6.5.1 recovery and statistics checks

- Grant both camera choices, pause and resume, then take and finish a manual break. Capture should stop during the pause or break and initialize automatically when focus returns. Repeat with automatic breaks and automatic next intervals enabled for at least two cycles.
- During a recovered focus interval, switch tabs and check the five-second alarm, then reopen your eyes. Confirm one warning and alarm per validated closure. While focused, select **Stop Camera**, then pause and resume the timer. The camera should stay off. Uncheck camera consent to revoke both choices for the session. Disconnect the device or deny permission and verify that a later focus interval does not silently retry.
- Compare **Session active focus** with **Current focus interval** after a break. Session time, valid camera observation time, valid eye-monitoring time, face-present time and expression counts carry forward. Pause and break time are separate. Ending the session freezes the same totals available in temporary Session History.
- Coverage percentages use verified timer time during which camera monitoring was expected. A fresh no-face or multiple-face observation can contribute to camera observation coverage. Valid eye coverage requires consecutive accepted eye observations. The difference between eligible time and valid camera observation time is shown as monitoring interruptions. Unverified timer focus and camera-free focus are separate values.


## Phase 7 ? Saved study activity

Start MongoDB and configure the existing backend settings as documented above. Use the existing database that contains your `users` collection. Run the existing email-index preflight and apply script as appropriate for that database. Phase 7 uses each existing user's MongoDB ObjectId. It does not modify existing user documents. Sign out and sign in once after upgrading to replace email-subject tokens with account-ID tokens.

The backend creates the Phase 7 session indexes at startup. Its MongoDB role needs permission to create these indexes in addition to normal application reads and writes. Session IDs are unique per owner. Deleting a session removes its activity payload while retaining its owner/session key so a delayed retry cannot recreate it.

| Collection | Purpose and indexes |
| --- | --- |
| `users` | Stable account identity via `_id`. Keep the existing unique email index from the account migration script. |
| `study_sessions` | Timer history. Unique `(owner_id, session_id)`, plus indexes for owner/date and owner/status/date ordering. |
| `study_settings` | Daily and weekly goals, saved focus defaults, theme, reminder and audio preferences. One document per account via `_id`. |
| `study_history_consents` | Separate opt-ins with version and update timestamp for derived monitoring and voluntary check-in history. One document per account via `_id`. |
| `face_emotions` | Legacy data only. The write route returns HTTP 410. The monitoring history deletion control removes records belonging to the signed-in account. |

`PUT /api/study/sessions/{session_id}` saves an immutable finished session. Replaying the same payload is safe. `GET /api/study/sessions` supports subject, status, date bounds and pagination. `DELETE /api/study/sessions/{session_id}` removes the saved activity. `GET /api/study/summary?today=YYYY-MM-DD` calculates saved Dashboard totals and separate daily and Monday-based weekly verified focus totals. `GET/PATCH /api/study/settings` reads or updates preferences. `GET /api/study/history-consents`, `PUT /api/study/history-consents/{category}`, and `DELETE /api/study/sensitive-history/{category}` manage separate permissions and category deletion. See backend `/docs` for the contract.

The browser retries finished session saves on reconnect, on sign-in to the same account, or through **Retry session saves**. The account-scoped retry copy contains only allowlisted timer records and is removed after acknowledgement. Unsaved preference edits are held in the open tab until retry. Session History and Dashboard report saved activity, with ongoing verified focus also contributing to the goal progress while a session runs. A page reload does not resume an unfinished timer.

Camera measurements, expressions, closure events, and check-in answers remain in memory. The Settings opt-ins and deletion controls establish separate choices for future history. There is no derived-data or well-being history writer in this release.

### Manual acceptance

1. Start the backend and frontend. Sign in with a test account and end a camera-free stopwatch session. End a countdown early and cancel another. Confirm the expected statuses and durations in Session History.
2. Refresh, sign out, and sign in again. Use subject, date and status filters and paginate when enough sessions exist. Confirm Dashboard totals and saved daily and weekly goals. Change theme, reminder preferences or a focus preset, then reload and verify the saved setting.
3. Disconnect the frontend from the backend before finishing a session. Confirm the retry notice, restore connectivity, then retry and verify a single row. Delete that session and confirm the history and Dashboard update.
4. Sign in to a second account and verify data isolation. On the first account, verify that the two history permissions are independent and deletion revokes only the corresponding permission. Inspect the session save request and confirm it contains timer data only.
5. With webcam consent, run multiple focus intervals with a pause and a break. Verify camera-free and unverified time are separate, valid eye time is at most face-present time, and camera observation time is at most monitoring-eligible focus. Check the cumulative totals before reload. Webcam statistics are not saved with timer history.

To include the real-MongoDB regression, run `$env:FOCUSMIND_TEST_REAL_MONGO = "1"` and `python -m pytest -q` from `backend`. The test only uses a generated, disposable database on localhost.


## Phase 8 ? Task Manager

Open [Task Manager](http://localhost:5173/tasks) or choose **New Task** on Dashboard. A title is sufficient. Add labels through **Manage subjects and categories**. Due dates use the browser's local calendar day. Pending, in-progress and completed are distinct states. Today, Upcoming and Overdue focus on incomplete work.

Study time progress is verified focus from saved linked sessions divided by the optional estimate. Subtask progress is completed subtasks divided by the number of subtasks. These two measures are independent. The task checkbox and the **Mark Task Complete** action after a linked session are explicit completion actions. Task completion and reopening timestamps are retained in a bounded transition history.

`tasks`, `subjects`, and `categories` use MongoDB ObjectIds and owner-scoped queries. Task indexes cover update order, status/due date, subject and category. Label indexes enforce a unique active name within an account. `study_sessions` adds an owner/validated-task/start index. Task and label deletion archives the record. Session History retains server-validated names captured when activity was saved. Archived tasks and labels cannot be used for new associations. An offline save with an unavailable association offers **Save without task or subject**. The previous raw Phase 7 IDs do not contribute task credit because they were not validated.

| Endpoint | Usage |
| --- | --- |
| `GET/POST /api/tasks` | Paginate, filter and sort tasks, or create a task |
| `GET/PATCH/DELETE /api/tasks/{id}` | Read, edit or archive a task |
| `POST /api/tasks/{id}/complete`, `POST /api/tasks/{id}/reopen` | Explicit status transitions |
| `POST /api/tasks/{id}/subtasks` | Add a subtask |
| `PATCH/DELETE /api/tasks/{id}/subtasks/{subtask_id}` | Change a subtask title or completion, or remove it |
| `GET /api/tasks/summary?today=YYYY-MM-DD` | Dashboard counts and focus shortcuts |
| `GET/POST /api/subjects`, `GET/POST /api/categories` | List or create labels |
| `PATCH/DELETE /api/subjects/{id}`, `PATCH/DELETE /api/categories/{id}` | Rename or archive a label |
| `GET /api/study/sessions?task_id={id}` | Page through validated saved sessions linked to a task |

Task time uses saved active focus minus unverified focus, including verified focus in cancelled sessions. Session saves are already unique by owner and session ID, so retries add no extra credit. Deleting a saved session removes its credit. No additional camera data is saved.

### Phase 9 integration contract

A future plan occurrence owns a list of task IDs. Validate each task and occurrence against the authenticated owner when assigning or saving links. A saved session may carry both a task ID and an occurrence ID. Task totals count each verified linked session once. Occurrence totals count only verified focus linked to that occurrence. Evaluate per-occurrence completion from configured duration and task-completion requirements. Task due dates, completion transitions, and the session snapshots of subject and category are available for later reminders and reporting.

### Manual acceptance

1. Create a title-only task on Dashboard. From Task Manager, edit a task, add a subject and category, assign a priority, due date and estimate, and add subtasks. Check Today, Upcoming, Completed, Overdue, search, sort and filters.
2. Complete each subtask and confirm the parent stays incomplete. Complete and reopen the parent explicitly. Refresh and sign in again, then check that a second account has separate data.
3. Start two focus sessions from the same task. Verify the displayed task and subject, test one camera-free session and one with camera consent, and confirm that saving adds each session once. Expand linked sessions, retry a save after disconnecting, and delete one session from Session History to check that progress decreases.
4. Finish a linked session and use **Mark Task Complete**. Delete a task and confirm the study records remain. Try saving an offline session after its task was deleted and check the explicit unlink option.
5. At phone, tablet and desktop widths, test theme changes, tab navigation, the create/edit dialog and keyboard dismissal. Verify Dashboard shows actual saved task counts and focus shortcuts.


## Phase 9 Study Planner

Open [Study Planner](http://localhost:5173/planner). Use Day, Week, or Month, or enter a date directly. Task deadlines come from Task Manager. A scheduled plan has start and end times, including overnight blocks. A flexible plan uses the selected local day and is due at its next local midnight. Scheduled overlaps are advisory.

New plans can repeat daily or on selected weekdays. Each series owns an IANA time zone and materialized, stable occurrence IDs. The backend uses `tzdata` on Windows. Spring-forward gaps move the requested wall time forward by the gap. Repeated fall-back times use the earlier instant. Occurrences retain UTC bounds and indicate an adjustment when a requested wall time moved. Install the current backend requirements before running the planner.

### Storage and endpoints

| Collection | Storage and indexes |
|---|---|
| `study_plans` | Owner-scoped schedule revisions, with unique owner/request ID and owner/first date indexes |
| `study_plan_occurrences` | Owner-scoped calendar occurrences, with unique owner/series/slot plus owner/date/time, owner/task/date and owner/replacement-date indexes |
| `study_sessions` | Existing session uniqueness plus owner/verified occurrence/start index |
| `tasks` and `study_settings` | Task completion transitions and dated daily/weekly goal edits respectively |

- `GET /api/planner/plans`, `POST /api/planner/plans` list and create schedules. Creation requires an `Idempotency-Key` header containing a 24-character lowercase hex identifier.
- `GET/PATCH /api/planner/plans/{id}` and `POST /api/planner/plans/{id}/cancel` read, revise, or cancel a future series schedule.
- `GET /api/planner/occurrences?first=YYYY-MM-DD&before=YYYY-MM-DD` lists occurrences and deadlines in an exclusive, at most 62-day range. Occurrences support pagination and status, subject, and task filters.
- `GET/PATCH /api/planner/occurrences/{id}` read or edit one occurrence. The `cancel`, `complete`, `reopen`, `reschedule`, `carry-forward`, and `claim-reminder` actions are POST requests under that resource.
- `GET /api/planner/summary?day=YYYY-MM-DD` returns daily achievements, upcoming plans and deadlines. `GET /api/study/sessions?occurrence_id={id}` filters using verified occurrence linkage.

### Credit and history

An occurrence can share existing tasks with other occurrences. Task-based and combined completion require at least one required task. Task completion stays explicit and independent of timer duration. For elapsed occurrences, task completion is evaluated from transitions before the occurrence cutoff. A later reopening does not change that earlier outcome. Archiving an incomplete required task leaves that requirement unmet. Manual completion and reopening are explicit.

A focus session may link a plan occurrence and a linked task. The session subject comes from the selected task when assigned, otherwise from the plan. A launch may occur on the scheduled local day before the displayed start. A session that started before the cutoff may finish or save later and can still contribute verified time. Unverified focus is excluded. Deletion removes credit and recalculates automatic outcomes. A stale edit or invalid link offers an explicit unlinked save, while replay of an already accepted payload remains idempotent.

Rescheduling and Carry Forward create one replacement and preserve the source occurrence. The replacement starts with zero credited time and a snapshot of the source's remaining target. A later save for the source updates only that occurrence. A source and replacement can each be inspected. Today's achievement aggregates by each occurrence's scheduled local date. Overall daily focus uses saved verified focus on the timer's recorded calendar date, independent of planner attribution.

Plan reminders are opt-in and use the existing notification system. Scheduled occurrences can be claimed once in the 15 minutes before their start. Flexible plans do not have a start reminder. Desktop notifications require browser permission and a separate opt-in. Reminders can be delayed or missed when the application is closed or suspended.

### Manual acceptance

1. Create a flexible plan and a scheduled recurring plan. Associate shared tasks, create another task without leaving the plan editor, and confirm deadlines appear in all calendar views.
2. Create overlapping scheduled plans. Confirm the warning allows saving. Edit a future series, inspect the original occurrences, and carry a missed or partial occurrence forward. Confirm its replacement starts with zero credited time.
3. Start once from the plan alone and once with a linked task. Check the timer recommendation, override it, and save. Verify planner and task totals, retry an offline save, then delete a saved session and verify the credit is removed once.
4. Exercise duration, required task, combined and manual completion. Reopen a task after an occurrence's cutoff and verify that earlier completion is preserved. Check Dashboard and Session History, then confirm another account cannot see the plans.
5. Enable a scheduled reminder and optional browser delivery. Verify a single notification across two open tabs. Check the date controls, form labels, and dialog keyboard behavior across desktop and mobile layouts.

Phase 10 can use stable occurrence IDs, original and replacement links, planned targets, verified session attribution, task completion transitions, dated goal edits, and outcome timestamps. There is no analytics dashboard change in Phase 9.


## Phase 10.1 Study Analytics

Open [Study Analytics](http://localhost:5173/analytics) after signing in. The report has day, week, month, and custom ranges. URL parameters retain the selected section, dates, time zone, subject, task, and plan. The reporting window is inclusive of the first local date and exclusive of the API's `before` date. The previous report uses the same filters and availability rules, including whole previous months for month presets.

| Metric | Definition |
| --- | --- |
| Verified study | Saved verified focus placed in the selected dates plus legacy totals on their original saved civil dates. Verified time without a reliable placement contributes to the period total only if the full session is contained in the period. |
| Session counts and average | Sessions starting inside the reporting window. Average verified session duration uses their whole-session verified totals. |
| Completed and average focus intervals | Intervals ending within the window. The average uses recorded active timer time and includes the sample count. |
| Break time | UTC-placed break time, plus known break totals for fully contained sessions. Daily stacked charts use placed spans only. |
| Daily and weekly goals | Account-wide verified activity against recorded dated targets. Weekly results cover full Monday-based weeks. Unknown targets and date placement that cannot support goal evaluation are unavailable. |
| Tasks | Incomplete, overdue and completed as of the window's end. The completion-rate cohort contains tasks due within the selected dates. Completion trends count explicit transitions. |
| Planner | Occurrences scheduled for the selected dates, with verified saved credit owned by each occurrence. Cancelled targets are excluded from the planned total. Replacement activity is counted on the new occurrence's date. |
| Well-being activity | Timer-only descriptive values. An uninterrupted run uses contiguous reliable focus spans. A long run has at least 60 verified minutes within the reporting window. |

The backend serves `GET /api/analytics/report` for the combined dashboard and `GET /api/analytics/overview`, `/performance`, `/tasks`, `/planner`, and `/wellbeing` under the same prefix. Use `first`, `before`, `tz`, and optional `period`, `subject_id`, `task_id`, or `plan_id`. `GET /api/analytics/options` lists owner-scoped filter choices, including historical labels. Windows are limited to 366 days, with additional record and recurrence expansion limits. Narrow large reports when prompted.

New `study_sessions.data.timer_spans` stores versioned UTC focus and break spans and explicit unplaced totals. The `study_owner_report_window` index covers owner, session end and session start. Legacy sessions can still be replayed. Historic browser-date focus remains visible, but hourly charts and break placement require UTC spans. The report distinguishes unverified elapsed time from verified timer time and does not collect camera or voluntary check-in history. All charts use the same values as their accessible tables.

### Local MongoDB preparation for Phase 10.2

The existing configured deployment reports standalone topology. Ordinary analytics works there. For an isolated transaction-capable test, use a different data directory and a spare loopback port. Run the commands below only when preparing Phase 10.2. Select an empty directory created for that purpose. The existing MongoDB service, its data directory, and the project's ordinary `.env` should stay in place. [MongoDB development replica set documentation](https://www.mongodb.com/docs/manual/tutorial/deploy-replica-set-for-testing/)

In a separate PowerShell window, replace the path below with that empty directory:

```powershell
mongod --replSet focusmindPhase102 --port 27018 --bind_ip 127.0.0.1 --dbpath "D:\MongoDB\focusmind-phase102-test"
```

Connect to the new port from a second window and initialize only that instance:

```powershell
mongosh "mongodb://127.0.0.1:27018/admin?directConnection=true"
```

```javascript
rs.initiate({ _id: "focusmindPhase102", members: [{ _id: 0, host: "127.0.0.1:27018" }] })
db.hello()
```

If `mongosh` is unavailable, run this once from backend after starting the isolated, uninitialized process.

```powershell
.\venv\Scripts\python.exe -c 'from pymongo import MongoClient; c = MongoClient("mongodb://127.0.0.1:27018/?directConnection=true", serverSelectionTimeoutMS=5000); print(c.admin.command("replSetInitiate", {"_id": "focusmindPhase102", "members": [{"_id": 0, "host": "127.0.0.1:27018"}]}))'
```

Wait for `isWritablePrimary: true` and `setName: "focusmindPhase102"`. For an isolated backend process, set `MONGODB_URL=mongodb://127.0.0.1:27018/?replicaSet=focusmindPhase102` and use a fresh test database name. Run an actual transaction integration test against the disposable database before enabling sensitive writes. Keep a single-node setup local and use test data only. [MongoDB replica set initialization](https://www.mongodb.com/docs/manual/reference/method/rs.initiate/)

### Manual acceptance

1. On a test account, save a study session with a focus interval and break. Compare Dashboard, Session History, and the same reporting dates in Study Analytics. Open a chart's data table and compare its values with the tooltip.
2. Change the reporting zone and review UTC-spanned activity near midnight. Compare a period containing legacy sessions and verify that missing detailed coverage is visible. Check unknown goals and a comparison with no previous sessions.
3. Save focus linked to a task and a plan occurrence. Complete and reopen the task, carry the plan forward, and delete a saved session. Verify totals recalculate without transferring credit to the replacement.
4. Share or reload the report URL and check date, zone, and dimension filters. Sign in to a second account and check isolation. Verify light, dark, and system themes at desktop and mobile sizes.

### Phase 10.2 monitoring history and isolated transaction testing

Monitoring history requires a fresh opt-in in Settings. It is independent of live camera use and background permission. The server issues a generation when consent changes. Only observations after enablement are eligible. Revocation invalidates pending writes while existing records remain available until expiry. Delete Monitoring History revokes consent and removes saved current and legacy monitoring records. The account's ordinary study sessions remain available.

The monitoring collection has an owner and session unique index, an owner and session-end reporting index and an expiry TTL index. Uploads and privacy actions coordinate through MongoDB transactions. Uploads also write a fence on the ordinary session so concurrent session deletion removes the sensitive record or causes the upload to fail. Retention is measured from session end. Shortening retention also shortens existing deadlines. Extending retention applies to future uploads. Reads exclude expired records immediately even when the TTL worker has yet to remove them.

A local setup can use the isolated replica-set commands above. Run MongoDB bound to loopback with an empty directory on port 27018. Wait for primary election before starting the backend with process-local environment overrides. Use a unique development database and dedicated test accounts. This replica set has one member and is intended for local testing.

```powershell
# Run in backend with the isolated replica set already primary.
$env:MONGODB_URL = "mongodb://127.0.0.1:27018/?replicaSet=focusmindPhase102"
$env:DATABASE_NAME = "focusmind_phase102_dev"
.\venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Run these verification commands from another PowerShell in backend. They use disposable databases, test an actual transaction across collections, and exercise both the standalone service on port 27017 and isolated replica set on port 27018.

```powershell
$env:FOCUSMIND_TEST_REAL_MONGO = "1"
$env:FOCUSMIND_TEST_REPLICA = "1"
.\venv\Scripts\python.exe -m pytest -q
```

The server checks topology and verifies that transactional writes can commit before accepting optional history. A standalone server continues to serve live camera monitoring, ordinary session details and study reports. The isolated setup can be stopped independently of the existing MongoDB service.

Monitoring coverage uses consented monitoring-eligible verified timer time as its denominator. Camera coverage measures fresh observations. Valid eye coverage additionally requires reliable bilateral eye classification. Closure durations end at the last valid closed observation. A warning marker records reaching the five-second threshold and does not establish audible playback. Expression duration estimates accepted sampling between nearby results and excludes known gaps, including hidden-tab deferral. Expression totals are category counts per UTC minute. Monitoring reports use the selected local date and attach events to their start date. Individual Session Analysis shows saved timer phases and available monitoring events. Sessions from before this release only display timing detail that was actually saved.

Sensitive payloads remain in memory in the client and are sent separately after the ordinary study save succeeds. They are discarded on account changes, revocation, deletion and tab close. An optional upload that fails is not written to the ordinary offline queue. The browser receives no-store responses for private reports. Live monitoring measurements and warnings do not imply concentration, productivity, sleep or a medical condition.
