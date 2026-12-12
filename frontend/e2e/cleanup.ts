import { createRequire } from 'node:module';

export default async function cleanup() {
  const name = process.env.NEXUS_E2E_DB;
  if (!name || !/^nexuschat_test_e2e_[a-f0-9]{32}$/.test(name)) return;
  const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));
  const { MongoClient } = backendRequire('mongodb');
  const client = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 4000 });
  try { await client.db(name).dropDatabase(); }
  finally { await client.close(); }
}
