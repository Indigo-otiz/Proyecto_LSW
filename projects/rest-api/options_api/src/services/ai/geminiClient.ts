import { getGeminiApiKey, getGeminiModel, getGeminiTimeoutMs } from '../../config/envLoader.js';

export class GeminiClientError extends Error {
  readonly status?: number;
  readonly isRateLimit: boolean;
  readonly isTimeout: boolean;

  constructor(message: string, options?: { status?: number; isRateLimit?: boolean; isTimeout?: boolean; cause?: unknown }) {
    super(message, { cause: options?.cause });
    this.name = 'GeminiClientError';
    if (options?.status !== undefined) {
      this.status = options.status;
    }
    this.isRateLimit = options?.isRateLimit ?? (options?.status === 429);
    this.isTimeout = options?.isTimeout ?? false;
  }
}

export interface GeminiClientOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  maxRetries?: number;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

export interface GeminiGenerationOptions {
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  systemInstruction?: string;
}

export interface GeminiGenerationResult {
  text: string;
  model: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export class GeminiClient {
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: GeminiClientOptions = {}) {
    this.apiKey = options.apiKey ?? getGeminiApiKey();
    this.model = options.model ?? getGeminiModel() ?? 'gemini-2.5-flash';
    this.timeoutMs = options.timeoutMs ?? getGeminiTimeoutMs();
    this.maxRetries = options.maxRetries ?? 2;
    this.baseUrl = options.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta';
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  public getModel(): string {
    return this.model;
  }

  /**
   * Ejecuta generateContent en la API oficial de Google Gemini con timeout y reintentos.
   */
  public async generateContent(
    prompt: string,
    options: GeminiGenerationOptions = {}
  ): Promise<GeminiGenerationResult> {
    if (!this.isConfigured()) {
      throw new GeminiClientError('GEMINI_API_KEY no está configurada en las variables de entorno.', {
        status: 401,
      });
    }

    const endpoint = `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`;

    const requestBody: Record<string, unknown> = {
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: options.temperature ?? 0.2,
        topP: options.topP ?? 0.9,
        maxOutputTokens: options.maxOutputTokens ?? 8192,
      },
    };

    if (options.systemInstruction) {
      requestBody.systemInstruction = {
        parts: [{ text: options.systemInstruction }],
      };
    }

    let lastError: Error | undefined;
    let delayMs = 300;
    const globalDeadline = Date.now() + this.timeoutMs;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const remainingMs = globalDeadline - Date.now();
      if (remainingMs <= 50) {
        throw new GeminiClientError(`Tiempo de espera global agotado (${this.timeoutMs}ms) contactando con Gemini API.`, {
          isTimeout: true,
        });
      }

      try {
        return await this.callApi(endpoint, requestBody, remainingMs);
      } catch (err: unknown) {
        const error = err instanceof GeminiClientError ? err : new GeminiClientError(
          err instanceof Error ? err.message : String(err),
          { cause: err }
        );
        lastError = error;

        // No reintentar ante errores de autenticación 401/403 o error 400
        if (error.status === 400 || error.status === 401 || error.status === 403) {
          throw error;
        }

        // Ante HTTP 429 (cuota o rate limit), fallar de inmediato hacia el fallback D05 sin reintentos
        if (error.isRateLimit) {
          throw error;
        }

        // Si ya es timeout global, no reintentar
        if (error.isTimeout) {
          throw error;
        }

        if (attempt === this.maxRetries) {
          break;
        }

        // Verificar si queda tiempo para la pausa de reintento
        if (globalDeadline - Date.now() <= delayMs) {
          throw lastError;
        }

        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs *= 2;
      }
    }

    throw lastError ?? new GeminiClientError('Error desconocido al llamar a Gemini.');
  }

  private async callApi(
    endpoint: string,
    body: Record<string, unknown>,
    attemptTimeoutMs: number
  ): Promise<GeminiGenerationResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);

    try {
      const response = await this.fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey as string,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const responseText = await response.text().catch(() => '');
        let errorMessage = `HTTP ${response.status}: ${response.statusText}`;
        try {
          const parsed = JSON.parse(responseText);
          if (parsed.error?.message) {
            errorMessage = parsed.error.message;
          }
        } catch {
          if (responseText.trim().length > 0) {
            errorMessage += ` - ${responseText.slice(0, 200)}`;
          }
        }

        throw new GeminiClientError(errorMessage, {
          status: response.status,
          isRateLimit: response.status === 429,
        });
      }

      const data = (await response.json()) as any;
      const candidate = data.candidates?.[0];
      const part = candidate?.content?.parts?.[0];
      const text = typeof part?.text === 'string' ? part.text.trim() : '';

      if (!text) {
        const finishReason = candidate?.finishReason ?? 'EMPTY_RESPONSE';
        throw new GeminiClientError(`Respuesta vacía o bloqueada por seguridad de Gemini (${finishReason}).`, {
          status: 200,
        });
      }

      return {
        text,
        model: this.model,
        usageMetadata: data.usageMetadata,
      };
    } catch (err: unknown) {
      if (err instanceof GeminiClientError) {
        throw err;
      }

      if (err instanceof Error && (err.name === 'AbortError' || err.message.includes('aborted'))) {
        throw new GeminiClientError(`Timeout tras ${attemptTimeoutMs}ms contactando con Gemini API.`, {
          isTimeout: true,
          cause: err,
        });
      }

      throw new GeminiClientError(err instanceof Error ? err.message : String(err), {
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
