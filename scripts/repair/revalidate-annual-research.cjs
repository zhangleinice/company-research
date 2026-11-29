#!/usr/bin/env node
// Explicit, single-company offline revalidation. HTTP (including SEC and AI) is disabled.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
require('dotenv').config({ path: path.join(root, 'apps/api/.env'), quiet: true });
const value = (name) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const cik = value('--cik'), sourceKey = value('--source-key'), output = value('--output');
if (!/^\d{10}$/.test(cik || '') || !/^[a-f0-9]{64}$/.test(sourceKey || '') || !output) {
  console.error('Usage: node scripts/repair/revalidate-annual-research.cjs --cik CIK --source-key KEY --output FILE [--review FILE] [--publish]');
  process.exit(1);
}
const review = value('--review') ? JSON.parse(fs.readFileSync(value('--review'), 'utf8')) : {};
const allowed = new Set(['evidenceAdditions', 'reviewNotes']);
if (!review || typeof review !== 'object' || Array.isArray(review) || Object.keys(review).some(k => !allowed.has(k))) throw Error('Review file only accepts explicit evidenceAdditions and reviewNotes');
const { ConfigService } = require('@nestjs/config');
const { PrismaService } = require(path.join(root, 'apps/api/dist/modules/prisma/prisma.service'));
const { SecClient } = require(path.join(root, 'apps/api/dist/modules/sec/sec.client'));
const { SecFilingsService } = require(path.join(root, 'apps/api/dist/modules/sec/sec-filings.service'));
const { configuredModel } = require(path.join(root, 'apps/api/dist/modules/ai-research/model-limits'));
const { revalidateStoredAnnualResearch } = require(path.join(root, 'apps/api/dist/modules/ai-research/annual-research-revalidation'));
const config = new ConfigService(process.env), db = new PrismaService(), client = new SecClient(config);
const files = new SecFilingsService(client, db, config);
let blockedRequests = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { blockedRequests++; throw Error('Offline revalidation forbids SEC/AI/HTTP requests'); };
(async () => {
  await db.$connect();
  const result = await revalidateStoredAnnualResearch(db, files, configuredModel(config), cik, sourceKey, { ...review, dryRun: !process.argv.includes('--publish') });
  if (blockedRequests) throw Error('Unexpected network attempt during offline revalidation');
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, JSON.stringify({ ...result, blockedRequests, aiRequests: 0 }, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ published: process.argv.includes('--publish'), cached: result.cached ?? false, status: result.record.status, cacheKey: result.record.cacheKey, blockStates: Object.fromEntries(Object.entries(result.record.blocks).map(([key, block]) => [key, block.status])), sourceCacheKey: sourceKey, aiRequests: 0, output: path.resolve(output) }));
})().catch(error => {
  const key = process.env.ROUTER_API_KEY;
  console.error(String(error.message).replaceAll(key || '\0', '[REDACTED]'));
  process.exitCode = 1;
}).finally(async () => { globalThis.fetch = realFetch; await db.$disconnect(); await client.onModuleDestroy(); });
