#!/usr/bin/env node

'use strict';

const path = require('path');
const fs = require('fs');

// Core pipeline modules — imported at top level so the dependency graph can map them correctly.
// Command-specific modules (decisions) are loaded lazily inside their handlers.
const { scanDirectory } = require('../src/scanner');
const { summarizeProject, extractProjectImports } = require('../src/summarizer');
const { buildGraph } = require('../src/graph');
const { analyzeProject } = require('../src/analyzer');
const { writeMemory } = require('../src/writer');
const { startServer, startStdioServer } = require('../src/mcp-server');
const { loadConfig } = require('../src/config');



// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Formats an ISO timestamp as a human-readable relative age string.
 * @param {string} isoString
 * @returns {string}  e.g. "3 hours ago", "2 days ago"
 */
function formatAge(isoString) {
  const generatedAt = new Date(isoString);
  if (isNaN(generatedAt.getTime())) return 'unknown age';

  const diffMs = Date.now() - generatedAt.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  if (diffMins < 2) return 'just now';
  if (diffMins < 60) return `${diffMins} minutes ago`;
  if (diffHours < 24) return `${diffHours} hour${diffHours !== 1 ? 's' : ''} ago`;
  return `${diffDays} day${diffDays !== 1 ? 's' : ''} ago`;
}

/**
 * Parses known CLI flag overrides from process.argv.
 * @returns {{ force: boolean, provider?: string, port?: number, key?: string, model?: string }}
 */
function parseCliFlags() {
  const args = process.argv.slice(2);
  const flags = { force: false };

  if (args.includes('--force') || args.includes('-f')) flags.force = true;

  const get = (flag) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
  };

  const provider = get('--provider');
  const port = get('--port');
  const key = get('--key');
  const model = get('--model');
  const transport = get('--transport');

  if (provider) flags.provider = provider;
  if (port) flags.port = parseInt(port, 10);
  if (key) flags.apiKey = key;
  if (model) flags.model = model;
  if (transport) flags.transport = transport;

  return flags;
}

// ─── Help ────────────────────────────────────────────────────────────────────

function printHelp() {
  console.log(`
🧠 kognit — AI Developer Project Memory Engine

Usage:
  npx kognit-cli analyze [dir]   Scans codebase, maps dependencies, writes MEMORY.md & memory.json
  npx kognit-cli serve [dir]     Starts local MCP server for Claude Code / Cursor / Windsurf
  npx kognit-cli status [dir]    Shows freshness and stats of existing memory.json
  npx kognit-cli decision <desc> Creates an Architecture Decision Record (ADR)
  npx kognit-cli --help          Shows this guide

Options:
  --force              Re-analyze even if memory.json was generated recently
  --provider <name>    AI provider: groq, claude, gemini, ollama  (default: groq)
  --key <value>        API key override (instead of KOGNIT_API_KEY env var)
  --port <number>      MCP server port  (default: 3847)
  --model <name>       Model name override for Ollama

Examples:
  npx kognit-cli analyze                        # Analyze current directory
  npx kognit-cli analyze ./my-project           # Analyze a specific path
  npx kognit-cli analyze --provider claude      # Use Claude instead of Groq
  npx kognit-cli analyze --force                # Force re-analyze even if memory is fresh
  npx kognit-cli serve                          # Start MCP server in current dir
  npx kognit-cli status                         # Check how stale your memory.json is
  npx kognit-cli decision "Use Redis for cache" # Create an ADR
`);
}

// ─── Status Command ───────────────────────────────────────────────────────────

async function runStatus(targetDir) {
  const memoryJsonPath = path.join(targetDir, 'memory.json');

  if (!fs.existsSync(memoryJsonPath)) {
    console.error(`\n❌ No memory.json found in: ${targetDir}`);
    console.error(`   Run 'npx kognit-cli analyze' first.\n`);
    process.exit(1);
  }

  let memory;
  try {
    memory = JSON.parse(fs.readFileSync(memoryJsonPath, 'utf8'));
  } catch (e) {
    console.error(`\n❌ memory.json is corrupted: ${e.message}`);
    console.error(`   Delete it and run 'npx kognit-cli analyze' to regenerate.\n`);
    process.exit(1);
  }

  const meta = memory.meta || {};
  const generatedAt = meta.generatedAt;
  const age = generatedAt ? formatAge(generatedAt) : 'unknown';

  const diffDays = generatedAt
    ? Math.floor((Date.now() - new Date(generatedAt).getTime()) / 86_400_000)
    : 999;

  const freshnessIcon = diffDays < 1 ? '🟢' : diffDays < 7 ? '🟡' : '🔴';
  const freshnessLabel = diffDays < 1 ? 'Fresh' : diffDays < 7 ? 'Aging' : 'Stale — refresh recommended';

  const stack = memory.stack || {};
  const stackText = [stack.language, stack.framework, stack.database].filter(Boolean).join(' / ') || 'Not detected';
  const topicsCount = Object.keys(memory.topics || {}).length;
  const filesCount = Object.keys(memory.graph?.adjacency || {}).length;
  const relationships = memory.graph?.stats?.totalRelationships || 0;
  const provider = meta.provider || 'unknown';

  console.log(`
╔════════════════════════════════════════╗
║           kognit memory status          ║
╚════════════════════════════════════════╝

📦 Project:    ${meta.projectName || 'unnamed-project'}
🔧 Stack:      ${stackText}
🤖 Provider:   ${provider}

${freshnessIcon} Freshness:  ${freshnessLabel}
   Generated:  ${generatedAt ? new Date(generatedAt).toLocaleString() : 'unknown'}
   Age:        ${age}

📊 Snapshot
   Files mapped:         ${filesCount}
   Relationships:        ${relationships}
   Topics identified:    ${topicsCount}
   Memory version:       v${meta.kognitVersion || '?'}

🚀 To refresh:
   npx kognit-cli analyze
`);
}

