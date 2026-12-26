import Redis from 'ioredis';

const globalForRedis = global as unknown as { redis?: Redis };

function getRedisClient(): Redis {
  if (globalForRedis.redis) {
    return globalForRedis.redis;
  }
  const redisUrl =
    process.env.REDIS_URL ||
    (process.env.NODE_ENV === 'production' ? '' : 'redis://localhost:6379');
  if (process.env.NODE_ENV === 'production' && !redisUrl) {
    throw new Error('REDIS_URL must be configured in production.');
  }
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    lazyConnect: true,
  });
  globalForRedis.redis = client;
  return client;
}

export const redis = new Proxy({} as Redis, {
  get(_target, prop, receiver) {
    const client = getRedisClient();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const client = getRedisClient();
    if (client.status !== 'ready' && client.status !== 'connecting') {
      await client.connect();
    }
    const pong = await client.ping();
    return pong === 'PONG';
  } catch (error) {
    console.error('[RedisHealthCheckFailed]', error);
    return false;
  }
}
