import React, { useState, useRef, useEffect } from 'react';
import type {
  AnalyticalCoreId,
  CoreResultDTO,
  CoreStrategy,
  IaConversationMessage,
} from '@sixseven/contracts';
import { api } from '../../services/api';
import { Button } from '../../components/Button';

export interface IaConversationPanelProps {
  symbol: string;
  strategy: CoreStrategy;
  underlyingPrice?: number;
  contract?: {
    strike: number;
    expiration: string;
    type: 'CALL' | 'PUT';
  };
  activeCoreIds?: readonly AnalyticalCoreId[];
  coreWeights?: Record<string, number>;
  coreResults: readonly CoreResultDTO[];
  iaResult?: CoreResultDTO;
  confluenceScore?: number;
  isStale?: boolean;
}

const DEFAULT_SUGGESTIONS = [
  '¿Por qué emitiste este veredicto?',
  '¿Cuáles son los principales riesgos?',
  '¿Qué cores influyeron más?',
  '¿Qué condiciones deberían cambiar?',
];

export const IaConversationPanel: React.FC<IaConversationPanelProps> = ({
  symbol,
  strategy,
  underlyingPrice,
  contract,
  activeCoreIds,
  coreWeights,
  coreResults,
  iaResult,
  confluenceScore,
  isStale = false,
}) => {
  const [messages, setMessages] = useState<IaConversationMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>(DEFAULT_SUGGESTIONS);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  // C-09: Identidad compuesta de evaluación para invalidación y reinicio
  const contractKey = contract ? `${contract.type}-${contract.strike}-${contract.expiration}` : 'no-contract';
  const activeCoresKey = (activeCoreIds ?? []).slice().sort().join(',');
  const weightsKey = coreWeights
    ? Object.entries(coreWeights).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}:${v}`).join(',')
    : '';
  const asOfKey = iaResult?.asOf ?? coreResults[0]?.asOf ?? '';
  const timeframeKey = iaResult?.timeframe ?? '1Day';
  const resultsFingerprint = coreResults
    .slice()
    .sort((a, b) => a.coreId.localeCompare(b.coreId))
    .map((r) => `${r.coreId}:${r.score.toFixed(4)}:${r.confidence.toFixed(2)}:${r.evaluatedAt}`)
    .join(';');
  const iaEvaluatedAtKey = iaResult?.evaluatedAt ?? '';
  const evaluationIdentity = `${symbol.toUpperCase()}|${strategy}|${contractKey}|${activeCoresKey}|${weightsKey}|${asOfKey}|${timeframeKey}|${resultsFingerprint}|${iaEvaluatedAtKey}`;

  const currentIdentityRef = useRef(evaluationIdentity);

  // Reiniciar la conversación si cambia cualquier dimensión de la evaluación (C-09)
  useEffect(() => {
    if (currentIdentityRef.current !== evaluationIdentity) {
      currentIdentityRef.current = evaluationIdentity;
      abortControllerRef.current?.abort();
      requestSeqRef.current += 1;
      setMessages([]);
      setInput('');
      setError(null);
      setSuggestions(DEFAULT_SUGGESTIONS);
      setLoading(false);
    }
  }, [evaluationIdentity]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [messages, loading]);

  const sendQuestion = async (questionText: string) => {
    const q = questionText.trim();
    if (!q || loading) return;

    abortControllerRef.current?.abort();
    const ac = new AbortController();
    abortControllerRef.current = ac;
    const mySeq = ++requestSeqRef.current;

    setError(null);
    const updatedHistory: IaConversationMessage[] = [
      ...messages,
      { role: 'user', content: q },
    ];
    setMessages(updatedHistory);
    setInput('');
    setLoading(true);

    try {
      // C-11: Respetar rigurosamente activeCoreIds cuando es un arreglo vacío []
      const activeIds = activeCoreIds !== undefined
        ? Array.from(activeCoreIds)
        : (['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO'] as AnalyticalCoreId[]);

      const response = await api.askIaConversation({
        symbol: symbol.toUpperCase(),
        strategy,
        timeframe: iaResult?.timeframe ?? '1Day',
        asOf: iaResult?.asOf ?? new Date().toISOString(),
        ...(underlyingPrice !== undefined ? { underlyingPrice } : {}),
        ...(contract ? { contract } : {}),
        activeCoreIds: activeIds,
        ...(coreWeights ? { coreWeights } : {}),
        coreResults: coreResults.filter((r) => r.coreId !== 'IA'),
        ...((iaResult && !isStale) ? { iaResult } : {}),
        ...(confluenceScore !== undefined ? { confluenceScore } : {}),
        history: messages.slice(-10),
        question: q,
      }, { signal: ac.signal });

      if (mySeq !== requestSeqRef.current) return;

      if (response.status === 'ERROR') {
        setError(response.errorCode ? `[${response.errorCode}] ${response.answer}` : response.answer);
        return;
      }

      const content = response.status === 'DEGRADED' && response.errorCode
        ? `[Aviso: ${response.errorCode}] ${response.answer}`
        : response.answer;

      setMessages([
        ...updatedHistory,
        { role: 'model', content },
      ]);
      if (response.suggestedQuestions && response.suggestedQuestions.length > 0) {
        setSuggestions(response.suggestedQuestions);
      }
    } catch (err: unknown) {
      if (mySeq !== requestSeqRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      if (mySeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendQuestion(input);
    }
  };

  const handleRestart = () => {
    abortControllerRef.current?.abort();
    requestSeqRef.current += 1;
    setMessages([]);
    setInput('');
    setError(null);
    setSuggestions(DEFAULT_SUGGESTIONS);
    setLoading(false);
  };

  return (
    <div
      className="mt-3 rounded border border-ss-brand/40 bg-ss-raised/30 p-2.5 text-xs space-y-2.5"
      data-testid="ia-conversation-panel"
      aria-label="Asistente de análisis de IA"
    >
      <div className="flex items-center justify-between gap-2 border-b border-ss-border pb-1.5">
        <span className="font-semibold text-ss-brand flex items-center gap-1.5">
          <span className="inline-block w-2 h-2 rounded-full bg-ss-brand animate-pulse" />
          Asistente de análisis (Gemini)
        </span>
        <button
          type="button"
          onClick={handleRestart}
          className="text-[11px] text-ss-muted hover:text-ss-text hover:underline focus:outline-none"
          title="Reiniciar conversación"
        >
          Reiniciar
        </button>
      </div>

      {/* C-12: Banner informativo si la síntesis de IA está neutralizada/desactualizada */}
      {isStale && (
        <div
          className="rounded border border-amber-500/50 bg-amber-500/10 p-2 text-[11px] text-amber-600 dark:text-amber-400"
          data-testid="conversation-stale-banner"
        >
          Aviso: La síntesis analítica de IA mostrada corresponde a una configuración previa y difiere de los cores o ponderaciones actuales. Las respuestas conversacionales responderán sobre los datos vigentes.
        </div>
      )}

      <p className="text-[11px] text-ss-muted">
        Puedes consultar las razones de mi evaluación, las señales detectadas y los riesgos asociados.
      </p>

      {/* Sugerencias de preguntas */}
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {suggestions.map((sug, idx) => (
            <button
              key={idx}
              type="button"
              disabled={loading}
              onClick={() => void sendQuestion(sug)}
              className="rounded-full border border-ss-border bg-ss-bg px-2.5 py-1 text-[10px] text-ss-text hover:border-ss-brand hover:text-ss-brand transition-colors disabled:opacity-50"
            >
              {sug}
            </button>
          ))}
        </div>
      )}

      {/* Historial de mensajes */}
      {messages.length > 0 && (
        <div
          className="max-h-56 overflow-y-auto space-y-2 rounded border border-ss-border bg-ss-bg p-2 text-[11px]"
          data-testid="ia-messages-container"
        >
          {messages.map((msg, i) => (
            <div
              key={i}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[85%] rounded px-2.5 py-1.5 leading-relaxed break-words ${
                  msg.role === 'user'
                    ? 'bg-ss-brand text-white font-medium'
                    : 'bg-ss-raised text-ss-text border border-ss-border'
                }`}
                data-testid={`ia-msg-${msg.role}`}
              >
                {msg.content}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex items-center gap-1.5 text-ss-muted text-[10px] italic">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-ss-brand animate-bounce" />
              Gemini está analizando la consulta...
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
      )}

      {error && (
        <p role="alert" className="text-[11px] text-ss-error">
          {error}
        </p>
      )}

      {/* Formulario de entrada */}
      <div className="flex items-center gap-2 pt-1">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          maxLength={1000}
          placeholder="Escribe una pregunta personalizada..."
          aria-label="Pregunta para el Asistente de IA"
          disabled={loading}
          className="flex-1 rounded border border-ss-border bg-ss-bg px-2.5 py-1.5 text-xs text-ss-text placeholder:text-ss-subtle focus:border-ss-brand focus:outline-none"
        />
        <Button
          size="sm"
          onClick={() => void sendQuestion(input)}
          disabled={loading || !input.trim()}
          isLoading={loading}
        >
          Enviar
        </Button>
      </div>

      <p className="text-[10px] text-ss-subtle italic border-t border-ss-border pt-1">
        Las respuestas conversacionales no modifican la evaluación oficial.
      </p>
    </div>
  );
};
