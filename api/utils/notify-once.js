// api/utils/notify-once.js
// Makes sure each voicemail alert goes out once, even if Twilio delivers a callback again

// Twilio repeats arrive within seconds or minutes, so a day is ample
const CLAIM_TTL_SECONDS = 24 * 60 * 60;

/**
 * Runs `send` only if this alert has not already gone out for this recording.
 * The claim is atomic (SET NX), so two callbacks arriving together cannot both send.
 * If sending fails the claim is released, so a later callback can try again.
 * If Redis is unavailable the alert is still sent: a repeat is better than a missed voicemail.
 *
 * @param {Object} redis - Redis client instance
 * @param {Object} alert
 * @param {string} alert.recordingSid - Twilio RecordingSid
 * @param {string} alert.channel - 'discord' or 'email'
 * @param {string} alert.type - 'new' or 'transcription'
 * @param {Function} send - Async function that sends the alert
 * @returns {Promise<boolean>} True if sent, false if it was a repeat
 * @throws Whatever `send` throws
 */
export async function notifyOnce(redis, { recordingSid, channel, type }, send) {
  const key = `notified:${recordingSid}:${channel}:${type}`;
  let claimed = false;

  if (recordingSid) {
    try {
      const result = await redis.set(key, '1', { nx: true, ex: CLAIM_TTL_SECONDS });
      if (result === null) {
        console.log(`Skipped repeat ${channel} alert (${type}) for ${recordingSid}`);
        return false;
      }
      claimed = true;
    } catch (err) {
      console.error('Could not check for a repeat alert, sending anyway:', err.message);
    }
  }

  try {
    await send();
    return true;
  } catch (err) {
    if (claimed) {
      try {
        await redis.del(key);
      } catch (delError) {
        console.error('Could not release alert claim:', delError.message);
      }
    }
    throw err;
  }
}
