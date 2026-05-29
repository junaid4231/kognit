const path = require('path');

/**
 * Checks if a normalized file path represents a test file.
 * @param {string} filePath - The normalized file path.
 * @returns {boolean}
 */
function isTestFile(filePath) {
  const parts = filePath.split('/');
  const filename = parts[parts.length - 1].toLowerCase();
  
  const hasTestFolder = parts.some(part => {
    const lower = part.toLowerCase();
    return lower === 'test' || lower === 'tests' || lower === '__tests__';
  });

  const hasTestSuffix = filename.endsWith('.test') || 
                        filename.endsWith('.spec') || 
                        filename.endsWith('_test') || 
                        filename.includes('.test.') || 
                        filename.includes('.spec.');

  return hasTestFolder || hasTestSuffix;
}

/**
 * Normalizes all path structures (JS relative, Python dots, Go modules) to forward-slash relative paths without extensions.
 * @param {string} importStr - The raw import string.
 * @param {string} currentFileKey - The normalized file path of the importing file.
 * @param {string} [goModuleName] - The parsed module name from go.mod.
 * @returns {string} - The normalized path.
 */
function normalizePath(importStr, currentFileKey, goModuleName = '') {
  let cleaned = importStr.trim().replace(/\\/g, '/');

  // Strip file extensions if present
  cleaned = cleaned.replace(/\.(py|js|ts|jsx|tsx|go|java|rs|rb)$/i, '');

  // 1. Python dotted relative imports (e.g. .models, ..db)
  if (cleaned.startsWith('.') && !cleaned.startsWith('./') && !cleaned.startsWith('../')) {
    const dotsMatch = cleaned.match(/^(\.+)(.*)$/);
    if (dotsMatch) {
      const dotsCount = dotsMatch[1].length;
      const trailingPath = dotsMatch[2].replace(/\./g, '/');
      const dirParts = currentFileKey.split('/');
      
      // Remove trailing parts based on dots count
      // Single dot '.' (length 1) means same folder (remove 1 part from directory segments)
      // Double dots '..' (length 2) means parent folder (remove 2 parts), etc.
      const sliceEnd = Math.max(0, dirParts.length - dotsCount);
      const baseDir = dirParts.slice(0, sliceEnd).join('/');
      
      cleaned = baseDir ? `${baseDir}/${trailingPath}` : trailingPath;
      cleaned = cleaned.replace(/^\/+|\/+$/g, '');
      return cleaned;
    }
  }

  // 2. JS/TS Relative imports (e.g. ./auth, ../models/user)
  if (cleaned.startsWith('./') || cleaned.startsWith('../')) {
    const dir = path.dirname(currentFileKey);
    const resolved = path.join(dir, cleaned).split(path.sep).join('/');
    cleaned = resolved.replace(/^\/+|\/+$/g, '');
    return cleaned;
  }

  // 3. JS/TS Absolute aliases (e.g. '@/lib/db', '~/components/Button')
  if (cleaned.startsWith('@/') || cleaned.startsWith('~/')) {
    cleaned = cleaned.replace(/^@[/\\]|^~[/\\]/, 'src/');
    return cleaned.replace(/^\/+|\/+$/g, '');
  }

  // 4. Python dotted absolute imports (e.g. app.services.property_service)
  if (!cleaned.includes('/') && cleaned.includes('.')) {
    cleaned = cleaned.split('.').join('/');
    return cleaned;
  }

  // 5. Go module prefix stripping (e.g. myapp/services/property -> services/property)
  if (goModuleName && cleaned.startsWith(goModuleName + '/')) {
    cleaned = cleaned.slice(goModuleName.length + 1);
  }

  cleaned = cleaned.replace(/^\/+|\/+$/g, '');
  return cleaned;
}

/**
 * Ingest the importMap from summarizer and build a bidirectional queryable dependency graph.
 * @param {object[]} importMap - The importMap list from summarizer.js.
 * @returns {object} - The complete constructed graph object with nodes and stats.
 */
