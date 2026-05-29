const BaseProvider = require('./base');

class ClaudeProvider extends BaseProvider {
  async analyze(systemPrompt, userPrompt, options = {}) {
    const apiKey = options.apiKey || process.env.KOGNIT_API_KEY;
    if (!apiKey) {
      throw new Error(
        'No API key found for Claude.\n' +
        '  Get a key at: https://console.anthropic.com/settings/keys\n' +
        '  Then run: export KOGNIT_API_KEY=your_key_here\n' +
        '  Or pass inline: npx kognit-cli analyze --provider claude --key sk-ant-...'
      );
    }

    const endpoint = 'https://api.anthropic.com/v1/messages';
    const payload = {
      model: 'claude-sonnet-4-20250514',
      max_tokens: 4096,
      system: systemPrompt,
      messages: [
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.3
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 45000); // 45 seconds timeout

    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error('Claude API call timed out after 45 seconds.');
      }
      throw new Error(`Failed to contact Claude API: ${error.message}`);
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Invalid Claude API key. Verify your key at https://console.anthropic.com/settings/keys');
      } else if (response.status === 429) {
        throw new Error('Claude rate limit hit. Wait and retry, or check your usage at https://console.anthropic.com');
      } else if (response.status >= 500) {
        throw new Error('Claude server error (5xx). Check https://status.anthropic.com and retry.');
      }
      let errText = '';
      try {
        errText = await response.text();
      } catch (e) {
        errText = response.statusText;
      }
      throw new Error(`Claude API returned error status ${response.status}: ${errText}`);
    }

    let responseData;
    try {
      responseData = await response.json();
    } catch (err) {
      throw new Error(`Failed to parse response body as JSON: ${err.message}`);
    }

    const contentText = responseData.content?.[0]?.text;
    if (!contentText) {
      throw new Error(`Invalid or empty response structure from Claude API: ${JSON.stringify(responseData)}`);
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
    const apiKey = process.env.KOGNIT_API_KEY;
    if (!apiKey) {
      return { available: false, reason: 'KOGNIT_API_KEY environment variable is not defined.' };
    }
    return { available: true, reason: 'API key is configured.' };
  }
}

module.exports = new ClaudeProvider();
