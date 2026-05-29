const fs = require('fs');
const path = require('path');

/**
 * Safely read a file's content as a string. Returns null if the file cannot be read.
 * @param {string} filePath - Absolute path to the file.
 * @returns {Promise<string|null>}
 */
async function readFileSafely(filePath) {
  try {
    return await fs.promises.readFile(filePath, 'utf8');
  } catch (error) {
    return null;
  }
}

/**
 * Preprocesses content by collapsing multiline imports (parentheses or braces) into single lines.
 * @param {string} content - The code file content.
 * @returns {string} - Content with collapsed imports.
 */
function collapseImports(content) {
  let collapsed = content;
  
  // Collapse Python multiline imports: from module import ( ... )
  collapsed = collapsed.replace(/from\s+([\w.]+)\s+import\s*\(([^)]+)\)/gs, (match, moduleName, importedNames) => {
    const cleanedNames = importedNames.replace(/\s+/g, ' ').trim();
    return `from ${moduleName} import ${cleanedNames}`;
  });

  // Collapse JS/TS multiline imports: import { ... } from '...'
  collapsed = collapsed.replace(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/gs, (match, importedNames, modulePath) => {
    const cleanedNames = importedNames.replace(/\s+/g, ' ').trim();
    return `import { ${cleanedNames} } from '${modulePath}'`;
  });

  // Collapse JS/TS multiline requires: const { ... } = require('...')
  collapsed = collapsed.replace(/(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(['"]([^'"]+)['"]\)/gs, (match, importedNames, modulePath) => {
    const cleanedNames = importedNames.replace(/\s+/g, ' ').trim();
    return `const { ${cleanedNames} } = require('${modulePath}')`;
  });

  return collapsed;
}

/**
 * Extract all local imports from a file's first 30 lines.
 * @param {string} content - Full file content.
 * @param {string} relativePath - The relative path of the file.
 * @param {string} language - The detected language of the project.
 * @param {string} goModuleName - The parsed module name from go.mod (if Go project).
 * @param {string} projectName - The project folder name.
 * @returns {string[]} - Array of unique local import path representations.
 */
function extractLocalImports(content, relativePath, language, goModuleName, projectName) {
  const imports = new Set();
  const ext = path.extname(relativePath).toLowerCase();

  // Take the first 30 lines
  const lines = content.split(/\r?\n/).slice(0, 30);
  const preprocessed = collapseImports(lines.join('\n'));

  if (['.js', '.ts', '.jsx', '.tsx'].includes(ext)) {
    // JS/TS Imports
    const importRegex = /import\s+.*?\s+from\s+['"]([^'"]+)['"]/g;
    let match;
    while ((match = importRegex.exec(preprocessed)) !== null) {
      const importPath = match[1];
      if (importPath.startsWith('.')) {
        imports.add(importPath);
      }
    }
    // JS/TS Requires
    const requireRegex = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((match = requireRegex.exec(preprocessed)) !== null) {
      const importPath = match[1];
      if (importPath.startsWith('.')) {
        imports.add(importPath);
      }
    }
  } else if (ext === '.py') {
    // Python imports
    const fromRegex = /from\s+([\w.]+)\s+import/g;
    let match;
    while ((match = fromRegex.exec(preprocessed)) !== null) {
      const importPath = match[1];
      if (importPath.startsWith('.') || importPath.startsWith(projectName) || importPath.startsWith('app') || importPath.startsWith('src')) {
        imports.add(importPath);
      }
    }
    const importRegex = /^import\s+([\w.]+)/gm;
    while ((match = importRegex.exec(preprocessed)) !== null) {
      const importPath = match[1];
      if (importPath.startsWith('.') || importPath.startsWith(projectName) || importPath.startsWith('app') || importPath.startsWith('src')) {
        imports.add(importPath);
      }
    }
  } else if (ext === '.go') {
    // Go imports
    const importRegex = /import\s+"([^"]+)"/g;
    let match;
    while ((match = importRegex.exec(preprocessed)) !== null) {
      const importPath = match[1];
      if (goModuleName && importPath.startsWith(goModuleName)) {
        imports.add(importPath);
      }
    }
  } else if (ext === '.java') {
    // Java imports
    const importRegex = /import\s+(com\.\w+[\w.]+);/g;
    let match;
    while ((match = importRegex.exec(preprocessed)) !== null) {
      imports.add(match[1]);
    }
  }

  return Array.from(imports);
}