function buildGraph(importMap) {
  const nodes = {};

  // Extract Go module name from importMap files if any
  let goModuleName = '';
  // Identify Go module names by looking at absolute paths in importMap if any exist
  // To be safe, we will rely on normalized parameters passed downstream or infer
  const goModEntry = importMap.find(item => item.file.toLowerCase().endsWith('go.mod'));
  if (goModEntry) {
    // If go.mod was scanned, try to extract module name if it exists inside the map
  }

  // Helper to initialize node structure
  function initNode(fileKey) {
    if (!nodes[fileKey]) {
      nodes[fileKey] = {
        imports: [],
        importedBy: [],
        isEntryPoint: false,
        isTest: isTestFile(fileKey)
      };
    }
  }

  // 1. Initialize all nodes and populate imports
  for (const item of importMap) {
    const fileKey = normalizePath(item.file, '');
    initNode(fileKey);

    for (const rawImport of item.imports) {
      const importKey = normalizePath(rawImport, fileKey, goModuleName);
      
      // Avoid self-imports and duplicates
      if (importKey !== fileKey && !nodes[fileKey].imports.includes(importKey)) {
        nodes[fileKey].imports.push(importKey);
      }
    }
  }

  // 2. Populate importedBy inverse relationships
  for (const fileKey of Object.keys(nodes)) {
    for (const importedKey of nodes[fileKey].imports) {
      initNode(importedKey);
      if (!nodes[importedKey].importedBy.includes(fileKey)) {
        nodes[importedKey].importedBy.push(fileKey);
      }
    }
  }

  // 3. Classify Entry Points and Orphans
  const entryPoints = [];
  const orphans = [];
  let totalRelationships = 0;

  // Basenames that are true application entry points regardless of imports
  const ENTRY_BASENAMES = new Set([
    'main.py', 'app.py', 'index.js', 'server.js', 'app.js',
    'manage.py', 'wsgi.py', 'asgi.py', 'main.go', 'main.java',
    'index.ts', 'main.ts', 'server.ts',
    // Next.js App Router
    'page.tsx', 'layout.tsx', 'page.js', 'layout.js', 'route.ts', 'route.js',
    // SvelteKit
    '+page.svelte', '+layout.svelte'
  ]);

  function isKnownEntryBasename(fileKey) {
    const parts = fileKey.replace(/\\/g, '/').split('/');
    const basename = parts.pop().toLowerCase();
    const dirname = parts.length > 0 ? parts[0].toLowerCase() : '';

    // Explicit entry point directories or files
    if (dirname === 'bin' || dirname === 'cmd' || dirname === 'scripts') return true;
    if (basename.endsWith('cli.js') || basename.endsWith('cli.ts')) return true;

    // Generic entry basenames
    const withoutExt = basename.replace(/\.[^.]+$/, '');
    const isGenericEntry = ENTRY_BASENAMES.has(basename) || 
                           ENTRY_BASENAMES.has(withoutExt + '.py') || 
                           ENTRY_BASENAMES.has(withoutExt + '.js') || 
                           ENTRY_BASENAMES.has(withoutExt + '.ts') ||
                           ENTRY_BASENAMES.has(withoutExt + '.go');

    // Only allow generic names in the project root or direct src/app folder
    if (isGenericEntry) {
      if (parts.length === 0) return true; // Root level (e.g. index.js)
      if (parts.length === 1 && (dirname === 'src' || dirname === 'app')) return true; // src/index.js
    }

    return false;
  }



  for (const fileKey of Object.keys(nodes)) {
    const node = nodes[fileKey];
    totalRelationships += node.imports.length;

    // Strict classification: Only allow known basenames to be entry points
    if (isKnownEntryBasename(fileKey)) {
      node.isEntryPoint = true;
      entryPoints.push(fileKey);
    }

    // Orphans are files that are never imported AND import nothing
    if (node.importedBy.length === 0 && node.imports.length === 0 && !node.isEntryPoint) {
      orphans.push(fileKey);
    }
  }


  // 4. Compute statistics
  let mostImported = null;
  let mostImportedCount = 0;

  for (const fileKey of Object.keys(nodes)) {
    const node = nodes[fileKey];
    if (node.importedBy.length > mostImportedCount) {
      mostImportedCount = node.importedBy.length;
      mostImported = fileKey;
    }
  }

  return {
    nodes,
    stats: {
      totalFiles: Object.keys(nodes).length,
      totalRelationships,
      mostImported,
      mostImportedCount,
      orphans,
      entryPoints
    }
  };
}

