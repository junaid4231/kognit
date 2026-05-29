const path = require('path');
const fs = require('fs');
const os = require('os');

/**
 * Parses known CLI flag overrides.
 * @returns {object} - Mapped CLI overrides.
 */
function parseCliArgs() {
  const args = process.argv.slice(2);
  const flags = {};

  const providerIdx = args.indexOf('--provider');
  if (providerIdx !== -1 && args[providerIdx + 1]) {
    flags.provider = args[providerIdx + 1];
  }

  const portIdx = args.indexOf('--port');
  if (portIdx !== -1 && args[portIdx + 1]) {
    flags.port = parseInt(args[portIdx + 1], 10);
  }

  const keyIdx = args.indexOf('--key');
  if (keyIdx !== -1 && args[keyIdx + 1]) {
    flags.apiKey = args[keyIdx + 1];
  }

  const modelIdx = args.indexOf('--model');
  if (modelIdx !== -1 && args[modelIdx + 1]) {
    flags.model = args[modelIdx + 1];
  }

  return flags;
}

/**
 * Hierarchically loads config settings, merging flags, configs, env, and defaults.
 * @param {string} [projectDir=process.cwd()] - Current project folder.
 * @returns {object} - Merged config options object.
 */
function loadConfig(projectDir = process.cwd()) {
  const defaults = {
    provider: 'groq',
    port: 3847,
    model: 'llama3.2'
  };

  // 1. Global config (~/.kognit/config.json)
  const home = os.homedir();
  const globalDir = path.join(home, '.kognit');
  const globalConfigPath = path.join(globalDir, 'config.json');
  let globalConfig = {};

  try {
    if (!fs.existsSync(globalDir)) {
      fs.mkdirSync(globalDir, { recursive: true });
    }
    if (!fs.existsSync(globalConfigPath)) {
      const globalDefaults = {
        provider: 'groq',
        apiKey: '',
        defaultPort: 3847
      };
      fs.writeFileSync(globalConfigPath, JSON.stringify(globalDefaults, null, 2), 'utf8');
      globalConfig = globalDefaults;
    } else {
      const raw = fs.readFileSync(globalConfigPath, 'utf8');
      globalConfig = JSON.parse(raw);
    }
  } catch (e) {
    // suppress read/write errors on permission constraints
  }

  const mappedGlobal = {};
  if (globalConfig.provider) mappedGlobal.provider = globalConfig.provider;
  if (globalConfig.apiKey) mappedGlobal.apiKey = globalConfig.apiKey;
  if (globalConfig.defaultPort) mappedGlobal.port = globalConfig.defaultPort;

  // 2. Project config (.kognit.json in rootPath)
  const projectConfigPath = path.join(projectDir, '.kognit.json');
  let projectConfig = {};
  if (fs.existsSync(projectConfigPath)) {
    try {
      const raw = fs.readFileSync(projectConfigPath, 'utf8');
      projectConfig = JSON.parse(raw);
    } catch (e) {}
  }

  // 3. Environment Variables
  const envConfig = {};
  if (process.env.KOGNIT_PROVIDER) envConfig.provider = process.env.KOGNIT_PROVIDER;
  if (process.env.KOGNIT_API_KEY) envConfig.apiKey = process.env.KOGNIT_API_KEY;

  // 4. CLI flags override
  const cliFlags = parseCliArgs();

  // Merge priority hierarchy: Defaults < Global < Env < Project < CLI
  const merged = {
    ...defaults,
    ...mappedGlobal,
    ...envConfig,
    ...projectConfig,
    ...cliFlags
  };

  // Correctly enforce apiKey resolution based on priority hierarchy
  if (cliFlags.apiKey) merged.apiKey = cliFlags.apiKey;
  else if (projectConfig.apiKey) merged.apiKey = projectConfig.apiKey;
  else if (envConfig.apiKey) merged.apiKey = envConfig.apiKey;
  else if (mappedGlobal.apiKey) merged.apiKey = mappedGlobal.apiKey;

  return merged;
}

module.exports = {
  loadConfig
};