/**
 * Heuristically detect stack details based on package.json, requirements.txt, and directory structure.
 * @param {object} packageJson - Parsed package.json object or null.
 * @param {string} requirementsTxt - Content of requirements.txt or null.
 * @param {object[]} folderStructure - Array of files/directories metadata from scanner.
 * @returns {object} - Detected stack attributes.
 */
function detectStack(packageJson, requirementsTxt, folderStructure) {
  const stack = {
    language: 'JavaScript', // Default fallback
    framework: null,
    database: null,
    styling: null,
    testing: null
  };

  let pyCount = 0, tsCount = 0, jsCount = 0, goCount = 0, javaCount = 0, rsCount = 0, rbCount = 0;
  const fileBasenames = new Set();

  for (const item of folderStructure) {
    if (item.type === 'file') {
      const ext = path.extname(item.path).toLowerCase();
      if (ext === '.py') pyCount++;
      else if (ext === '.ts' || ext === '.tsx') tsCount++;
      else if (ext === '.js' || ext === '.jsx') jsCount++;
      else if (ext === '.go') goCount++;
      else if (ext === '.java') javaCount++;
      else if (ext === '.rs') rsCount++;
      else if (ext === '.rb') rbCount++;

      fileBasenames.add(path.basename(item.path).toLowerCase());
    }
  }

  // 1. Language Detection
  if (pyCount > 3) stack.language = 'Python';
  else if (tsCount > 3) stack.language = 'TypeScript';
  else if (jsCount > 3) stack.language = 'JavaScript';
  else if (goCount > 3) stack.language = 'Go';
  else if (javaCount > 3) stack.language = 'Java';
  else if (rsCount > 3) stack.language = 'Rust';
  else if (rbCount > 3) stack.language = 'Ruby';

  const deps = new Set();
  const devDeps = new Set();

  if (packageJson) {
    if (packageJson.dependencies) {
      Object.keys(packageJson.dependencies).forEach(d => deps.add(d.toLowerCase()));
    }
    if (packageJson.devDependencies) {
      Object.keys(packageJson.devDependencies).forEach(d => devDeps.add(d.toLowerCase()));
    }
  }

  if (requirementsTxt) {
    requirementsTxt.split(/\r?\n/).forEach(line => {
      const match = line.match(/^([a-zA-Z0-9_\-]+)/);
      if (match) {
        deps.add(match[1].toLowerCase());
      }
    });
  }

  // 2. Framework Detection
  if (deps.has('next') || fileBasenames.has('next.config.js') || fileBasenames.has('next.config.mjs')) {
    stack.framework = 'Next.js';
  } else if (deps.has('fastapi') || requirementsTxt?.includes('fastapi')) {
    stack.framework = 'FastAPI';
  } else if (deps.has('django') || requirementsTxt?.includes('django') || fileBasenames.has('manage.py')) {
    stack.framework = 'Django';
  } else if (deps.has('express')) {
    stack.framework = 'Express';
  } else if (fileBasenames.has('pom.xml') && (content => content && content.includes('spring-boot'))(requirementsTxt)) {
    // Pom.xml spring boot checking is executed in main summary logic
    stack.framework = 'Spring Boot';
  } else if (fileBasenames.has('go.mod') && deps.has('gin')) {
    stack.framework = 'Gin (Go)';
  }

  // 3. Database Detection
  if (deps.has('prisma') || devDeps.has('prisma') || fileBasenames.has('schema.prisma')) {
    stack.database = 'Prisma';
  } else if (deps.has('mongoose') || deps.has('mongodb')) {
    stack.database = 'MongoDB';
  } else if (deps.has('sqlalchemy') || requirementsTxt?.includes('sqlalchemy')) {
    stack.database = 'SQLAlchemy';
  } else if (deps.has('redis') || deps.has('ioredis') || requirementsTxt?.includes('redis')) {
    stack.database = 'Redis';
  } else if (deps.has('pg') || deps.has('postgres') || deps.has('postgresql')) {
    stack.database = 'PostgreSQL';
  }

  // 4. Styling Detection
  if (deps.has('tailwindcss') || devDeps.has('tailwindcss') || fileBasenames.has('tailwind.config.js')) {
    stack.styling = 'Tailwind CSS';
  } else if (fileBasenames.has('tailwind.config.ts')) {
    stack.styling = 'Tailwind CSS';
  }

  // 5. Testing Detection
  if (deps.has('jest') || devDeps.has('jest')) {
    stack.testing = 'Jest';
  } else if (deps.has('pytest') || requirementsTxt?.includes('pytest') || fileBasenames.has('pytest.ini')) {
    stack.testing = 'Pytest';
  }

  return stack;
}

