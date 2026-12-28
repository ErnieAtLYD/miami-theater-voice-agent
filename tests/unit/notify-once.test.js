import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import { notifyOnce } from '../../api/utils/notify-once.js';

// Redis mock that honours the NX option
function createRedis() {
  const data = new Map();
  return {
    data,
    set: jest.fn(async (key, value, options = {}) => {
      if (options.nx && data.has(key)) return null;
      data.set(key, value);
      return 'OK';
    }),
    del: jest.fn(async (key) => (data.delete(key) ? 1 : 0))
  };
}

describe('notifyOnce', () => {
  const alert = { recordingSid: 'RE123', channel: 'discord', type: 'new' };
  let redis;
  let send;

  beforeEach(() => {
    redis = createRedis();
    send = jest.fn(async () => {});
  });

  test('sends once when the same alert is requested twice', async () => {
    expect(await notifyOnce(redis, alert, send)).toBe(true);
    expect(await notifyOnce(redis, alert, send)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('sends once when two callbacks arrive together', async () => {
    const results = await Promise.all([
      notifyOnce(redis, alert, send),
      notifyOnce(redis, alert, send)
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('treats channels, types and recordings separately', async () => {
    await notifyOnce(redis, alert, send);
    await notifyOnce(redis, { ...alert, type: 'transcription' }, send);
    await notifyOnce(redis, { ...alert, channel: 'email' }, send);
    await notifyOnce(redis, { ...alert, recordingSid: 'RE456' }, send);
    expect(send).toHaveBeenCalledTimes(4);
  });

  test('releases the claim when sending fails, so a later callback can send', async () => {
    send.mockRejectedValueOnce(new Error('Discord webhook failed: 500'));
    await expect(notifyOnce(redis, alert, send)).rejects.toThrow('Discord webhook failed');
    expect(await notifyOnce(redis, alert, send)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test('still sends when Redis is unavailable', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    redis.set.mockRejectedValue(new Error('Redis down'));
    expect(await notifyOnce(redis, alert, send)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });
});
