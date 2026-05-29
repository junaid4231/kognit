const BaseProvider = require('./base');

class GeminiProvider extends BaseProvider {
  async analyze(systemPrompt, userPrompt, options = {}) {
    const apiKey = options.apiKey || process.env.KOGNIT_API_KEY;
    if (!apiKey) {
      throw new Error(
        'No API key found for Gemini.\n' +
        '  Get a free key at: https://aistudio.google.com/app/apikey\n' +
        '  Then run: export KOGNIT_API_KEY=your_key_here\n' +
        '  Or pass inline: npx kognit-cli analyze --provider gemini --key AIza...'
      );
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`;
    const payload = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: `${systemPrompt}\n\nHere is the codebase data:\n${userPrompt}` }
          ]
        }
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        maxOutputTokens: 4096,
        temperature: 0.3
      }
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
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error('Gemini API call timed out after 30 seconds.');
      }
      throw new Error(`Failed to contact Gemini API: ${error.message}`);
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      if (response.status === 400) {
        throw new Error('Gemini API bad request (400). Your API key may be invalid. Check https://aistudio.google.com/app/apikey');
      } else if (response.status === 429) {
        throw new Error('Gemini rate limit hit. Wait and retry, or check your quota at https://aistudio.google.com');
      } else if (response.status >= 500) {
        throw new Error('Gemini server error (5xx). Check https://status.cloud.google.com and retry.');
      }
      let errText = '';
      try {
        errText = await response.text();
      } catch (e) {
        errText = response.statusText;
      }
      throw new Error(`Gemini API returned error status ${response.status}: ${errText}`);
    }

    let responseData;
    try {
      responseData = await response.json();
    } catch (err) {
      throw new Error(`Failed to parse response body as JSON: ${err.message}`);
    }

    const contentText = responseData.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!contentText) {
      throw new Error(`Invalid or empty response structure from Gemini API: ${JSON.stringify(responseData)}`);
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

module.exports = new GeminiProvider();
