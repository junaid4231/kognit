const path = require('path');
const fs = require('fs');
const cp = require('child_process');

/**
 * Sanitizes a title string into a lowercase hyphenated slug filename.
 * @param {string} title - The ADR title.
 * @returns {string} - Slugified title.
 */
function slugify(title) {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '') // remove special chars
    .replace(/\s+/g, '-')         // convert spaces to hyphens
    .replace(/-+/g, '-');         // remove duplicate hyphens
}

/**
 * Creates a new Architecture Decision Record (ADR) file and prepends it to DECISIONS.md.
 * @param {string} description - The user description of the decision.
 * @param {string} rootPath - Absolute path to the project root directory.
 * @param {object|string} provider - Provider name (string) or instantiated provider object.
 * @returns {Promise<object>} - Mapped ADR metadata result object.
 */
async function createDecision(description, rootPath, provider) {
  // 1. Resolve Provider instance
  let prov = provider;
  if (typeof prov === 'string') {
    if (prov === 'mock' && global.__mockProvider) {
      prov = global.__mockProvider;
    } else {
      const { loadProvider } = require('./providers');
      prov = loadProvider(prov);
    }
  }

  if (!prov || typeof prov.analyze !== 'function') {
    throw new Error('Valid AI provider is required to analyze decisions.');
  }

  // 2. Fetch Git Diff & Stat (with 3000 chars limit and safe fallback)
  let gitDiff = 'no git history';
  try {
    const stat = cp.execSync(`git -C "${rootPath}" diff HEAD~1 HEAD --stat`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    const diff = cp.execSync(`git -C "${rootPath}" diff HEAD~1 HEAD`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    
    gitDiff = `Changes Stats:\n${stat.trim()}\n\nFull Diff:\n${diff.trim()}`;
    if (gitDiff.length > 3000) {
      gitDiff = gitDiff.slice(0, 3000) + '\n\n... [diff truncated for size limit]';
    }
  } catch (err) {
    gitDiff = 'no git history';
  }

  // 3. Load memory.json Context
  const memoryJsonPath = path.join(rootPath, 'memory.json');
  let architectureContext = 'No current architecture context found. Run kognit analyze first.';
  if (fs.existsSync(memoryJsonPath)) {
    try {
      const memory = JSON.parse(fs.readFileSync(memoryJsonPath, 'utf8'));
      architectureContext = JSON.stringify({
        stack: memory.stack || {},
        analysis: memory.analysis || {},
        conventions: memory.conventions || [],
        topics: memory.topics ? Object.keys(memory.topics) : []
      }, null, 2);
    } catch (e) {
      // suppress read errors
    }
  }

  // 4. Request ADR completion from AI
  const systemPrompt = 'You are a technical writer creating Architecture Decision Records. Return ONLY valid JSON.';
  const userPrompt = `Create an ADR for this decision: ${description}

Recent code changes (git diff):
${gitDiff}

Current architecture context:
${architectureContext}

Return JSON:
{
  "title": "short imperative title",
  "status": "Accepted",
  "context": "what situation led to this decision",
  "decision": "what was decided and how it works",
  "consequences": {
    "positive": ["list of benefits"],
    "negative": ["list of tradeoffs"]
  },
  "affected_files": ["files changed by this decision"],
  "related_topics": ["topic names from memory.json"]
}`;

  const rawPayload = await prov.analyze(systemPrompt, userPrompt);
  const rawResponse = rawPayload.text;

  // Clean markdown backticks if returned
  let cleanText = rawResponse.trim();
  if (cleanText.startsWith('```')) {
    cleanText = cleanText.replace(/^```(?:json)?\n?/i, '');
    cleanText = cleanText.replace(/\n?```$/i, '');
  }
  cleanText = cleanText.trim();

  let parsedJson;
  try {
    parsedJson = JSON.parse(cleanText);
  } catch (error) {
    throw new Error(`Failed to parse ADR JSON from AI. Error: ${error.message}.\nRaw response was:\n${rawResponse}`);
  }

  // 5. Generate ADR number (Scan existing files inside docs/decisions/)
  const decisionsDir = path.join(rootPath, 'docs', 'decisions');
  if (!fs.existsSync(decisionsDir)) {
    fs.mkdirSync(decisionsDir, { recursive: true });
  }

  const files = fs.readdirSync(decisionsDir);
  const existingCount = files.filter(f => f.endsWith('.md')).length;
  const nextNumber = String(existingCount + 1).padStart(4, '0');

  // 6. Write ADR file
  const adrSlug = slugify(parsedJson.title || 'untitled-decision');
  const adrFilename = `${nextNumber}-${adrSlug}.md`;
  const adrFullPath = path.join(decisionsDir, adrFilename);

  const today = new Date().toISOString().split('T')[0];
  const positiveList = (parsedJson.consequences?.positive || []).map(item => `- ${item}`).join('\n');
  const negativeList = (parsedJson.consequences?.negative || []).map(item => `- ${item}`).join('\n');
  const affectedFilesList = (parsedJson.affected_files || []).map(item => `- \`${item}\``).join('\n');

  const adrMarkdown = `# ADR-${nextNumber}: ${parsedJson.title}

**Status:** ${parsedJson.status || 'Accepted'}  
**Date:** ${today}  
**Decided by:** kognit analyze  

## Context
${parsedJson.context}

## Decision
${parsedJson.decision}

## Consequences
### Positive
${positiveList}

### Negative  
${negativeList}

## Affected Files
${affectedFilesList}

---
*Generated by kognit*
`;

  fs.writeFileSync(adrFullPath, adrMarkdown, 'utf8');

  // 7. Prepend entry row to DECISIONS.md
  const decisionsMdPath = path.join(rootPath, 'DECISIONS.md');
  const newRow = `| ${nextNumber} | ${parsedJson.title} | ${today} | ${parsedJson.status || 'Accepted'} |`;

  if (!fs.existsSync(decisionsMdPath)) {
    const headerContent = `# Architecture Decisions\n\n| ADR | Title | Date | Status |\n|-----|-------|------|--------|\n${newRow}\n`;
    fs.writeFileSync(decisionsMdPath, headerContent, 'utf8');
  } else {
    const existing = fs.readFileSync(decisionsMdPath, 'utf8');
    const divider = '|-----|-------|------|--------|';
    const divIdx = existing.indexOf(divider);
    if (divIdx !== -1) {
      const insertPos = divIdx + divider.length;
      const before = existing.slice(0, insertPos);
      const after = existing.slice(insertPos);

      let updated = before;
      if (!before.endsWith('\n')) {
        updated += '\n';
      }
      updated += newRow + '\n';
      if (after.startsWith('\n')) {
        updated += after.slice(1);
      } else {
        updated += after;
      }
      fs.writeFileSync(decisionsMdPath, updated, 'utf8');
    } else {
      const fallbackContent = `# Architecture Decisions\n\n| ADR | Title | Date | Status |\n|-----|-------|------|--------|\n${newRow}\n\n` + existing;
      fs.writeFileSync(decisionsMdPath, fallbackContent, 'utf8');
    }
  }

  return {
    number: nextNumber,
    adrPath: `docs/decisions/${adrFilename}`,
    title: parsedJson.title,
    status: parsedJson.status || 'Accepted',
    context: parsedJson.context,
    decision: parsedJson.decision,
    affectedFiles: parsedJson.affected_files || [],
    consequences: parsedJson.consequences || { positive: [], negative: [] }
  };
}

module.exports = {
  createDecision
};