/**
 * Returns all unique files that filePath imports, up to [depth] levels.
 * @param {object} graph - The graph object from buildGraph.
 * @param {string} filePath - The starting file path.
 * @param {number} [depth=2] - The search depth level.
 * @returns {string[]} - List of unique imported file paths.
 */
function getDependencies(graph, filePath, depth = 2) {
  const startKey = normalizePath(filePath, '');
  if (!graph.nodes[startKey]) return [];

  const visited = new Set();
  const results = new Set();

  function traverse(currentKey, currentDepth) {
    if (currentDepth > depth) return;
    
    const node = graph.nodes[currentKey];
    if (!node) return;

    for (const importedKey of node.imports) {
      if (importedKey !== startKey) {
        results.add(importedKey);
      }
      
      // Avoid infinite cycles by checking visited set
      if (!visited.has(importedKey)) {
        visited.add(importedKey);
        traverse(importedKey, currentDepth + 1);
        visited.delete(importedKey);
      }
    }
  }

  visited.add(startKey);
  traverse(startKey, 1);
  return Array.from(results);
}

/**
 * Returns ALL unique files in the project that import filePath (the recursive blast radius).
 * @param {object} graph - The graph object from buildGraph.
 * @param {string} filePath - The starting file path.
 * @param {boolean} [includeTests=true] - Whether to include test files.
 * @returns {string[]} - List of dependent files.
 */
function getDependents(graph, filePath, includeTests = true) {
  const startKey = normalizePath(filePath, '');
  if (!graph.nodes[startKey]) return [];

  const visited = new Set();
  const results = new Set();

  function traverse(currentKey) {
    const node = graph.nodes[currentKey];
    if (!node) return;

    for (const dependentKey of node.importedBy) {
      if (!results.has(dependentKey)) {
        // Enforce test checks
        const isTest = graph.nodes[dependentKey]?.isTest || isTestFile(dependentKey);
        if (includeTests || !isTest) {
          results.add(dependentKey);
        }

        if (!visited.has(dependentKey)) {
          visited.add(dependentKey);
          traverse(dependentKey);
          visited.delete(dependentKey);
        }
      }
    }
  }

  visited.add(startKey);
  traverse(startKey);
  return Array.from(results);
}

/**
 * Returns files that nothing imports and they import nothing (isolated dead code).
 * @param {object} graph - The graph object from buildGraph.
 * @returns {string[]} - List of orphan files.
 */
function getOrphans(graph) {
  return graph.stats.orphans;
}

/**
 * Returns files sorted by number of direct dependents (most imported first).
 * @param {object} graph - The graph object from buildGraph.
 * @returns {string[]} - Ordered list of critical file keys.
 */
function getCriticalFiles(graph) {
  const fileKeys = Object.keys(graph.nodes);
  
  fileKeys.sort((a, b) => {
    const aCount = graph.nodes[a].importedBy.length;
    const bCount = graph.nodes[b].importedBy.length;
    if (bCount !== aCount) {
      return bCount - aCount; // descending count
    }
    return a.localeCompare(b); // alphabetical tie breaker
  });

  return fileKeys;
}

module.exports = {
  buildGraph,
  getDependencies,
  getDependents,
  getOrphans,
  getCriticalFiles,
  normalizePath
};
