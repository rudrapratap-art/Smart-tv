# Smart Classroom (LG webOS + Mobile Controller)

## Features
- TV presentation screen (`/tv.html`) with bilingual questions and standard remote keyboard controls.
- Mobile/desktop dashboard, question bank, CSV import/export, timer and performance view.
- Socket.IO live sync between TV and controller.
- Supabase-backed permanent question bank and saved room presentation state.
- Telegram admin bot for classroom controls and question-bank management.

## Run locally
1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in the environment variables.
4. Apply `supabase/schema.sql` to the Supabase project's SQL Editor.
5. Run `npm start` and open `http://localhost:3000`.

## Render environment variables
Set these in Render Dashboard → your Web Service → Environment:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server only; never put this in frontend code or GitHub)
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_ADMIN_ID` (your numeric Telegram user ID)
- `PUBLIC_BASE_URL` (Render HTTPS URL, no trailing slash)
- `TELEGRAM_WEBHOOK_SECRET` (random secret, 32+ characters)
- `CLASSROOM_ROOM` (optional, defaults to CLASS10)
- `CLASSROOM_ADMIN_KEY` (required for the teacher dashboard to read the private question bank, use AI generation, and control the classroom; keep it private)
- `OPENROUTER_API_KEY` (required for AI question generation and AI Assistant chat)
- `OPENROUTER_MODEL` (optional; defaults to `openrouter/free`)

## Telegram commands
- `/start` or `/help` — help
- `/ai` — start Smart Classroom AI Assistant chat (general study tutor + question-bank assistant)
- `/aistop` — stop AI chat mode
- AI chat can answer study questions, report total/subject/class/chapter question counts, list syllabus chapters, search saved questions, and generate additional MCQs.
- Database reads and MCQ generation are admin-only. Generated questions are shown in a preview; they are saved only after an authorized admin presses **Confirm & Save**. Existing questions are preserved and exact duplicates are skipped.
- `/status` — room and current question
- `/select` — choose Class → Subject → Chapter and load only those questions on the TV
- `/next`, `/prev` — navigate
- `/answer`, `/hide` — reveal/hide answer
- `/list` — list first 30 questions with IDs
- `/csv` — show CSV import format and preview workflow
- `/csvtemplate` — download a ready-to-edit sample CSV file
- `/backup` — send the full question bank as JSON and CSV files
- `/restore` — restore questions from a JSON backup after preview and confirmation
- `/quiz` — start the currently selected question as a live quiz in the Telegram class group (admin only)
- `/quizstop` — stop the active group quiz and show response totals
- Send a `.csv` document to the bot to preview the first five questions, then Confirm or Cancel before importing.
- CSV class values are preserved exactly as written. Use the exact existing Question Bank catalog value (for example, `10`, not `Class 10` when the catalog uses `10`). The web importer rejects blank class/subject/chapter values and skips duplicate questions within the same class category. CSV headers: `cls,subject,chapter,hi,en,A,B,C,D,answer,explain`. Answer accepts A/B/C/D or 0/1/2/3. Hindi or English question text is required; explanation is optional. Maximum 1,000 questions and 5 MB per file. The import is not saved until Confirm is pressed (preview expires after 15 minutes). Existing questions are preserved and exact duplicate questions are skipped.
- `/add Class 8 | Science | Chapter | Hindi question | English question | A | B | C | D | Answer(A-D) | Explanation`
- `/edit QUESTION_ID | Class 8 | Science | Chapter | Hindi question | English question | A | B | C | D | Answer(A-D) | Explanation`
- Send a `.json` backup created by `/backup` to preview and restore it. Restore appends missing questions, skips duplicates, and never deletes existing questions. Preview confirmation expires after 15 minutes.
- `/delete QUESTION_ID`
- `/setduration <minutes>` — set quiz duration (1–480 minutes)
- `/setquestions <count>` — set number of questions in quiz (1–500)
- `/quizstart` — start the timed quiz with configured settings
- `/quizstop` — stop the quiz and return to normal mode
- `/quizstatus` — show quiz configuration and remaining time

The bot is restricted to the Telegram user ID configured in `TELEGRAM_ADMIN_ID`. The webhook endpoint checks Telegram's secret-token header. The Supabase service key is used only on the Node server. The public TV view is read-only; the teacher dashboard must be configured with `CLASSROOM_ADMIN_KEY`. The question API and teacher Socket.IO writes reject unauthenticated clients, and unrevealed answers are removed from public TV updates.

## Database setup (run in this exact order)
Open Supabase Dashboard → SQL Editor and run each file below once, in order:

1. `supabase/schema.sql` — core question bank, classroom state, Telegram quiz tables, syllabus catalog, and the daily retention job.
2. `supabase/student_analytics.sql` — guest quiz attempts and student performance history.
3. `supabase/gamification_advanced.sql` — points, badges, Team Battles, battle answers, and the extended two-month retention cleanup.
4. `supabase/audit_security_fixes.sql` — private per-student Team Battle access-code hashes.
5. `supabase/teacher_dashboard.sql` — teacher-managed student roster and attendance.

**Do not skip the later SQL files on a fresh project.** The website and bot use tables created by these files; applying only `schema.sql` leaves student analytics, rewards, Team Battle, and teacher attendance features without their required tables.

RLS is enabled and browser roles have no table privileges; only the backend service role can access these tables. Keep `SUPABASE_SERVICE_ROLE_KEY` on the server and never add it to frontend code.

## Deployment notes
Use a Render **Web Service** with build command `npm install` and start command `npm start`. Configure all environment variables before deploying. Render Free services can sleep after inactivity; Telegram webhook updates may be delayed while the service wakes.

## LG TV
Open `/tv.html` on the TV and the dashboard on the phone. Use the same room code. If the TV's remote keyboard navigation is limited, use the mobile Controller.

## Existing browser data
The existing V3 question bank is stored in each browser's localStorage. This integration does not automatically upload those private browser records. Export them as CSV and import them into the database through the dashboard or use the bot's `/add` command after setup.


### Telegram live quiz setup
1. Add the bot to the class Telegram group and make it an administrator (allow it to send messages).
2. An authorized teacher selects the class/subject/chapter in the bot, then sends `/quiz` in the class group.
3. Students tap one of the four inline options. The first answer per Telegram account is recorded; repeat taps are rejected.
4. The teacher sends `/quizstop` in the same group to close the quiz and see response totals and the correct option.
5. Quiz sessions and responses are stored in Supabase. The correct answer is not shown to students when they submit.

## Phase 4 – Gamification
- Guest practice tests award 10 points per correct answer, a completion bonus, and a perfect-score bonus.
- First Quiz, Quiz Ace, Century Club, 7-Day Streak, and Perfect Score badges are awarded automatically.
- Dashboard → Rewards shows class/all-time, daily, weekly, and monthly leaderboards.
- Teachers can create a two-team battle from Rewards. Start it, share the Student Battle link, and view team scores. The TV display shows a live team scoreboard while a battle is active.
- Team Battle answers add points to the same student leaderboard.

## Phase 5 – Advanced Classroom
- Dashboard → Advanced AI includes Voice AI Teacher. It uses the existing AI doubt solver; speech recognition/synthesis depend on browser support.
- Image Questions accepts JPG, PNG, and WEBP images up to 5 MB. Configure `IMAGE_QUESTION_MODEL` to a vision-capable model supported by the configured OpenRouter/FreeModel provider. Not every free model supports images.
- Offline Practice downloads up to 50 questions per Class/Subject/Chapter to that browser's local storage. Open `/offline.html` after the pack is downloaded. Each phone/TV must download its own pack; offline results are stored locally and are not synced until a future online-sync enhancement.
- Offline answer keys are stored on the same device because local grading must work without a server connection. Do not use offline packs on a shared/public device.


## Guest Mode data integrity note
- Guest Practice is intentionally login-free. Student display names are not verified identities, so leaderboard names can be reused or impersonated by another visitor. Quiz scoring is checked server-side, but use the Teacher-managed roster and Attendance records for official class records.
- Team Battle access codes are private per-student credentials. Share each code only with its assigned student; regenerate a Battle if a code is exposed.

## Phase 4–5 database
Run `supabase/gamification_advanced.sql` in Supabase SQL Editor. It creates the points, badges, Team Battle, and answer tables with RLS enabled and service-role-only privileges. It also extends the existing two-month retention function; the existing daily cleanup schedule is retained. The daily cleanup now also removes attendance history older than two months while keeping the active teacher roster.
