const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const { getDependencies, getDependents } = require('./graph');

const TOOLS = [
    {
      name: "get_architecture",
      description: "Returns the complete architectural overview of the current project. Call this tool FIRST at the start of any coding session, when asked about the overall project structure, technology stack, coding conventions, or when you need to understand how the project is organized before making changes.",
      inputSchema: {
        type: "object",
        properties: {},
        required: []
      }
    },
    {
      name: "get_dependencies",
      description: "Returns everything a specific file imports or depends on — its direct dependencies and their dependencies. Call this when you need to understand what a file needs to function, before refactoring a file, or when debugging an import error. Think: what does THIS file need from the rest of the codebase?",
      inputSchema: {
        type: "object",
        properties: {
          file_path: {
            type: "string",
            description: "Relative path from project root. Example: 'src/services/auth.py' or 'lib/db/client.js'"
          },
          depth: {
            type: "number",
            description: "Traversal depth. 1=direct only, 2=two levels, 3=deep. Default 2.",
            default: 2
          }
        },
        required: ["file_path"]
      }
    },
    {
      name: "get_dependents",
      description: "Returns file-level architectural blast radius (what files import this file). Use this for MACRO-level refactoring like moving, deleting, or completely rewriting a file. DO NOT use this tool for tracking specific symbols, classes, or database columns inside a heavily imported file (like models.py)—for micro-edits, rely on your native codebase search/grep tools instead.",
      inputSchema: {
        type: "object",
        properties: {
          file_path: {
            type: "string",
            description: "Relative path of the file you plan to change."
          },
          include_tests: {
            type: "boolean",
            description: "Include test files in results. Default true.",
            default: true
          }
        },
        required: ["file_path"]
      }
    },
    {
      name: "get_conventions",
      description: "Returns the coding conventions, patterns, and rules detected in this specific codebase. Call this before writing any new code to ensure your output matches the project style. Returns naming conventions, file organization rules, error handling patterns.",
      inputSchema: {
        type: "object",
        properties: {
          category: {
            type: "string",
            enum: ["naming", "structure", "error_handling", "api_design", "testing", "all"],
            description: "Convention category. Use 'all' if unsure.",
            default: "all"
          }
        },
        required: []
      }
    },
    {
      name: "search_memory",
      description: "Semantic search over the project architectural memory. Call this for specific questions about how something works when you don't know which file to look at. Examples: 'how does authentication work', 'where is Redis used', 'how are errors handled'. Returns architectural context, not raw code.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Natural language question about the codebase."
          }
        },
        required: ["query"]
      }
    }
  ];


// Global list of stop words to filter semantic queries
const STOP_WORDS = new Set([
  'the', 'is', 'how', 'does', 'where', 'what', 'which', 'are', 'do', 'a', 'an', 'in', 'and', 'to', 'for', 'of', 'on', 'with', 'about', 'can'
]);

// Triggers that automatically forward semantic queries to overall architecture summary
const ARCHITECTURE_TRIGGERS = [
  'overall', 'structure', 'stack', 'overview', 'architecture',
  'project', 'how is this built', 'what is this', 'tell me about the project'
];

/**
 * Normalizes user queries, matching keywords against trigger arrays.
 * @param {string} query - Natural language query.
 * @returns {boolean} - True if it matches any architecture trigger.
 */
function matchesArchitectureTrigger(query) {
  const normalized = query.toLowerCase();
  return ARCHITECTURE_TRIGGERS.some(trigger => normalized.includes(trigger));
}

/**
 * Filters stop words from query string and returns an array of lowercase keywords.
 * @param {string} query - Natural language query.
 * @returns {string[]} - Extracted keywords.
 */
function extractKeywords(query) {
  return query
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(word => word && !STOP_WORDS.has(word));
}

/**
 * Scores each memory topic against the query keywords without API call or vectors.
 * @param {object} topics - Topics map from memory.json.
 * @param {string[]} keywords - Extracted keywords.
 * @returns {Array<{key: string, score: number}>} - Ranked list of topics.
 */
function scoreTopics(topics, keywords) {
  const scores = [];

  for (const topicKey of Object.keys(topics)) {
    const topic = topics[topicKey];
    let score = 0;

    // +3 exact match on key name
    if (keywords.includes(topicKey) || topicKey.includes(keywords.join('_'))) {
      score += 3;
    }

    // +2 match inside patterns list
    if (Array.isArray(topic.patterns)) {
      topic.patterns.forEach(p => {
        const lowerPattern = p.toLowerCase();
        if (keywords.some(kw => lowerPattern.includes(kw))) {
          score += 2;
        }
      });
    }

    // +1 word match in summary string
    const summaryLower = (topic.summary || '').toLowerCase();
    keywords.forEach(kw => {
      if (summaryLower.includes(kw)) {
        score += 1;
      }
    });

    scores.push({ key: topicKey, score, topic });
  }

  scores.sort((a, b) => b.score - a.score);
  return scores;
}

