const fs = require('fs');
const path = require('path');

// Folder names to skip completely during recursion
const IGNORED_FOLDERS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '__pycache__',
  'venv',
  '.venv',
  '.pytest_cache'
]);

// Lowercase file extensions to skip
const IGNORED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.svg',
  '.ico',
  '.lock',
  '.log',
  '.gif',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.map'
]);

// Important files to detect anywhere in the tree (checked case-insensitively)
const IMPORTANT_FILENAMES = new Set([
  'package.json',
  'requirements.txt',
  'readme.md',
  '.env.example',
  'tsconfig.json',
  'next.config.js',
  'manage.py',
  'app.py',
  'main.py',
  'dockerfile',
  'composer.json',
  'go.mod',
  'pom.xml',
  'cargo.toml',
  'gemfile',
  'vite.config.js',
  'vite.config.ts',
  'webpack.config.js',
  '.gitignore'
]);

/**
 * Parses a .kognitignore file into a list of compiled pattern matchers.
 * Supports: blank lines (skip), comments (#), directory globs (dir/),
 * wildcard extensions (*.ext), and literal relative paths.
 *
 * @param {string} content - Raw text content of .kognitignore.
 * @returns {Array<{test: function(string): boolean, raw: string}>} - Compiled matchers.
 */
function parseKognitIgnore(content) {
  const matchers = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();

    // Skip empty lines and comments
    if (!line || line.startsWith('#')) continue;

    const isNegation = line.startsWith('!');
    const pattern = isNegation ? line.slice(1).trim() : line;

    let testFn;

    if (pattern.endsWith('/')) {
      // Directory pattern: matches any path segment named exactly this
      const dirName = pattern.slice(0, -1).toLowerCase();
      testFn = (normalizedPath) => {
        return normalizedPath.split('/').some(segment => segment.toLowerCase() === dirName);
      };
    } else if (pattern.startsWith('*.')) {
      // Wildcard extension: *.log, *.generated.js
      const ext = pattern.slice(1).toLowerCase(); // e.g. ".log"
      testFn = (normalizedPath) => normalizedPath.toLowerCase().endsWith(ext);
    } else if (pattern.includes('*')) {
      // General glob: convert * to a safe regex fragment
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&') // escape regex metacharacters except *
        .replace(/\*/g, '[^/]*');               // * matches within a path segment
      const re = new RegExp(`(^|/)${escaped}($|/)`, 'i');
      testFn = (normalizedPath) => re.test(normalizedPath);
    } else {
      // Literal path: exact prefix match (strip leading /)
      const normalized = pattern.replace(/^\/+/, '').toLowerCase();
      testFn = (normalizedPath) => {
        const lp = normalizedPath.toLowerCase();
        return lp === normalized || lp.startsWith(normalized + '/');
      };
    }

    matchers.push({ test: testFn, negation: isNegation, raw: pattern });
  }

  return matchers;
}

/**
 * Evaluates a normalized relative path against a list of compiled .kognitignore matchers.
 * The last matching rule wins (gitignore semantics): a negation (!pattern) un-ignores.
 *
 * @param {string} normalizedPath - Forward-slash relative path from project root.
 * @param {Array} matchers - Compiled matchers from parseKognitIgnore.
 * @returns {boolean} - True if the path should be ignored.
 */
function isIgnoredByKognitIgnore(normalizedPath, matchers) {
  let ignored = false;
  for (const matcher of matchers) {
    if (matcher.test(normalizedPath)) {
      ignored = !matcher.negation;
    }
  }
  return ignored;
}

/**
 * Scan a directory recursively and return its structure and metadata.
 * Respects .kognitignore in the project root (gitignore semantics, last rule wins).
 *
 * @param {string} dirPath - The directory path to scan (defaults to cwd).
 * @returns {Promise<{folderStructure: Array, fileCount: number, detectedFiles: string[]}>}
 */
async function scanDirectory(dirPath = process.cwd()) {
  const resolvedRootDir = path.resolve(dirPath);

  // Verify directory existence and type
  const stats = await fs.promises.stat(resolvedRootDir);
  if (!stats.isDirectory()) {
    throw new Error(`Path is not a directory: ${dirPath}`);
  }

  // Load and parse .kognitignore from project root (if present)
  let kognitIgnoreMatchers = [];
  const kognitIgnorePath = path.join(resolvedRootDir, '.kognitignore');
  try {
    const content = await fs.promises.readFile(kognitIgnorePath, 'utf8');
    kognitIgnoreMatchers = parseKognitIgnore(content);
  } catch (e) {
    // No .kognitignore — that's fine, continue without filtering
  }

  const folderStructure = [];
  let fileCount = 0;
  const detectedFiles = [];

  // Recursive walker function
  async function walk(currentDir) {
    const entries = await fs.promises.readdir(currentDir, { withFileTypes: true });

    // Sort entries for consistent, deterministic output (directories first, then alphabetically)
    entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      const entryName = entry.name;
      const absolutePath = path.join(currentDir, entryName);
      const relativePath = path.relative(resolvedRootDir, absolutePath);
      const normalizedPath = relativePath.split(path.sep).join('/');
      const depth = normalizedPath.split('/').length;

      // Check .kognitignore before anything else
      if (kognitIgnoreMatchers.length > 0 && isIgnoredByKognitIgnore(normalizedPath, kognitIgnoreMatchers)) {
        continue;
      }

      if (entry.isDirectory()) {
        // Skip hardcoded ignored folders
        if (IGNORED_FOLDERS.has(entryName)) {
          continue;
        }

        // Add folder to structure
        folderStructure.push({
          path: normalizedPath,
          type: 'folder',
          depth
        });

        // Recurse into directory
        await walk(absolutePath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const ext = path.extname(entryName).toLowerCase();

        // Skip ignored extensions
        if (IGNORED_EXTENSIONS.has(ext)) {
          continue;
        }

        // Get file size
        const stat = await fs.promises.stat(absolutePath);
        const size = stat.size;

        // Add file to structure and count
        folderStructure.push({
          path: normalizedPath,
          type: 'file',
          depth,
          size
        });
        fileCount++;

        // Detect important files
        const lowerName = entryName.toLowerCase();
        const isImportantFilename = IMPORTANT_FILENAMES.has(lowerName);

        // Check for specific subpath e.g. prisma/schema.prisma
        const isPrismaSchema = normalizedPath.endsWith('prisma/schema.prisma');

        if (isImportantFilename || isPrismaSchema) {
          detectedFiles.push(normalizedPath);
        }
      }
    }
  }

  await walk(resolvedRootDir);

  // Return the results
  return {
    folderStructure,
    fileCount,
    detectedFiles
  };
}

module.exports = {
  scanDirectory,
  // Exported for unit testing
  parseKognitIgnore,
  isIgnoredByKognitIgnore
};
