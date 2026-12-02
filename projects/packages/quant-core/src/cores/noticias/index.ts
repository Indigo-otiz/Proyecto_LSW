export { noticiasPlugin } from './plugin.js';
export { evaluateNoticias, NOTICIAS_VERSION } from './evaluator.js';
export { NoticiasInputError, parseNoticiasInput, parseCalendarDate, utcDateOf, sourceKindOf } from './input.js';
export type {
  NoticiasInput, NewsArticle, SourceStatus, EarningsSnapshot, EarningsDate, SourceKind,
} from './input.js';
export {
  canonicalUrl, normalizeText, dedupeKey, unifyArticles, unifyEligibleArticles, SOURCE_PRIORITY,
} from './unify.js';
export {
  NOTICIAS_LEXICON_VERSION, POSITIVE_TERMS, NEGATIVE_TERMS, NEUTRAL_TERMS, NEGATORS, CLAUSE_RULES, matchTerms, tokenize,
  splitClauses, stem, joinContractions,
} from './lexicon.js';
export { scoreArticle, recencyWeight, aggregateSentiment, normalizeSentiment } from './sentiment.js';
export { assessEarnings, EARNINGS_WARNING_DAYS } from './earnings.js';
export type { EarningsAssessment, EarningsClassification } from './earnings.js';
export {
  decide, completeness, NOTICIAS_POLICY, SENTIMENT_PASS_THRESHOLD, CC_ASSIGNMENT_WARNING_THRESHOLD, CSP_ASSIGNMENT_WARNING_THRESHOLD,
} from './policy.js';
export type { PolicyDecision, PolicyRule } from './policy.js';