/**
 * Check if a file matches the TIER 1 Always-Read files list.
 * @param {string} relativePath - The file path.
 * @returns {boolean}
 */
function isTier1File(relativePath) {
  const filename = path.basename(relativePath).toLowerCase();
  const TIER1_BASENAMES = new Set([
    'main.py', 'app.py', 'index.js', 'server.js', 'app.js',
    'manage.py', 'wsgi.py', 'asgi.py', 'main.go', 'main.java'
  ]);
  return TIER1_BASENAMES.has(filename);
}

/**
 * Check if a file path is located in specific target folders.
 * @param {string} relativePath - The file path.
 * @param {string[]} folderNames - List of target folder names.
 * @returns {boolean}
 */
function isInFolders(relativePath, folderNames) {
  const parts = relativePath.split('/');
  return parts.some(part => folderNames.includes(part.toLowerCase()));
}

/**
 * Create structural summaries of key configuration files.
 * @param {string} file - The file path.
 * @param {string} content - The file content.
 * @returns {string} - The descriptive summary.
 */
function summarizeConfigFile(file, content) {
  const filename = path.basename(file).toLowerCase();

  if (filename === 'package.json') {
    try {
      const parsed = JSON.parse(content);
      const scripts = Object.keys(parsed.scripts || {}).join(', ') || 'none';
      const deps = Object.keys(parsed.dependencies || {}).length;
      const devDeps = Object.keys(parsed.devDependencies || {}).length;
      return `package.json: Node project config for "${parsed.name || 'unnamed'}". Defined scripts: [${scripts}]. Production dependencies: ${deps}, devDependencies: ${devDeps}.`;
    } catch (e) {
      return `package.json: Configuration present (corrupt or unparsable JSON).`;
    }
  }

  if (filename === 'requirements.txt') {
    const depsCount = content.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).length;
    return `requirements.txt: Python requirements list. Contains ${depsCount} package definitions.`;
  }

  if (filename === 'go.mod') {
    const firstLine = content.split(/\r?\n/)[0] || 'unknown module';
    return `go.mod: Go module configuration file. Module path: "${firstLine.trim()}".`;
  }

  if (filename === 'pom.xml') {
    const match = content.match(/<artifactId>([^<]+)<\/artifactId>/);
    const artifactId = match ? match[1] : 'unknown';
    return `pom.xml: Maven Project Object Model configuration file. ArtifactId: "${artifactId}".`;
  }

  if (filename === 'cargo.toml') {
    const match = content.match(/name\s*=\s*['"]([^'"]+)['"]/);
    const name = match ? match[1] : 'unknown';
    return `cargo.toml: Cargo project manifest. Crate name: "${name}".`;
  }

  if (filename === '.env.example') {
    const envVars = content.split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#') && l.includes('='))
      .map(l => l.split('=')[0].trim());
    return `.env.example: Blueprint for environment variables. Defines: [${envVars.slice(0, 8).join(', ')}${envVars.length > 8 ? '...' : ''}].`;
  }

  if (filename === 'docker-compose.yml' || filename === 'docker-compose.yaml') {
    const services = [];
    const lines = content.split(/\r?\n/);
    let inServices = false;
    for (const line of lines) {
      if (line.match(/^services:/)) {
        inServices = true;
        continue;
      }
      if (inServices && line.match(/^[a-zA-Z0-9_\-]+:/)) {
        inServices = false;
      }
      if (inServices) {
        const match = line.match(/^\s+([a-zA-Z0-9_\-]+):/);
        if (match) {
          services.push(match[1]);
        }
      }
    }
    return `docker-compose.yml: Orchestrates containers. Defines services: [${services.join(', ')}].`;
  }

  if (filename === 'tsconfig.json') {
    return `tsconfig.json: TypeScript compiler configuration.`;
  }

  return `${filename}: Configuration file.`;
}