// ─── Serve Command ───────────────────────────────────────────────────────────

async function runServe(targetDir, config) {
  const memoryJsonPath = path.join(targetDir, 'memory.json');

  if (!fs.existsSync(memoryJsonPath)) {
    console.error(`\n❌ No memory.json found in: ${targetDir}`);
    console.error(`   Run 'npx kognit-cli analyze' first to generate project memory.\n`);
    process.exit(1);
  }

  let memory;
  try {
    memory = JSON.parse(fs.readFileSync(memoryJsonPath, 'utf8'));
  } catch (e) {
    console.error(`\n❌ memory.json is corrupted and cannot be parsed: ${e.message}`);
    console.error(`   Delete it and run 'npx kognit-cli analyze' to regenerate.\n`);
    process.exit(1);
  }

  const projectName = memory.meta?.projectName || 'unnamed-project';

  // Warn if memory is stale before starting
  if (memory.meta?.generatedAt) {
    const diffDays = Math.floor((Date.now() - new Date(memory.meta.generatedAt).getTime()) / 86_400_000);
    if (diffDays >= 7) {
      console.warn(`\n⚠️  memory.json is ${diffDays} days old. Consider running 'npx kognit-cli analyze' to refresh.\n`);
    }
  }


  if (config.transport === 'stdio') {
    try {
      startStdioServer(memoryJsonPath);
      // Keep process alive
      return new Promise(() => {});
    } catch (err) {
      console.error(`\n❌ Failed to start stdio server: ${err.message}\n`);
      process.exit(1);
    }
  }

  let server;
  try {
    server = startServer(memoryJsonPath, config.port);
  } catch (err) {
    console.error(`\n❌ Failed to start MCP server: ${err.message}\n`);
    process.exit(1);
  }

  // Wait for server to bind and configs to be set up, then print accurate status
  await new Promise((resolve) => server.once('listening', resolve));

  // setupMcpConfigs runs inside server.listen callback — give it a tick to complete
  await new Promise((resolve) => setImmediate(resolve));

  const configsWritten = global.__configsWritten || [];
  const claudeConfigured = configsWritten.some(c => c.toLowerCase().includes('claude'));
  const cursorConfigured = configsWritten.some(c => c.toLowerCase().includes('cursor'));

  console.log(`
🧠 kognit MCP server running

Project:  ${projectName}
Port:     ${config.port}
Status:   Ready

Connected AI tools:
  ${claudeConfigured ? '✅' : '⚪'} Claude Desktop  ${claudeConfigured ? '(config auto-updated)' : '(not detected — add manually)'}
  ${cursorConfigured ? '✅' : '⚪'} Cursor          ${cursorConfigured ? '(config auto-updated)' : '(not detected — add manually)'}

Available tools for your AI agent:
  • get_architecture    — full project overview & conventions
  • get_dependencies    — what a file needs to function
  • get_dependents      — blast radius of changing a file
  • get_conventions     — project-specific coding rules
  • search_memory       — semantic search over codebase topics

Press Ctrl+C to stop.
`);
}

// ─── Analyze Command ─────────────────────────────────────────────────────────

