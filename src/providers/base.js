/**
 * Base interface contract all AI API provider modules must implement.
 */
class BaseProvider {
  /**
   * Performs codebase context analysis using the LLM.
   * @param {string} systemPrompt - Architectural instructions.
   * @param {string} userPrompt - Codebase structural metadata.
   * @param {object} [options={}] - Request configuration options.
   * @returns {Promise<{text: string, tokensUsed: number}>} - The text result and estimated token usage.
   */
  async analyze(systemPrompt, userPrompt, options = {}) {
    throw new Error('Method "analyze" must be implemented.');
  }

  /**
   * Checks if the provider is fully configured and reachable.
   * @returns {Promise<{available: boolean, reason: string}>} - Availability state.
   */
  async isAvailable() {
    throw new Error('Method "isAvailable" must be implemented.');
  }
}

module.exports = BaseProvider;