/**
 * Reads a file, splits it into lines, restricts to maxLines, and truncates to fit exactly under maxCharsRemaining at a line boundary.
 * @param {string} filePath - Absolute path to the file.
 * @param {number} maxLines - Maximum number of lines to read.
 * @param {number} maxCharsRemaining - Maximum character budget remaining.
 * @returns {Promise<{content: string, linesCount: number, wasTruncated: boolean}>}
 */
async function readBoundedFile(filePath, maxLines, maxCharsRemaining) {
  const rawContent = await readFileSafely(filePath);
  if (rawContent === null) {
    return { content: '', linesCount: 0, wasTruncated: false };
  }

  const lines = rawContent.split(/\r?\n/);
  
  let targetLines = [];
  if (lines.length <= maxLines) {
    targetLines = lines;
  } else {
    const headCount = Math.ceil(maxLines / 2);
    const tailCount = Math.floor(maxLines / 2);
    const skipped = lines.length - maxLines;
    targetLines = [
      ...lines.slice(0, headCount),
      `\n... [TRUNCATED ${skipped} LINES] ...\n`,
      ...lines.slice(lines.length - tailCount)
    ];
  }

  let accumulatedContent = '';
  let linesCount = 0;
  let wasTruncated = false;

  for (let i = 0; i < targetLines.length; i++) {
    const line = targetLines[i];
    const suffix = i === 0 ? '' : '\n';
    const potentialAddition = suffix + line;

    if (accumulatedContent.length + potentialAddition.length > maxCharsRemaining) {
      wasTruncated = true;
      break;
    }

    accumulatedContent += potentialAddition;
    linesCount++;
  }

  return {
    content: accumulatedContent,
    linesCount,
    wasTruncated: wasTruncated || lines.length > maxLines
  };
}

/**
 * Extract imports and detect the stack. Separated so graph can be built before reading files.
 * @param {object} scanResult - The output object from scanDirectory.
 * @param {string} rootPath - Absolute path to the scanned project root.
 * @returns {Promise<{importMap: object[], detectedStack: object, packageJson: object, projectName: string}>}
 */
async function extractProjectImports(scanResult, rootPath) {
  const resolvedRoot = path.resolve(rootPath);
  const projectName = path.basename(resolvedRoot) || 'unnamed-project';

  // 1. Load config files to parse dependencies and module references
  let packageJson = null;
  const packageJsonContent = await readFileSafely(path.join(resolvedRoot, 'package.json'));
  if (packageJsonContent) {
    try {
      packageJson = JSON.parse(packageJsonContent);
    } catch (e) {}
  }

  const requirementsTxt = await readFileSafely(path.join(resolvedRoot, 'requirements.txt'));
  const pomXmlContent = await readFileSafely(path.join(resolvedRoot, 'pom.xml'));

  // Parse Go module name if go.mod exists
  let goModuleName = '';
  const goModItem = scanResult.folderStructure.find(item => path.basename(item.path).toLowerCase() === 'go.mod');
  if (goModItem) {
    const goModContent = await readFileSafely(path.join(resolvedRoot, goModItem.path));
    if (goModContent) {
      const match = goModContent.match(/^module\s+([^\s\r\n]+)/m);
      if (match) {
        goModuleName = match[1].trim();
      }
    }
  }

  // 2. Stack Detection
  const detectedStack = detectStack(packageJson, requirementsTxt, scanResult.folderStructure);
  if (pomXmlContent && pomXmlContent.includes('spring-boot')) {
    detectedStack.framework = 'Spring Boot';
  }

  // 3. Import Map Extraction & MCP Detection
  const importMap = [];
  const mcpFiles = [];
  for (const item of scanResult.folderStructure) {
    if (item.type === 'file') {
      const absolutePath = path.join(resolvedRoot, item.path);
      const content = await readFileSafely(absolutePath);
      if (content !== null) {
        const fileImports = extractLocalImports(content, item.path, detectedStack.language, goModuleName, projectName);
        
        if (/mcp|modelcontextprotocol|jsonrpc/i.test(content)) {
          mcpFiles.push(item.path);
        }

        if (fileImports.length > 0) {
          importMap.push({
            file: item.path,
            imports: fileImports
          });
        }
      }
    }
  }

  return { importMap, detectedStack, packageJson, projectName, mcpFiles };
}

