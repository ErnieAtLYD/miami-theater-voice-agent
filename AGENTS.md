# AGENTS.md

## Key Commands

- `npm test` - Run all tests (unit + integration)
- `npm run test:unit` - Run unit tests only
- `npm run test:integration` - Run integration tests only
- `npm run test:coverage` - Run tests with coverage report
- `vercel dev` - Local development with serverless functions
- `vercel deploy` - Deploy to Vercel platform

## Architecture

### Core Components

**API Endpoints:**
- `api/showtimes.js` - Main query endpoint for voice agent integration
- `api/cron/ingest-showtimes.js` - Automated data ingestion (runs every 30 minutes)
- `api/twilio/voicemail.js` - Twilio TwiML endpoint for voicemail recording
- `api/twilio/voicemail-callback.js` - Handles completed recordings and notifications
- `api/twilio/voicemail-transcription.js` - Processes transcription results
- `api/twilio/recording-status.js` - Handles recording status updates
- `api/voicemail/list.js` - Staff API/dashboard for viewing voicemails (API + HTML)
- `api/voicemail/dashboard.js` - Password-protected web dashboard for staff
- `api/voicemail/delete.js` - Authenticated DELETE endpoint for removing voicemails

**Data Flow:**

*Showtimes System:*
1. Cron job fetches from Agile WebSales API every 30 minutes
2. Raw theater data is processed and cached in Upstash
3. Voice agent queries the processed data through various filters

*Voicemail System:*
**Note:** Twilio voicemail endpoints are accessed directly by a configured Twilio phone number, NOT via ElevenLabs webhook. ElevenLabs agents have native call transfer capabilities - use those instead of building custom webhook tools for call routing.

1. Caller dials Twilio phone number configured to use voicemail endpoint
2. Twilio invokes `/api/twilio/voicemail` and receives TwiML instructions
3. Twilio records message (up to 3 minutes) and transcribes
4. Recording completed → callback stores in Redis
5. Email notification sent to staff via Resend
6. Discord notification sent to configured webhook (if enabled)
7. Transcription complete → second email and Discord notification with text
8. Staff accesses via dashboard at `/api/voicemail/list`
9. Staff can delete voicemails via dashboard to manage storage

### Data Structure

**Showtimes Data:**
The application transforms Agile WebSales data into optimized structures:
- `movies` - Array of all available movies with showtimes
- `by_date` - Hash map for date-based queries
- `weekend` - Pre-filtered Friday/Saturday/Sunday showtimes
- `upcoming` - Next 7 days of showtimes

**Voicemail Data:**
Stored in Redis with the following structure:
- `voicemails:index` - Sorted set of voicemail IDs by timestamp
- `voicemail:{RecordingSid}` - Individual voicemail records containing:
  - Recording URL and duration
  - Caller information (from, to, callSid)
  - Transcription text (when available)
  - Status and timestamps
  - Listen status (listened/unlistened)

### Query Parameters

The showtimes API supports:
- `date` - Specific date lookup (YYYY-MM-DD)
- `movie_title` - Movie name search (partial matching)
- `day_type` - 'weekend', 'today', 'tomorrow'
- `time_preference` - 'evening', 'afternoon', 'night'

### Environment Variables

**Naming Convention & Precedence:**

The application supports multiple environment variable naming conventions for Redis:

- **Vercel KV (Recommended)**: `KV_REST_API_URL` and `KV_REST_API_TOKEN` — takes precedence
- **Upstash Direct (Alternative)**: `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` — fallback

**Required for production:**
- `CRON_SECRET` - Secures the cron endpoint
- `AGILE_GUID` - Agile WebSales API identifier
- Redis credentials (see above)

**Required for voicemail system:**
- `TWILIO_ACCOUNT_SID` - Twilio account identifier
- `TWILIO_AUTH_TOKEN` - Twilio authentication token (also validates webhook signatures)
- `RESEND_API_KEY` - Resend API key for email notifications
- `OCINEMA_EMAIL` or `STAFF_EMAIL` - Email address to receive voicemail notifications
- `FROM_EMAIL` - Sender email address (optional, defaults to onboarding@resend.dev)
- `STAFF_DASHBOARD_SECRET` - Must be a strong random string (min 32 chars). Generate: `openssl rand -base64 32`
- `BASE_URL` - Production URL for TwiML callbacks (e.g., `https://miami-theater-voice-agent.vercel.app`)

**Optional:**
- `DISCORD_WEBHOOK_URL` - Discord webhook for real-time voicemail notifications

### Voicemail Twilio Configuration

Configure in Twilio Console → Voice & Fax → Webhook URL:
- URL: `https://miami-theater-voice-agent.vercel.app/api/twilio/voicemail`
- Method: POST

### Cron Job Security

The ingestion endpoint uses bearer token authentication and should only be called by Vercel's cron system.
