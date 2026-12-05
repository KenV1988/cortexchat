import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb } from './client.js';

const path = process.env.DATABASE_PATH ?? './data/cortexchat.sqlite';
const { db, sqlite } = createDb(path);

migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
console.log(`Migrations applied to ${path}`);
sqlite.close();