/**
 * Ingest directory scanning metadata, read strategically ordered tier files using graph data.
 * @param {object} scanResult - The output object from scanDirectory.
 * @param {string} rootPath - Absolute path to the scanned project root.
 * @param {object} graph - The dependency graph.
 * @param {object} importData - Output from extractProjectImports.
 * @returns {Promise<object>}
 */
async function summarizeProject(scanResult, rootPath, graph, importData) {
  const resolvedRoot = path.resolve(rootPath);
  const { detectedStack, packageJson, projectName, importMap, mcpFiles } = importData;

  // 4. Smart File Selection (Stop at exactly 15,000 characters total across tierFiles content)
  const tierFiles = [];
  let totalChars = 0;
  const selectedPaths = new Set();

  const BUDGET_LIMIT = 15000;
  let cutTierNumber = null;

  /**
   * Safe helper to add a selected file into the tier list and enforce character budgeting.
   * @param {string} relativePath - The relative path of the target file.
   * @param {number} tierNumber - Current tier folder classification.
   * @param {number} maxLines - Line bound limit.
   */
  async function addTierFile(relativePath, tierNumber, maxLines) {
    if (selectedPaths.has(relativePath) || totalChars >= BUDGET_LIMIT) return;

    const absolutePath = path.join(resolvedRoot, relativePath);
    const budgetRemaining = BUDGET_LIMIT - totalChars;

    const boundedResult = await readBoundedFile(absolutePath, maxLines, budgetRemaining);
    if (!boundedResult.content) return;

    tierFiles.push({
      file: relativePath,
      tier: tierNumber,
      content: boundedResult.content,
      lines: boundedResult.linesCount
    });

    totalChars += boundedResult.content.length;
    selectedPaths.add(relativePath);

    if (boundedResult.wasTruncated || totalChars >= BUDGET_LIMIT) {
      cutTierNumber = tierNumber;
      totalChars = BUDGET_LIMIT; // lock at threshold
    }
  }

  // --- TIER 1: Config files (full content) ---
  const CONFIG_FILENAMES = new Set([
    'package.json', 'requirements.txt', 'go.mod', 'pom.xml', 'cargo.toml',
    '.env.example', 'docker-compose.yml', 'tsconfig.json'
  ]);

  const tier1Files = scanResult.folderStructure.filter(item => {
    return item.type === 'file' && CONFIG_FILENAMES.has(path.basename(item.path).toLowerCase());
  });

  for (const item of tier1Files) {
    await addTierFile(item.path, 1, 100); // 100 lines max for configs
  }

  // 1a. MCP / JSON-RPC files
  if (mcpFiles && mcpFiles.length > 0) {
    for (const mcpFile of mcpFiles) {
      await addTierFile(mcpFile, 1, 200); // 200 lines to capture protocol logic
    }
  }

  // 1b. Bin/Shebang scripts (Orchestrators)
  const binFiles = scanResult.folderStructure.filter(item => {
    const parts = item.path.replace(/\\/g, '/').split('/');
    const dirname = parts.length > 1 ? parts[0].toLowerCase() : '';
    return item.type === 'file' && (dirname === 'bin' || dirname === 'cmd' || dirname === 'scripts');
  });
  
  for (const item of binFiles) {
    await addTierFile(item.path, 1, 200);
  }

  // 1c. Largest file in src/ (Business Logic Core)
  const srcFiles = scanResult.folderStructure.filter(item => {
    const parts = item.path.replace(/\\/g, '/').split('/');
    return item.type === 'file' && parts.length > 1 && parts[0].toLowerCase() === 'src';
  });
  if (srcFiles.length > 0) {
    srcFiles.sort((a, b) => (b.size || 0) - (a.size || 0));
    await addTierFile(srcFiles[0].path, 1, 250); // 250 lines for the largest logic file
  }

  // --- TIER 2: Entry Points from Graph (up to 100 lines, max 3 files) ---
  // Entry points tell the AI what the app ACTUALLY does and how it's orchestrated.
  const entryPointsSet = new Set(graph.stats.entryPoints);
  const tier2Files = scanResult.folderStructure.filter(item => {
    const normalizedKey = item.path.replace(/\\/g, '/').replace(/\.[^.]+$/, '');
    return item.type === 'file' && entryPointsSet.has(normalizedKey);
  }).slice(0, 3); // Limit to 3 to save budget

  for (const item of tier2Files) {
    await addTierFile(item.path, 2, 100);
  }

  // --- TIER 3: Top Critical Files from Graph (up to 100 lines) ---
  // We prioritize entry points first, then highly imported shared utilities/models.
  const { getCriticalFiles } = require('./graph');
  const criticalKeys = new Set(getCriticalFiles(graph).slice(0, 10)); // Top 10 most imported

  const tier3Files = scanResult.folderStructure.filter(item => {
    const normalizedKey = item.path.replace(/\\/g, '/').replace(/\.[^.]+$/, '');
    return item.type === 'file' && criticalKeys.has(normalizedKey);
  });

  // Sort tier3Files so the highest blast radius comes first
  tier3Files.sort((a, b) => {
    const aKey = a.path.replace(/\\/g, '/').replace(/\.[^.]+$/, '');
    const bKey = b.path.replace(/\\/g, '/').replace(/\.[^.]+$/, '');
    const aCount = graph.nodes[aKey]?.importedBy.length || 0;
    const bCount = graph.nodes[bKey]?.importedBy.length || 0;
    return bCount - aCount;
  });

  for (const item of tier3Files) {
    await addTierFile(item.path, 3, 100); // Reduced to 100 lines to fit more files in budget
  }

  // --- TIER 4: Business Logic Fill (if budget allows) ---
  const TIER4_FOLDERS = ['services', 'lib', 'core', 'utils'];
  const tier4Files = scanResult.folderStructure.filter(item => {
    return item.type === 'file' && isInFolders(item.path, TIER4_FOLDERS);
  });

  for (const item of tier4Files) {
    await addTierFile(item.path, 4, 80);
  }

  // --- TIER 5: Top-Level Folder Fill (Horizontal Slice) ---
  const topLevelFolders = new Set();
  const folderRepresentatives = [];

  for (const item of scanResult.folderStructure) {
    if (item.type === 'file') {
      const parts = item.path.replace(/\\/g, '/').split('/');
      if (parts.length > 1) {
        const topFolder = parts[0];
        if (!topLevelFolders.has(topFolder)) {
          topLevelFolders.add(topFolder);
          folderRepresentatives.push(item);
        }
      }
    }
  }

  for (const item of folderRepresentatives) {
    await addTierFile(item.path, 5, 50); // Just a taste (50 lines) to show module structure
  }

  // 5. Compile Key File Summaries
  const keyFileSummaries = [];
  const processedSummaries = new Set();

  for (const item of scanResult.folderStructure) {
    if (item.type === 'file') {
      const filename = path.basename(item.path).toLowerCase();
      if (CONFIG_FILENAMES.has(filename) && !processedSummaries.has(item.path)) {

        const absolutePath = path.join(resolvedRoot, item.path);
        const content = await readFileSafely(absolutePath);
        if (content !== null) {
          keyFileSummaries.push({
            file: item.path,
            summary: summarizeConfigFile(item.path, content)
          });
          processedSummaries.add(item.path);
        }
      }
    }
  }

  // 6. Build fileExtensionMap: normalizedKey (no ext) → fullRelativePath (with ext)
  // Used by MCP server to display proper file paths with extensions in tool responses
  const fileExtensionMap = {};
  for (const item of scanResult.folderStructure) {
    if (item.type === 'file') {
      const ext = path.extname(item.path);
      if (ext) {
        const normalizedKey = item.path
          .replace(/\\/g, '/')
          .replace(/\.[^.]+$/, ''); // strip extension
        fileExtensionMap[normalizedKey] = item.path;
      }
    }
  }

  // Print cut diagnostics if any
  if (cutTierNumber !== null) {
    console.warn(`[kognit summarizer] Character limit of 15,000 reached and enforced mid-tier ${cutTierNumber}. Stopping scan.`);
  }

  return {
    projectName: packageJson?.name || projectName,
    detectedStack,
    importMap,
    tierFiles,
    keyFileSummaries,
    totalChars,
    fileExtensionMap
  };

}

module.exports = {
  extractProjectImports,
  summarizeProject
};
