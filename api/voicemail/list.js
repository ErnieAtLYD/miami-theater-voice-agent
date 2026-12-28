// api/voicemail/list.js
// Retrieves list of voicemails for staff access
import { createRedisClient } from '../utils/redis-client.js';
import { validateStaffAuth } from '../utils/auth-staff.js';
import { escapeHtml } from '../utils/voicemail-email.js';
import { formatLineType } from '../utils/twilio-lookup.js';
import { formatTimestampEastern } from '../utils/timezone.js';

/**
 * Retrieves and displays voicemail list for staff
 * @param {*} req
 * @param {*} res
 * @returns {Promise<void>}
 */
export default async function handler(req, res) {
  // Enable CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    // Initialize Redis (needed for both rate limiting and data operations)
    const redis = createRedisClient();

    // Authenticate staff access with rate limiting
    const authValidation = await validateStaffAuth(req, redis);
    if (!authValidation.isValid) {
      return res.status(authValidation.statusCode).json({ error: authValidation.error });
    }

    // Get query parameters
    const { unlistened_only } = req.query;
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 100);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);

    // Get voicemail IDs from sorted set (most recent first)
    const voicemailIds = await redis.zrange('voicemails:index', offset, offset + parseInt(limit) - 1, {
      rev: true // Reverse order (newest first)
    });

    // Fetch all voicemail records
    const voicemails = [];
    if (voicemailIds && voicemailIds.length > 0) {
      for (const id of voicemailIds) {
        try {
          const voicemailData = await redis.get(`voicemail:${id}`);
          if (voicemailData) {
            const voicemail = typeof voicemailData === 'string'
              ? JSON.parse(voicemailData)
              : voicemailData;

            // Filter if unlistened_only is requested
            if (unlistened_only === 'true' && voicemail.listened) {
              continue;
            }

            voicemails.push(voicemail);
          }
        } catch (error) {
          console.error(`Error fetching voicemail ${id}:`, error);
        }
      }
    }

    // Get total count
    const total = await redis.zcard('voicemails:index');

    // Generate HTML view if accessed from browser
    if (req.headers.accept?.includes('text/html')) {
      const html = generateHTMLView(voicemails, total);
      res.setHeader('Content-Type', 'text/html');
      return res.status(200).send(html);
    }

    // Return JSON response
    return res.status(200).json({
      success: true,
      voicemails,
      total,
      limit: parseInt(limit),
      offset: parseInt(offset),
      count: voicemails.length
    });

  } catch (error) {
    console.error('Voicemail list error:', error);
    return res.status(500).json({ error: 'Failed to retrieve voicemails' });
  }
}

/**
 * Determines the transcription state for a voicemail
 * @param {Object} voicemail - The voicemail data
 * @returns {Object} State object with {status, message, elapsed}
 */
function getTranscriptionState(voicemail) {
  // Explicit failure from Twilio
  if (voicemail.transcriptionStatus === 'failed') {
    return {
      status: 'failed',
      message: '⚠️ Transcription unavailable - Twilio was unable to transcribe this recording. Please listen to the audio.',
      elapsed: null
    };
  }

  // Has transcription text
  if (voicemail.transcription) {
    return {
      status: 'completed',
      message: voicemail.transcription,
      elapsed: null
    };
  }

  // Check for timeout (10 minutes = 600000 ms)
  const createdAt = new Date(voicemail.createdAt).getTime();
  const now = Date.now();
  const elapsed = now - createdAt;
  const timeoutThreshold = 10 * 60 * 1000; // 10 minutes

  if (elapsed > timeoutThreshold) {
    return {
      status: 'timeout',
      message: '⏱️ Transcription unavailable - Processing took too long. Please listen to the audio.',
      elapsed: Math.floor(elapsed / 60000) // minutes
    };
  }

  // Still pending
  return {
    status: 'pending',
    message: `⏳ Transcription processing... (${Math.floor(elapsed / 60000)} ${Math.floor(elapsed / 60000) === 1 ? 'minute' : 'minutes'} ago)`,
    elapsed: Math.floor(elapsed / 60000)
  };
}

/**
 * Generates an HTML view of the voicemails
 * @param {Object[]} voicemails - The voicemails to display
 * @param {number} total - The total number of voicemails
 * @returns {string} The HTML view
 */
