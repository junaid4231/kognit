const BaseProvider = require('./base');

class GroqProvider extends BaseProvider {
  async analyze(systemPrompt, userPrompt, options = {}) {
    const apiKey = options.apiKey || process.env.KOGNIT_API_KEY;
    if (!apiKey) {
      throw new Error(
        'No API key found for Groq.\n' +
        '  Get a free key at: https://console.groq.com/keys\n' +
        '  Then run: export KOGNIT_API_KEY=your_key_here\n' +
        '  Or pass inline: npx kognit-cli analyze --key gsk_...'
      );
    }

    const endpoint = 'https://api.groq.com/openai/v1/chat/completions';
    const payload = {
      model: 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      max_tokens: 4096,
      temperature: 0.3,
      response_format: { type: 'json_object' }
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 30000);

    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error('Groq API call timed out after 30 seconds.');
      }
      throw new Error(`Failed to contact Groq API: ${error.message}`);
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('Invalid Groq API key. Verify your key at https://console.groq.com/keys');
      } else if (response.status === 429) {
        throw new Error('Groq rate limit hit. Wait 60 seconds and retry, or upgrade at https://console.groq.com');
      } else if (response.status >= 500) {
        throw new Error('Groq server error (5xx). Check https://status.groq.com and retry.');
      } else {
        let errText = '';
        try {
          errText = await response.text();
        } catch (e) {
          errText = response.statusText;
        }
        throw new Error(`Groq API returned error status ${response.status}: ${errText}`);
      }
    }

    let responseData;
    try {
      responseData = await response.json();
    } catch (err) {
      throw new Error(`Failed to parse response body as JSON: ${err.message}`);
    }

    const contentText = responseData.choices?.[0]?.message?.content;
    if (!contentText) {
      throw new Error(`Invalid or empty response structure from Groq API: ${JSON.stringify(responseData)}`);
    }

    // Estimate tokens used (typically ~1 token ≈ 4 characters)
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

module.exports = new GroqProvider();
