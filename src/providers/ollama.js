const BaseProvider = require('./base');

class OllamaProvider extends BaseProvider {
  async analyze(systemPrompt, userPrompt, options = {}) {
    const endpoint = 'http://localhost:11434/api/generate';
    const model = options.model || 'llama3.2';
    const payload = {
      model,
      prompt: `${systemPrompt}\n\nHere is the codebase data:\n${userPrompt}`,
      stream: false,
      format: 'json'
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 45000);

    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error('Ollama call timed out after 45 seconds.');
      }
      throw new Error(`Failed to contact local Ollama: ${error.message}. Is Ollama running?`);
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      let errText = '';
      try {
        errText = await response.text();
      } catch (e) {
        errText = response.statusText;
      }
      throw new Error(`Ollama returned error status ${response.status}: ${errText}`);
    }

    let responseData;
    try {
      responseData = await response.json();
    } catch (err) {
      throw new Error(`Failed to parse response body as JSON: ${err.message}`);
    }

    const contentText = responseData.response;
    if (!contentText) {
      throw new Error(`Invalid or empty response structure from Ollama: ${JSON.stringify(responseData)}`);
    }

    // Estimate tokens
    const promptLen = systemPrompt.length + userPrompt.length;
    const responseLen = contentText.length;
    const tokensUsed = Math.round((promptLen + responseLen) / 4);

    return {
      text: contentText,
      tokensUsed
    };
  }

  async isAvailable() {
    const endpoint = 'http://localhost:11434/api/tags';
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 2000);

    try {
      const res = await fetch(endpoint, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (res.ok) {
        return { available: true, reason: 'Ollama local server is running.' };
      }
    } catch (e) {
      // failed to connect or timed out
    } finally {
      clearTimeout(timeoutId);
    }

    return {
      available: false,
      reason: 'Ollama is not running. Start it with: ollama serve\nThen pull a model: ollama pull llama3.2'
    };
  }
}

module.exports = new OllamaProvider();