/**
 * Formats get_architecture payload into clean human readable text.
 * @param {object} memory - Parsed memory.json object.
 * @returns {string} - Clean architectural summary.
 */
function formatArchitecture(memory) {
  const name = memory.meta?.projectName || 'Unnamed Project';
  const language = memory.stack?.language || 'Not detected';
  const framework = memory.stack?.framework || 'Not detected';
  const database = memory.stack?.database || 'Not detected';
  const overview = memory.analysis?.projectOverview || 'No overview available.';
  const archStyle = memory.analysis?.architectureStyle || 'No architecture style available.';

  let output = `==================================================\n`;
  output += `🧠 KOGNIT PROJECT MEMORY: ${name}\n`;
  output += `==================================================\n\n`;
  output += `🔧 Technology Stack: ${language} / ${framework} / ${database}\n`;
  output += `🏗️  Architecture Style: ${archStyle}\n\n`;
  output += `📌 Project Overview:\n${overview}\n\n`;

  output += `📁 Folder Structure & Roles:\n`;
  if (Array.isArray(memory.analysis?.folderRoles)) {
    memory.analysis.folderRoles.forEach(f => {
      output += `  • [${f.folder}]: ${f.role}\n`;
    });
  } else {
    output += `  No folder roles defined.\n`;
  }
  output += `\n`;

  output += `⚙️ Key Conventions:\n`;
  if (Array.isArray(memory.analysis?.keyConventions)) {
    memory.analysis.keyConventions.forEach((c, idx) => {
      output += `  ${idx + 1}. ${c}\n`;
    });
  } else {
    output += `  No conventions defined.\n`;
  }
  output += `\n`;

  output += `⚠️ What To Know Before Coding:\n`;
  if (Array.isArray(memory.analysis?.whatToKnowBeforeCoding)) {
    memory.analysis.whatToKnowBeforeCoding.forEach((w, idx) => {
      output += `  ${idx + 1}. ${w}\n`;
    });
  } else {
    output += `  None.\n`;
  }

  return output;
}

/**
 * Auto-registers the local kognit mcp server in Claude Desktop and Cursor configurations.
 * @param {string} projectName - The name of the project.
 * @param {number} port - The server's HTTP port.
 */
async function setupMcpConfigs(projectName, port) {
  const mcpEntry = {
    url: `http://localhost:${port}/mcp`,
    name: 'kognit',
    description: `Project architecture memory for ${projectName}`
  };

  const results = [];

  // 1. Claude Desktop config path setup
  const home = os.homedir();
  const claudePaths = [
    path.join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'), // Windows standard path
    path.join(home, '.claude', 'claude_desktop_config.json'),
    path.join(home, '.config', 'Claude', 'claude_desktop_config.json')
  ];

  for (const cPath of claudePaths) {
    try {
      await fs.promises.mkdir(path.dirname(cPath), { recursive: true });
      let config = { mcpServers: {} };

      if (fs.existsSync(cPath)) {
        try {
          const raw = await fs.promises.readFile(cPath, 'utf8');
          config = JSON.parse(raw);
        } catch (e) {}
      }

      if (!config.mcpServers) config.mcpServers = {};
      config.mcpServers.kognit = mcpEntry;

      await fs.promises.writeFile(cPath, JSON.stringify(config, null, 2), 'utf8');
      results.push(`Claude Desktop config updated at: ${cPath}`);
      break; // stop after writing first valid path
    } catch (e) {
      // suppress write errors
    }
  }

  // 2. Cursor config path setup
  const cursorPaths = [
    path.join(home, 'AppData', 'Roaming', 'Cursor', 'User', 'globalStorage', 'mcp.json'), // Windows Cursor MCP storage
    path.join(home, '.cursor', 'mcp.json'),
    path.join(home, '.config', 'Cursor', 'mcp.json')
  ];

  for (const cPath of cursorPaths) {
    try {
      await fs.promises.mkdir(path.dirname(cPath), { recursive: true });
      let config = { mcpServers: {} };

      if (fs.existsSync(cPath)) {
        try {
          const raw = await fs.promises.readFile(cPath, 'utf8');
          config = JSON.parse(raw);
        } catch (e) {}
      }

      if (!config.mcpServers) config.mcpServers = {};
      config.mcpServers.kognit = mcpEntry;

      await fs.promises.writeFile(cPath, JSON.stringify(config, null, 2), 'utf8');
      results.push(`Cursor config updated at: ${cPath}`);
      break; // stop after writing first valid path
    } catch (e) {
      // suppress write errors
    }
  }

  return results;
}

