import { Queue } from 'bullmq';

function parseBullRedisConnection() {
  const redisUrl =
    process.env.REDIS_URL ||
    (process.env.NODE_ENV === 'production' ? '' : 'redis://localhost:6379');
  if (process.env.NODE_ENV === 'production' && !redisUrl) {
    throw new Error('REDIS_URL must be configured in production.');
  }
  const parsedUrl = new URL(redisUrl);
  return {
    host: parsedUrl.hostname || 'localhost',
    port: Number(parsedUrl.port) || 6379,
    password: parsedUrl.password || undefined,
    maxRetriesPerRequest: null as null, // Required by BullMQ
  };
}

export const bullRedisConnection = new Proxy(
  {} as { host: string; port: number; password: string | undefined; maxRetriesPerRequest: null },
  {
    get(_target, prop) {
      return Reflect.get(parseBullRedisConnection(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(parseBullRedisConnection());
    },
    getOwnPropertyDescriptor(_target, prop) {
      const desc = Object.getOwnPropertyDescriptor(parseBullRedisConnection(), prop);
      return desc ? { ...desc, configurable: true } : undefined;
    },
  }
);

let _expirationQueue: Queue | null = null;
function getExpirationQueue(): Queue {
  if (_expirationQueue) return _expirationQueue;
  _expirationQueue = new Queue('expiration-scanner', {
    connection: parseBullRedisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });
  return _expirationQueue;
}

export const expirationQueue = new Proxy({} as Queue, {
  get(_target, prop, receiver) {
    const queue = getExpirationQueue();
    const value = Reflect.get(queue, prop, receiver);
    return typeof value === 'function' ? value.bind(queue) : value;
  },
});

export async function scheduleExpirationScanJob() {
  try {
    return await getExpirationQueue().add(
      'scan-credential-expirations',
      { timestamp: new Date().toISOString() },
      {
        jobId: `expiration-scan-${new Date().toISOString().slice(0, 10)}`, // Idempotent per day
      }
    );
  } catch (err) {
    console.warn('[BullMQQueueWarn] Could not queue job to Redis:', err);
    return null;
  }
}
