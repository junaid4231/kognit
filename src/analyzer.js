const path = require('path');
const { getCriticalFiles, getOrphans } = require('./graph');

/**
 * DFS cycle detection helper.
 * @param {object} graph - Graph object.
 * @returns {Array<string[]>} - Unique cycles.
 */
function findCircularDependencies(graph) {
  const cycles = [];
  const visited = new Set();
  const pathStack = [];

  function dfs(nodeKey) {
    const idx = pathStack.indexOf(nodeKey);
    if (idx !== -1) {
      const cycle = pathStack.slice(idx);
      const sortedCycleKey = [...cycle].sort().join(' -> ');
      if (!cycles.some(c => [...c].sort().join(' -> ') === sortedCycleKey)) {
        cycles.push(cycle);
      }
      return;
    }

    if (visited.has(nodeKey)) return;

    visited.add(nodeKey);
    pathStack.push(nodeKey);

    const node = graph.nodes[nodeKey];
    if (node) {
      for (const imp of node.imports) {
        dfs(imp);
      }
    }

    pathStack.pop();
  }

  for (const nodeKey of Object.keys(graph.nodes)) {
    dfs(nodeKey);
  }

  return cycles;
}

/**
 * Builds compressed adjacency list of the graph, capped at 3000 chars.
 * @param {object} graph - Graph object.
 * @returns {string} - Serialized adjacency JSON.
 */
function compressGraph(graph) {
  const criticalKeys = getCriticalFiles(graph).slice(0, 20);
  const criticalFiles = criticalKeys.map(fileKey => {
    return {
      file: fileKey,
      importedBy: graph.nodes[fileKey]?.importedBy || []
    };
  });

  const entryPoints = graph.stats.entryPoints || [];
  const orphans = getOrphans(graph) || [];
  const cycles = findCircularDependencies(graph);

  const adjacency = {
    criticalFiles,
    entryPoints,
    orphans,
    cycles
  };

  let result = JSON.stringify(adjacency);
  
  // Truncate criticalFiles list incrementally if over 3000 chars limit
  while (result.length > 3000 && criticalFiles.length > 0) {
    criticalFiles.pop();
    adjacency.criticalFiles = criticalFiles;
    result = JSON.stringify(adjacency);
  }

  if (result.length > 3000) {
    result = result.slice(0, 3000);
  }

  return result;
}

/**
 * Dynamically loads the selected AI API provider module.
 * @param {string} providerName - 'groq' | 'claude' | 'gemini' | 'ollama'.
 * @returns {Promise<object>} - Loaded provider module.
 */
function loadProvider(providerName) {
  const name = (providerName || 'groq').toLowerCase();
  if (name === 'mock' && global.__mockProvider) {
    return global.__mockProvider;
  }
  const { loadProvider: load } = require('./providers');
  return load(name);
}

/**
 * Strict structural analysis schema validator.
 * @param {object} parsed - Parsed response object.
 */
function validateResponse(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Response is not a valid JSON object');
  }

  if (!parsed.hasOwnProperty('analysis')) {
    throw new Error('Missing required field: analysis');
  }
  if (!parsed.hasOwnProperty('topics')) {
    throw new Error('Missing required field: topics');
  }

  const requiredAnalysisFields = [
    'projectOverview',
    'architectureStyle',
    'keyConventions',
    'folderRoles',
    'whatToKnowBeforeCoding',
    'suggestedImprovements'
  ];

  for (const field of requiredAnalysisFields) {
    if (!parsed.analysis.hasOwnProperty(field)) {
      throw new Error(`Missing required field: analysis.${field}`);
    }
  }

  const topics = parsed.topics;
  if (typeof topics !== 'object' || topics === null) {
    throw new Error('Topics is not a valid JSON object');
  }

  const requiredTopicFields = ['files', 'summary', 'patterns', 'entry_point'];

  for (const topicKey of Object.keys(topics)) {
    const topic = topics[topicKey];
    if (typeof topic !== 'object' || topic === null) {
      throw new Error(`Topic "${topicKey}" is not a valid object`);
    }

    for (const field of requiredTopicFields) {
      if (!topic.hasOwnProperty(field)) {
        throw new Error(`Missing required field: topics.${topicKey}.${field}`);
      }
    }
  }
}

/**
 * Send the project summary and dependency graph to LLM provider to get deep architectural analysis.
 * @param {object} summary - Structured project summary JSON from summarizer.js.
 * @param {object} graph - Bidirectional dependency graph from graph.js.
 * @param {object} [config={}] - Pipeline runtime config (e.g. config.provider).
 * @returns {Promise<object>} - Validated and parsed architectural analysis JSON.
 */
