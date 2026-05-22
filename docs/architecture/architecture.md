# Miami Theater Voice Agent - System Architecture

## System Overview

Two independent systems share the same Vercel deployment and Redis instance:

1. **Showtimes System** — fetches theater data on a schedule and serves it to the ElevenLabs voice agent
2. **Voicemail System** — accepts calls via Twilio, records messages, notifies staff, and provides a management dashboard

---

## Showtimes System

```mermaid
graph TB
    User[Caller] -->|Voice query| ElevenLabs[ElevenLabs Voice Agent]
    ElevenLabs -->|Webhook tool call| ShowtimesAPI[/api/showtimes]
    ShowtimesAPI -->|Read cache| Redis[(Upstash Redis)]
    Redis -->|Cached data| ShowtimesAPI
    ShowtimesAPI -->|Voice-optimized JSON| ElevenLabs
    ElevenLabs -->|Spoken response| User

    VercelCron[Vercel Cron - every 30 min] -->|Trigger| CronAPI[/api/cron/ingest-showtimes]
    CronAPI -->|Fetch shows| AgileWS[Agile WebSales API]
    AgileWS -->|Raw JSON| CronAPI
    CronAPI -->|Store with 2hr TTL| Redis
```

**Data flow:**
1. Vercel Cron triggers `/api/cron/ingest-showtimes` every 30 minutes
2. Handler fetches from Agile WebSales API and transforms the data
3. Processed showtimes stored in Redis under `showtimes:current` (2-hour TTL)
4. Voice agent calls `/api/showtimes` with query params; handler reads from cache and returns voice-optimized JSON

---

## Voicemail System

```mermaid
graph TB
    Caller[Caller] -->|Dials Twilio number| TwilioPhone[Twilio Phone Number]
    TwilioPhone -->|POST webhook| VoicemailAPI[/api/twilio/voicemail]
    VoicemailAPI -->|TwiML instructions| TwilioPhone
    TwilioPhone -->|Records message| TwilioPhone
    TwilioPhone -->|POST recording complete| CallbackAPI[/api/twilio/voicemail-callback]
    TwilioPhone -->|POST transcription| TranscriptionAPI[/api/twilio/voicemail-transcription]

    CallbackAPI -->|Store voicemail record| Redis[(Upstash Redis)]
    CallbackAPI -->|Email notification| Resend[Resend Email]
    CallbackAPI -->|Optional notification| Discord[Discord Webhook]
    TranscriptionAPI -->|Update record with text| Redis
    TranscriptionAPI -->|Follow-up email with transcript| Resend

    Staff[Staff] -->|Browser login| Dashboard[/api/voicemail/dashboard]
    Dashboard -->|Read voicemails| Redis
    Staff -->|Delete voicemail| DeleteAPI[/api/voicemail/delete]
    DeleteAPI -->|Remove from Redis| Redis
```

**Data flow:**
1. Caller dials the Twilio phone number (or ElevenLabs agent uses native call transfer to the number)
2. Twilio POSTs to `/api/twilio/voicemail`; handler returns TwiML to record up to 3 minutes
3. Recording completes → Twilio POSTs to `/api/twilio/voicemail-callback`; handler stores metadata in Redis and sends email via Resend
4. Transcription completes → Twilio POSTs to `/api/twilio/voicemail-transcription`; handler updates the Redis record and sends a second email with the transcript text
5. Staff logs in to `/api/voicemail/dashboard` to review, listen, and delete voicemails

---

## Shared Infrastructure

| Layer | Technology | Purpose |
|-------|-----------|---------|
| Hosting | Vercel Serverless Functions | All `/api/*` endpoints |
| Scheduling | Vercel Cron | Showtime ingestion every 30 min |
| Cache / Storage | Upstash Redis | Showtime cache + voicemail storage |
| Voice AI | ElevenLabs | Conversational agent + call transfer |
| Telephony | Twilio | Phone number, recording, transcription |
| Email | Resend | Staff notifications |

### Redis Key Schema

**Showtimes:**
- `showtimes:current` — full processed dataset (2-hour TTL)
- `showtimes:last_updated` — ISO timestamp of last successful ingest

**Voicemails:**
- `voicemails:index` — sorted set of RecordingSids ordered by timestamp
- `voicemail:{RecordingSid}` — individual voicemail record (URL, duration, caller, transcription, timestamps)

---

## Security

- **Cron endpoint** (`/api/cron/ingest-showtimes`): bearer token via `CRON_SECRET`
- **Twilio webhooks**: signature validation via `TWILIO_AUTH_TOKEN` on every inbound request
- **Staff dashboard**: password-protected session via `STAFF_DASHBOARD_SECRET` (min 32 chars), with IP-based rate limiting (5 attempts / 15 min)