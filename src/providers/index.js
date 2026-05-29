const path = require('path');

/**
 * Resolves the dynamically requested LLM API provider module.
 * @param {string} name - 'groq' | 'claude' | 'gemini' | 'ollama'.
 * @returns {object} - The instantiated provider instance.
 */
function loadProvider(name) {
  const normalized = (name || 'groq').toLowerCase();
  
  if (normalized === 'groq') {
    return require('./groq');
  } else if (normalized === 'claude') {
    return require('./claude');
  } else if (normalized === 'gemini') {
    return require('./gemini');
  } else if (normalized === 'ollama') {
    return require('./ollama');
  } else {
    throw new Error(`Unknown provider: ${name}. Available: groq, claude, gemini, ollama`);
  }
}

module.exports = {
  loadProvider
};