/**
 * Main server factory initiating HTTP JSON-RPC endpoint.
 * @param {string} memoryPath - Absolute path to memory.json.
 * @param {number} [port=3847] - TCP Port to bind.
 * @returns {http.Server} - Bound HTTP server instance.
 */
function startServer(memoryPath, port = 3847) {
  const resolvedPath = path.resolve(memoryPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`memory.json not found at location: ${resolvedPath}. Run analyze first.`);
  }

  // Synchronously load memory array at startup for instant responses
  const memoryContent = fs.readFileSync(resolvedPath, 'utf8');
  const memory = JSON.parse(memoryContent);
  const projectName = memory.meta?.projectName || 'unnamed-project';

  // Build a lookup map: normalizedKey (no ext) → fullPath (with ext)
  // Falls back to the key itself when no entry is found
  const fileExtMap = memory.fileExtensionMap || {};
  function resolveFilePath(normalizedKey) {
    return fileExtMap[normalizedKey] || normalizedKey;
  }

  // Available Tools Registry Schemas
  

  const server = http.createServer(async (req, res) => {
    // 6. Set response headers on every response
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    // 7. Handle OPTIONS preflight requests
    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    // 1. GET /health
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', project: projectName, port }));
      return;
    }

    // 2. POST /mcp
    if (req.method === 'POST' && req.url === '/mcp') {
      let body = '';
      req.on('data', chunk => {
        body += chunk.toString();
      });

      
      req.on('end', async () => {
        let request;
        try {
          request = JSON.parse(body);
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }));
          return;
        }

        const response = await handleJsonRpcRequest(request, memory, resolveFilePath);
        if (response === null) {
            res.writeHead(200);
            res.end();
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(response));
      });
      return;
    }

    // Default 404
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });


  server.listen(port, async () => {
    // Perform AI tool configuration setups upon start
    const configsWritten = await setupMcpConfigs(projectName, port);
    global.__configsWritten = configsWritten; // pass to test metrics checking
  });

  return server;
}