function generateHTMLView(voicemails, total) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>O Cinema Voicemail Dashboard</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      padding: 20px;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
      background: white;
      border-radius: 12px;
      box-shadow: 0 10px 40px rgba(0,0,0,0.2);
      overflow: hidden;
    }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 30px;
      text-align: center;
    }
    .header h1 { margin-bottom: 10px; font-size: 32px; }
    .header p { opacity: 0.9; }
    .stats {
      display: flex;
      justify-content: space-around;
      padding: 20px;
      background: #f8f9fa;
      border-bottom: 1px solid #e0e0e0;
    }
    .stat-item {
      text-align: center;
    }
    .stat-number {
      font-size: 28px;
      font-weight: bold;
      color: #667eea;
    }
    .stat-label {
      font-size: 14px;
      color: #666;
      margin-top: 5px;
    }
    .voicemail-list {
      padding: 20px;
    }
    .voicemail-card {
      background: white;
      border: 1px solid #e0e0e0;
      border-radius: 8px;
      padding: 20px;
      margin-bottom: 15px;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    .voicemail-card:hover {
      transform: translateY(-2px);
      box-shadow: 0 4px 12px rgba(0,0,0,0.1);
    }
    .voicemail-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 15px;
    }
    .caller-info {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .caller-avatar {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      color: white;
      font-weight: bold;
    }
    .caller-details h3 {
      font-size: 16px;
      margin-bottom: 3px;
    }
    .caller-details p {
      font-size: 12px;
      color: #666;
    }
    .duration-badge {
      background: #e3f2fd;
      color: #1976d2;
      padding: 5px 12px;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 600;
    }
    .line-type-badge {
      display: inline-block;
      background: #f3e5f5;
      color: #7b1fa2;
      padding: 3px 10px;
      border-radius: 12px;
      font-size: 11px;
      font-weight: 600;
      margin-left: 8px;
      vertical-align: middle;
    }
    .transcription {
      background: #f8f9fa;
      padding: 15px;
      border-radius: 6px;
      margin: 15px 0;
      font-style: italic;
      color: #333;
    }
    .transcription-failed,
    .transcription-timeout {
      background: #fff3cd;
      border: 1px solid #ffc107;
      padding: 15px;
      border-radius: 6px;
      margin: 15px 0;
      color: #856404;
      font-weight: 500;
    }
    .transcription-pending {
      padding: 15px;
      margin: 15px 0;
      color: #999;
      font-style: italic;
    }
    .actions {
      display: flex;
      gap: 10px;
      margin-top: 15px;
    }
    .btn {
      padding: 8px 16px;
      border: none;
      border-radius: 6px;
      font-size: 14px;
      cursor: pointer;
      text-decoration: none;
      display: inline-block;
      transition: opacity 0.2s;
    }
    .btn:hover { opacity: 0.8; }
    .btn-primary {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
    }
    .btn-secondary {
      background: #e0e0e0;
      color: #333;
    }
    .btn-danger {
      background: #f44336;
      color: white;
    }
    .empty-state {
      text-align: center;
      padding: 60px 20px;
      color: #666;
    }
    .empty-state svg {
      width: 80px;
      height: 80px;
      margin-bottom: 20px;
      opacity: 0.3;
    }
    .empty-state h2 {
      font-size: 20px;
      margin-bottom: 8px;
      color: #333;
    }
    .empty-state p {
      font-size: 14px;
      color: #666;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>🎬 O Cinema Voicemail Dashboard</h1>
      <p>Manage customer voicemails from the AI voice agent</p>
    </div>

    <div class="stats">
      <div class="stat-item">
        <div class="stat-number">${total}</div>
        <div class="stat-label">Total Voicemails</div>
      </div>
      <div class="stat-item">
        <div class="stat-number">${voicemails.filter(v => !v.listened).length}</div>
        <div class="stat-label">Unlistened</div>
      </div>
      <div class="stat-item">
        <div class="stat-number">${voicemails.filter(v => v.transcription).length}</div>
        <div class="stat-label">Transcribed</div>
      </div>
    </div>

    <div class="voicemail-list">
      ${voicemails.length === 0 ? `
        <div class="empty-state">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
          </svg>
          <h2>No Voicemails Yet</h2>
          <p>When customers leave voicemails, they will appear here.</p>
        </div>
      ` : voicemails.map(vm => {
        const transcriptionState = getTranscriptionState(vm);
        const lineTypeInfo = formatLineType(vm.lineType);
        const displayName = vm.callerName || vm.from || 'Unknown Caller';
        const hasLookupData = vm.callerName || vm.lineType;
        const lookupAge = vm.lookupLastUpdated ? Date.now() - new Date(vm.lookupLastUpdated).getTime() : null;
        const lookupStale = lookupAge && lookupAge > (30 * 24 * 60 * 60 * 1000); // > 30 days
        const showLookupButton = !hasLookupData || lookupStale;

        return `
        <div class="voicemail-card">
          <div class="voicemail-header">
            <div class="caller-info">
              <div class="caller-avatar">📞</div>
              <div class="caller-details">
                <h3>
                  ${escapeHtml(displayName)}
                  ${vm.lineType ? `<span class="line-type-badge" title="${escapeHtml(vm.lineTypeIntelligence?.carrierName || vm.lineType)}">${lineTypeInfo.emoji} ${lineTypeInfo.label}</span>` : ''}
                </h3>
                <p>
                  ${vm.callerName ? escapeHtml(vm.from) + ' • ' : ''}${escapeHtml(formatTimestampEastern(vm.createdAt))}
                </p>
              </div>
            </div>
            <span class="duration-badge">${escapeHtml(String(vm.duration))}s</span>
          </div>

          ${transcriptionState.status === 'completed' ? `
            <div class="transcription">
              "${escapeHtml(transcriptionState.message)}"
            </div>
          ` : transcriptionState.status === 'failed' || transcriptionState.status === 'timeout' ? `
            <div class="transcription-${transcriptionState.status}">
              ${transcriptionState.message}
            </div>
          ` : `
            <p class="transcription-pending">
              ${transcriptionState.message}
            </p>
          `}

          <div class="actions">
            <a href="${escapeHtml(vm.recordingUrl)}" class="btn btn-primary" target="_blank">🎧 Listen to Recording</a>
            ${vm.recordingUrl ? `<a href="${escapeHtml(vm.recordingUrl)}.mp3" class="btn btn-secondary" download>⬇️ Download MP3</a>` : ''}
            ${showLookupButton ? `<button class="btn btn-secondary lookup-btn" data-id="${escapeHtml(vm.id)}">🔍 Lookup Caller</button>` : ''}
            <button class="btn btn-danger delete-btn" data-id="${escapeHtml(vm.id)}">🗑️ Delete</button>
          </div>
        </div>
      `;
      }).join('')}
    </div>
  </div>
</body>
</html>`;
}
