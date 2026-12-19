import mongoose from 'mongoose';
import { CONFIG } from '@/lib/config';
import { isPostgresEnabled, ensurePgSchema } from '@/lib/postgres';

interface MongooseCache {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
}

declare global {
  // eslint-disable-next-line no-var
  var mongooseCache: MongooseCache | undefined;
}

let cached: MongooseCache = global.mongooseCache || { conn: null, promise: null };

if (!global.mongooseCache) {
  global.mongooseCache = cached;
}

export async function connectToDatabase() {
  if (isPostgresEnabled()) {
    await ensurePgSchema();
    return null as any;
  }
  const mongoUri = CONFIG.MONGO_URI;
  if (!mongoUri) {
    throw new Error('Please define the MONGO_URI in CONFIG or environment');
  }

  if (cached.conn) {
    return cached.conn;
  }

  if (!cached.promise) {
    const opts = {
      bufferCommands: false,
      dbName: CONFIG.MONGO_DB || 'cargo_tracker_v2',
    };

    cached.promise = mongoose.connect(mongoUri, opts).then((mongooseInstance) => {
      return mongooseInstance;
    });
  }

  try {
    cached.conn = await cached.promise;
  } catch (e) {
    cached.promise = null;
    throw e;
  }

  return cached.conn;
}
