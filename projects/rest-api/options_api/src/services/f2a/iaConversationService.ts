import type {
  IaConversationRequest,
  IaConversationResponse,
} from '@sixseven/contracts';
import { GeminiClient, GeminiClientError } from '../ai/geminiClient.js';
import { buildConversationContext } from './iaContextBuilder.js';
import { scrubSensitiveData } from './iaCoreService.js';

export const CONVERSATION_DISCLAIMER =
  'Las respuestas conversacionales son de carácter orientativo y explicativo; no modifican la evaluación cuantitativa oficial ni constituyen asesoramiento financiero.';

const DEFAULT_SUGGESTED_QUESTIONS = [
  '¿Por qué emitiste este veredicto?',
  '¿Cuáles son los principales riesgos?',
  '¿Qué cores influyeron más?',
  '¿Qué condiciones de mercado deberían cambiar?',
];

export async function askIaConversation(params: {
  request: IaConversationRequest;
  geminiClient?: GeminiClient | undefined;
}): Promise<IaConversationResponse> {
  const { request, geminiClient } = params;
  const client = geminiClient ?? new GeminiClient();

  const contextText = buildConversationContext(request);

  // W-18: Acotar historial a los últimos 10 mensajes y truncar contenido a máx 2000 chars por mensaje (W-19)
  const trimmedHistory = request.history.slice(-10);
  const historyText = trimmedHistory.length > 0
    ? trimmedHistory
        .map((m) => {
          const roleTag = m.role === 'user' ? 'USUARIO' : 'ASISTENTE';
          const safeContent = scrubSensitiveData(m.content.slice(0, 2000));
          return `${roleTag}: ${safeContent}`;
        })
        .join('\n')
    : 'No hay mensajes previos en esta sesión.';

  // W-23: Separar instrucciones de sistema de las entradas de usuario
  const systemInstruction = [
    `Eres el asistente financiero conversacional de SIXSEVEN V2 para la estrategia ${request.strategy} en el ticker ${request.symbol}.`,
    'Tu función es responder preguntas del usuario orientándolo sobre los factores técnicos, cuantitativos y riesgos observados en los cores analíticos autorizados.',
    'Reglas estrictas:',
    '- Basa tus respuestas exclusivamente en el contexto analítico estructurado provisto.',
    '- Sé conciso, profesional y didáctico.',
    '- Jamás alucines o inventes datos no provistos en el contexto.',
    '- Tus respuestas son puramente explicativas y nunca alteran la confluencia cuantitativa oficial.',
  ].join('\n');

  const safeQuestion = scrubSensitiveData(request.question.trim().slice(0, 1000));

  const userPrompt = `${contextText}

HISTORIAL DE LA CONVERSACIÓN:
${historyText}

NUEVA PREGUNTA DEL USUARIO:
${safeQuestion}

Por favor responde directamente a la pregunta con base en el contexto analítico estructurado y la estrategia evaluada (${request.strategy}).`;

  try {
    const rawResult = await client.generateContent(userPrompt, {
      systemInstruction,
      temperature: 0.3,
      maxOutputTokens: 1200,
    });

    const rawText = typeof rawResult === 'string'
      ? rawResult
      : (rawResult && typeof rawResult === 'object' && 'text' in rawResult && typeof rawResult.text === 'string')
        ? rawResult.text
        : '';
    const trimmed = rawText.trim();
    const isEmpty = !trimmed;
    // W-19: Truncar respuesta a máx 2000 caracteres para asegurar que futuras preguntas no excedan el presupuesto
    const cleanAnswer = (trimmed || 'No se obtuvo una respuesta válida del servicio de inteligencia artificial.').slice(0, 2000);

    return {
      answer: cleanAnswer,
      suggestedQuestions: DEFAULT_SUGGESTED_QUESTIONS,
      tokensUsed: typeof rawResult === 'object' && rawResult !== null && 'usageMetadata' in rawResult
        ? rawResult.usageMetadata?.totalTokenCount
        : undefined,
      disclaimer: CONVERSATION_DISCLAIMER,
      status: isEmpty ? 'DEGRADED' : 'SUCCESS',
      ...(isEmpty ? { errorCode: 'LLM_EMPTY_RESPONSE' } : {}),
    };
  } catch (error: unknown) {
    // W-21: Comprobar isRateLimit y isTimeout además de status HTTP
    const isRateLimited = error instanceof GeminiClientError && (error.status === 429 || error.isRateLimit);
    const isTimeout = error instanceof GeminiClientError && (error.status === 504 || error.isTimeout);

    let fallbackMsg = 'El asistente de inteligencia artificial no está disponible temporalmente.';
    let errorCode: string | undefined = 'LLM_ERROR';
    let status: 'DEGRADED' | 'ERROR' = 'DEGRADED';

    if (isRateLimited) {
      fallbackMsg = 'El servicio de Gemini ha alcanzado temporalmente el límite de tasa (Rate Limit). Por favor espere unos segundos antes de realizar otra pregunta.';
      errorCode = 'LLM_RATE_LIMITED';
    } else if (isTimeout) {
      fallbackMsg = 'La consulta a Gemini superó el tiempo límite global de 8 segundos. Por favor intente con una pregunta más específica.';
      errorCode = 'LLM_TIMEOUT';
    } else if (error instanceof Error) {
      fallbackMsg = `No fue posible consultar al asistente de IA en este momento: ${error.message}`;
      status = 'ERROR';
    }

    return {
      answer: fallbackMsg,
      suggestedQuestions: DEFAULT_SUGGESTED_QUESTIONS,
      disclaimer: CONVERSATION_DISCLAIMER,
      status,
      errorCode,
    };
  }
}