async function runAnalyze(targetDir, config, flags) {
  // Freshness guard: if memory.json was generated < 1 hour ago, skip unless --force
  const memoryJsonPath = path.join(targetDir, 'memory.json');

  if (!flags.force && fs.existsSync(memoryJsonPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(memoryJsonPath, 'utf8'));
      const generatedAt = existing.meta?.generatedAt;
      if (generatedAt) {
        const diffMs = Date.now() - new Date(generatedAt).getTime();
        if (diffMs < 60 * 60 * 1000) { // less than 1 hour old
          const age = formatAge(generatedAt);
          console.log(`\n⚡ memory.json was generated ${age}. Skipping re-analysis.`);
          console.log(`   Use --force to re-analyze anyway: npx kognit-cli analyze --force\n`);
          return;
        }
        // Older than 1 hour — show age as context, then proceed
        console.log(`\n🔄 Refreshing memory (last generated ${formatAge(generatedAt)})...\n`);
      }
    } catch (e) {
      // Corrupted memory.json — proceed with fresh analysis
    }
  }

  // ── Step 1: Scan ──
  process.stdout.write('🔍 Scanning files...');
  let scanResult;
  try {
    scanResult = await scanDirectory(targetDir);
    process.stdout.write(` ${scanResult.fileCount} files found\n`);
  } catch (err) {
    process.stdout.write('\n');
    throw err;
  }

  if (scanResult.fileCount === 0) {
    console.error('\n❌ No source files found in this directory.');
    console.error('   Make sure you are pointing at a project root, not an empty folder.\n');
    process.exit(1);
  }

  // ── Step 2: Extract Imports ──
  process.stdout.write('📖 Extracting imports...');
  let importData;
  try {
    importData = await extractProjectImports(scanResult, targetDir);
    process.stdout.write(` done (${importData.importMap.length} files with imports)\n`);
  } catch (err) {
    process.stdout.write('\n');
    throw err;
  }

  // ── Step 3: Build graph ──
  process.stdout.write('🕸️  Building dependency graph...');
  const graph = buildGraph(importData.importMap);
  process.stdout.write(` ${graph.stats.totalFiles} nodes, ${graph.stats.totalRelationships} edges\n`);

  // ── Step 4: Smart Summarization ──
  process.stdout.write('🧠 Reading critical files...');
  let summary;
  try {
    summary = await summarizeProject(scanResult, targetDir, graph, importData);
    process.stdout.write(` done (${summary.totalChars.toLocaleString()} chars read)\n`);
  } catch (err) {
    process.stdout.write('\n');
    throw err;
  }

  // ── Step 5: AI analysis ──
  const providerName = config.provider || 'groq';
  process.stdout.write(`🧠 Analyzing architecture with ${providerName}...\n`);
  let analysis;
  try {
    analysis = await analyzeProject(summary, graph, config);
  } catch (err) {
    // Surface the full error message (includes URL hints from providers)
    console.error(`\n❌ Analysis failed: ${err.message}\n`);
    process.exit(1);
  }

  // ── Step 6: Write output ──
  process.stdout.write('✍️  Writing MEMORY.md and memory.json...');
  try {
    await writeMemory(analysis, summary, graph, targetDir);
    process.stdout.write(' done\n');
  } catch (err) {
    process.stdout.write('\n');
    throw err;
  }
}

// ─── Decision Command ─────────────────────────────────────────────────────────

async function runDecision(description, targetDir, config) {
  if (!description) {
    console.error('\n❌ Please provide a description of the decision.');
    console.error('   Usage: npx kognit-cli decision "Use Redis for session caching"\n');
    process.exit(1);
  }

  const { createDecision } = require('./src/decisions');
  const { loadProvider } = require('./src/providers');

  const provider = loadProvider(config.provider);

  let result;
  try {
    result = await createDecision(description, targetDir, provider);
  } catch (error) {
    console.error(`\n❌ Failed to create decision: ${error.message}\n`);
    process.exit(1);
  }

  console.log(`
✅ ADR created:  ${result.adrPath}
📋 DECISIONS.md updated

Title:    ${result.title}
Status:   ${result.status}

Decision:
${result.decision}

Affected files (${result.affectedFiles.length}):
${result.affectedFiles.map(f => `  - ${f}`).join('\n') || '  (none listed)'}
`);
}

// ─── Main Entry ──────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);

  if (!args.length || args.includes('--help') || args.includes('-h') || args[0] === 'help') {
    printHelp();
    return;
  }

  const subcommand = args[0];
  const flags = parseCliFlags();

  // Resolve target directory
  let targetDirArg = null;
  const knownValueFlags = ['--provider', '--port', '--key', '--model', '--transport'];
  const positionalArgs = [];
  
  for (let i = 0; i < args.length; i++) {
    if (knownValueFlags.includes(args[i])) {
      i++; // skip the flag's value
    } else if (!args[i].startsWith('-')) {
      positionalArgs.push(args[i]);
    }
  }

  // positionalArgs[0] is the subcommand (e.g. 'analyze')
  if (subcommand === 'analyze' || subcommand === 'serve' || subcommand === 'status') {
    targetDirArg = positionalArgs[1] || null;
  } else if (subcommand === 'decision') {
    targetDirArg = positionalArgs[2] || null;
  } else if (!subcommand.startsWith('-')) {
    targetDirArg = positionalArgs[0] || null;
  }

  const targetDir = targetDirArg ? path.resolve(targetDirArg) : process.cwd();

  // Validate target directory exists
  if (!fs.existsSync(targetDir)) {
    console.error(`\n❌ Directory not found: ${targetDir}\n`);
    process.exit(1);
  }

  // Load config (handles global ~/.kognit/config.json, project .kognit.json, env, CLI)
  const config = { ...loadConfig(targetDir), ...flags };

  // Route subcommand
  try {
    if (subcommand === 'status') {
      await runStatus(targetDir);
    } else if (subcommand === 'serve') {
      await runServe(targetDir, config);
    } else if (subcommand === 'decision') {
      const description = args[1];
      await runDecision(description, targetDir, config);
    } else {
      // 'analyze' or bare path
      await runAnalyze(targetDir, config, flags);
    }
  } catch (error) {
    console.error(`\n❌ ${error.message}\n`);
    process.exit(1);
  }
}

main();