async function handleJsonRpcRequest(request, memory, resolveFilePath) {
  const id = request.id !== undefined ? request.id : null;
  const method = request.method;

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'kognit', version: '1.0.0' }
      },
      id
    };
  }

  if (method === 'notifications/initialized') {
    return null; // Signals empty 200 OK
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      result: { tools: TOOLS },
      id
    };
  }

  if (method === 'tools/call') {
    const toolName = request.params?.name;
    const args = request.params?.arguments || {};
    let textResult = '';

    try {
      switch (toolName) {
        case 'get_architecture': {
          textResult = formatArchitecture(memory);
          break;
        }
        case 'get_dependencies': {
          const filePath = args.file_path;
          const depth = args.depth !== undefined ? args.depth : 2;
          const graphWrapper = { nodes: memory.graph?.adjacency || {}, stats: memory.graph?.stats || {} };
          const normalizedFile = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
          if (!graphWrapper.nodes[normalizedFile]) {
            const baseName = path.basename(normalizedFile);
            const matchingSuggestions = Object.keys(graphWrapper.nodes).filter(k => k.includes(baseName));
            if (matchingSuggestions.length > 0) {
              textResult = `Error: File "${filePath}" not found in dependency graph.\nDid you mean:\n${matchingSuggestions.map(s => `  - ${s}`).join('\n')}`;
            } else {
              textResult = `Error: File "${filePath}" not found in dependency graph. No similar files detected.`;
            }
          } else {
            const deps = getDependencies(graphWrapper, normalizedFile, depth);
            if (deps.length > 0) {
              textResult = `Dependencies for "${resolveFilePath(normalizedFile)}" up to depth ${depth}:\n`;
              deps.forEach(dep => {
                const dir = path.dirname(dep);
                const roleMatch = memory.analysis?.folderRoles?.find(f => dir.startsWith(f.folder))?.role || 'Source module';
                textResult += `  • \`${resolveFilePath(dep)}\` (${roleMatch})\n`;
              });
            } else {
              textResult = `File "${resolveFilePath(normalizedFile)}" has no recorded dependencies in memory.`;
            }
          }
          break;
        }
        case 'get_dependents': {
          const filePath = args.file_path;
          const includeTests = args.include_tests !== undefined ? args.include_tests : true;
          const graphWrapper = { nodes: memory.graph?.adjacency || {}, stats: memory.graph?.stats || {} };
          const normalizedFile = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
          if (!graphWrapper.nodes[normalizedFile]) {
            const baseName = path.basename(normalizedFile);
            const matchingSuggestions = Object.keys(graphWrapper.nodes).filter(k => k.includes(baseName));
            if (matchingSuggestions.length > 0) {
              textResult = `Error: File "${filePath}" not found in dependency graph.\nDid you mean:\n${matchingSuggestions.map(s => `  - ${s}`).join('\n')}`;
            } else {
              textResult = `Error: File "${filePath}" not found in dependency graph. No similar files detected.`;
            }
          } else {
            const dependentsList = getDependents(graphWrapper, normalizedFile, includeTests);
            if (dependentsList.length === 0) {
              textResult = `No files depend on \`${resolveFilePath(normalizedFile)}\`. Safe to change.`;
            } else {
              textResult = `${dependentsList.length} file${dependentsList.length !== 1 ? 's' : ''} depend on \`${resolveFilePath(normalizedFile)}\`:\n`;
              dependentsList.forEach(dep => {
                const dir = path.dirname(dep);
                const roleMatch = memory.analysis?.folderRoles?.find(f => dir.startsWith(f.folder))?.role || 'Source module';
                textResult += `  • \`${resolveFilePath(dep)}\` (${roleMatch})\n`;
              });
            }
          }
          break;
        }
        case 'get_conventions': {
          const category = (args.category || 'all').toLowerCase();
          const conventions = memory.conventions || [];
          if (conventions.length === 0) {
            textResult = `No conventions were detected for this project memory.`;
          } else if (category === 'all') {
            textResult = `Project Coding Conventions:\n`;
            conventions.forEach((c, idx) => { textResult += `  ${idx + 1}. ${c}\n`; });
          } else {
            const filtered = conventions.filter(c => c.toLowerCase().includes(category));
            if (filtered.length > 0) {
              textResult = `Project Coding Conventions (filtered by "${category}"):\n`;
              filtered.forEach((c, idx) => { textResult += `  ${idx + 1}. ${c}\n`; });
            } else {
              textResult = `No conventions found matching category keyword "${category}".\nAll conventions:\n` + conventions.map((c, idx) => `  ${idx + 1}. ${c}`).join('\n');
            }
          }
          break;
        }
        case 'search_memory': {
          const query = args.query || '';
          if (matchesArchitectureTrigger(query)) {
            textResult = formatArchitecture(memory);
          } else {
            const keywords = extractKeywords(query);
            const ranked = scoreTopics(memory.topics || {}, keywords);
            if (ranked.length > 0 && ranked[0].score > 0) {
              const top = ranked[0];
              textResult = `Found: **${top.key.replace(/_/g, ' ')}**\n\n📌 Summary:\n${top.topic.summary}\n\n🔑 Key Patterns & Identifiers:\n`;
              if (Array.isArray(top.topic.patterns)) {
                top.topic.patterns.forEach(p => { textResult += `  • \`${p}\`\n`; });
              }
              textResult += `\n🚀 Best entry point: \`${resolveFilePath(top.topic.entry_point)}\`\n📁 Implementing files:\n`;
              if (Array.isArray(top.topic.files)) {
                top.topic.files.forEach(f => { textResult += `  - \`${resolveFilePath(f)}\`\n`; });
              }
            } else {
              textResult = `No exact match found. Related topics in this project:\n`;
              const suggested = Object.keys(memory.topics || {}).slice(0, 3);
              if (suggested.length > 0) {
                 suggested.forEach(s => {
                  const ep = memory.topics[s]?.entry_point || 'N/A';
                  textResult += `  - **${s}** (read first: \`${ep}\`)\n`;
                });
              }
              textResult += `\nSearch again with one of these terms.`;
            }
          }
          break;
        }
        default: {
          return { jsonrpc: '2.0', error: { code: -32601, message: `Tool "${toolName}" not registered` }, id };
        }
      }

      return {
        jsonrpc: '2.0',
        result: { content: [{ type: 'text', text: textResult }] },
        id
      };
    } catch (toolError) {
      return { jsonrpc: '2.0', error: { code: -32603, message: `Tool execution failed: ${toolError.message}` }, id };
    }
  }

  return { jsonrpc: '2.0', error: { code: -32601, message: `Method "${method}" not registered` }, id };
}

function startStdioServer(memoryPath) {
  const resolvedPath = path.resolve(memoryPath);
  if (!fs.existsSync(resolvedPath)) {
    console.error(JSON.stringify({ error: `memory.json not found at location: ${resolvedPath}` }));
    process.exit(1);
  }

  const memoryContent = fs.readFileSync(resolvedPath, 'utf8');
  const memory = JSON.parse(memoryContent);
  const fileExtMap = memory.fileExtensionMap || {};
  function resolveFilePath(normalizedKey) { return fileExtMap[normalizedKey] || normalizedKey; }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });

  rl.on('line', async (line) => {
    if (!line.trim()) return;
    try {
      const request = JSON.parse(line);
      const response = await handleJsonRpcRequest(request, memory, resolveFilePath);
      if (response !== null) {
        process.stdout.write(JSON.stringify(response) + '\n');
      }
    } catch (err) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }) + '\n');
    }
  });
}

module.exports = {
  startServer,
  startStdioServer
};

