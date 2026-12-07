#!/usr/bin/env node
// Pogosh CDS MCP server over stdio.
//   POGOSH_API_KEY=... npx pogosh-cds-mcp
// Environment: POGOSH_API_KEY (required for every tool), POGOSH_BASE_URL (default https://api.pogosh.com).
// The key stays on this machine and is sent only to the Pogosh API over HTTPS.
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server.mjs';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write('pogosh-cds-mcp: MCP server for the Pogosh CDS API (stdio).\n\nEnvironment:\n  POGOSH_API_KEY   your API key (request an evaluation key at https://pogosh.com/#access)\n  POGOSH_BASE_URL  optional, default https://api.pogosh.com\n\nDocs: https://pogosh.com/developers\n');
  process.exit(0);
}
if (!process.env.POGOSH_API_KEY) process.stderr.write('pogosh-cds-mcp: POGOSH_API_KEY is not set; every tool will return a key error.\n');
const server = createServer({ apiKey: process.env.POGOSH_API_KEY, baseUrl: process.env.POGOSH_BASE_URL || 'https://api.pogosh.com' });
await server.connect(new StdioServerTransport());