async function analyzeProject(summary, graph, config = {}) {
  // Compress graph to Section A (max 3000 chars)
  const graphSectionText = compressGraph(graph);

  // SECTION B — Smart code snippets (max 9000 chars)
  const snippetsBase = {
    detectedStack: summary.detectedStack,
    keyFileSummaries: summary.keyFileSummaries,
    snippets: []
  };

  const maxTotalChars = 15000;
  if (summary.totalChars > maxTotalChars) {
    throw new Error(`Summary payload exceeds maximum length (${summary.totalChars} chars). Limit is ${maxTotalChars}.`);
  }
  const maxSectionBChars = maxTotalChars - graphSectionText.length;

  let currentSectionBLen = JSON.stringify(snippetsBase).length;
  for (const tf of summary.tierFiles) {
    const snippetObj = { file: tf.file, content: tf.content };
    const serializedSnippet = JSON.stringify(snippetObj);

    if (currentSectionBLen + serializedSnippet.length + 2 > maxSectionBChars) {
      const remainingSpace = maxSectionBChars - currentSectionBLen - JSON.stringify({ file: tf.file, content: "" }).length - 10;
      if (remainingSpace > 50) {
        snippetObj.content = tf.content.slice(0, remainingSpace) + '\n... [truncated]';
        snippetsBase.snippets.push(snippetObj);
      }
      break;
    }

    snippetsBase.snippets.push(snippetObj);
    currentSectionBLen = JSON.stringify(snippetsBase).length;
  }

  const snippetsSectionText = JSON.stringify(snippetsBase);

  // System instructions
  const systemPrompt = `You are a senior software architect performing a deep code review. You receive an import graph and real source code snippets from a codebase. Your job is to produce architectural memory that a NEW developer can immediately act on.

RULES — NEVER VIOLATE THESE:
1. Return ONLY valid JSON. No markdown, no backticks, no prose. Raw JSON only.
2. Every string must reference ACTUAL code you saw in the snippets. Name real functions, classes, decorators, file paths.
3. FORBIDDEN generic phrases: "familiarity with", "makes the code easier", "this library is important", "separation of concerns", "it is important to understand". If you write any of these, your output is rejected.
4. FORBIDDEN vague descriptions: do not say what a folder "contains" — say what it DOES and HOW.
5. For whatToKnowBeforeCoding: each item must be an actionable warning or gotcha. It MUST NOT duplicate ANY content from keyConventions. Bad: "The app uses SQLAlchemy". Good: "All DB sessions are injected via get_db() FastAPI dependency — never instantiate Session directly in route handlers; session lifecycle is managed by context manager in db/client.py".
6. For topics.patterns: list actual identifiers you saw — function names, class names, decorator names, variable names.
7. NEVER write conventions or rules about basic language syntax (like 'use async/await', 'use destructuring', 'use let/const'). Your rules MUST be about architecture, data flow, budgets, error handling patterns, or state management specific to this exact codebase!
8. keyConventions should list expected standard rules. whatToKnowBeforeCoding should list unexpected gotchas and warnings. DO NOT REPEAT YOURSELF across these two sections.`;

  // User instructions
  const userPrompt = `Analyze this codebase and return a JSON object with EXACTLY these two top-level keys: "analysis" and "topics".

=== QUALITY BAR ===
Bad output (REJECTED): "The application uses SQLAlchemy for database interactions, so familiarity with this library is important."
Good output (REQUIRED): "All DB sessions injected via get_db() FastAPI dependency — never instantiate Session directly; session lifecycle managed by context manager in db/client.py using try/finally commit/rollback pattern."

Every sentence must pass this test: could a developer COPY THIS RULE into a coding decision? If yes, keep it. If no, rewrite it.

=== OUTPUT SCHEMA ===

"analysis" must contain:
{
  "projectOverview": "2-3 sentences. Name specific features, CLI commands, API endpoints, or integrations you saw in the code.",
  "architectureStyle": "Pattern name + one-sentence description naming which files call which. e.g. Layered Architecture — routes/* call services/* call db/client.py; no route imports db directly.",
  "keyConventions": [
    "Coding rules and standards (e.g. naming, architecture patterns). Must be completely DIFFERENT from whatToKnowBeforeCoding."
  ],
  "folderRoles": [
    { "folder": "actual/path", "role": "What this folder's files DO — name 1-2 actual files or functions inside" }
  ],
  "whatToKnowBeforeCoding": [
    "Gotchas, warnings, and hidden traps (e.g. missing this breaks X). Must be completely DIFFERENT from keyConventions."
  ],
  "suggestedImprovements": [
    "Specific improvement referencing an actual gap or pattern you observed in the code."
  ]
}

"topics" must contain:
{
  "topic_name_lowercase_underscored": {
    "files": ["actual file paths implementing this topic"],
    "summary": "How THIS project specifically implements this. Name actual functions, decorators, config values you saw.",
    "patterns": ["actual_function_name()", "ClassName", "@decorator_name", "CONSTANT_NAME"],
    "entry_point": "single most important file for this topic"
  }
}

Extract topics for every domain visible in the code:
authentication, authorization, database_access, caching, api_routing, background_jobs, file_storage, email, payments, logging, error_handling, testing_patterns — plus any project-specific topics.

=== CODEBASE DATA ===
[GRAPH SECTION]
${graphSectionText}

[SNIPPETS SECTION]
${snippetsSectionText}`;

  // 1. Dynamically load provider
  const provider = loadProvider(config.provider || 'groq');

  // 2. Call provider
  const rawPayload = await provider.analyze(systemPrompt, userPrompt, config);
  const rawResponse = rawPayload.text;

  // 3. Strip backticks if present
  let cleanText = rawResponse.trim();
  if (cleanText.startsWith('```')) {
    cleanText = cleanText.replace(/^```(?:json)?\n?/i, '');
    cleanText = cleanText.replace(/\n?```$/i, '');
  }
  cleanText = cleanText.trim();

  // 4. Parse response JSON
  let parsed;
  try {
    parsed = JSON.parse(cleanText);
  } catch (error) {
    throw new Error(`Failed to parse architectural analysis JSON. Parse error: ${error.message}.\nRaw text: ${rawResponse}`);
  }

  // 5. Strict schema validation
  validateResponse(parsed);

  return parsed;
}

module.exports = {
  analyzeProject
};
