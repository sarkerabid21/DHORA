import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { ENV } from '../../config/env';
import {
  detectPromptInjection,
  GroundedReasoningOutput,
  GroundedReasoningOutputSchema,
  sanitizeTextField,
  validateImagePayload,
  VisionAttributes,
} from '../../validators/beforeYouBuy.validator';
import {
  visionExtractorService,
  VisionLLMClient,
  TokenUsage,
  RawLLMResponse,
} from './visionExtractor.service';
import {
  wardrobeRetrieverService,
  WardrobeRetrievalResult,
} from './wardrobeRetriever.service';
import {
  guardrailVerifierService,
  DUPLICATE_SIMILARITY_THRESHOLD,
} from './guardrailVerifier.service';
import {
  BeforeYouBuyOutcome,
  BeforeYouBuyObservabilityRecord,
  recordObservabilityLog,
} from '../../models/beforeYouBuyLog.model';

export class PromptInjectionError extends Error {
  public readonly code = 'PROMPT_INJECTION_DETECTED';
  public readonly statusCode = 400;
  public readonly matchedPattern?: string;

  constructor(message: string, matchedPattern?: string) {
    super(message);
    this.name = 'PromptInjectionError';
    this.matchedPattern = matchedPattern;
  }
}

export class InputValidationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code = 'INVALID_INPUT', statusCode = 400) {
    super(message);
    this.name = 'InputValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ReasoningLLMClient {
  generateGroundedReasoning(params: {
    prompt: string;
    temperature: number;
  }): Promise<RawLLMResponse>;
}

class GeminiReasoningLLMClient implements ReasoningLLMClient {
  private ai: GoogleGenAI | null = null;
  private readonly candidateModels = [
    'gemini-3-flash-preview',
    'gemini-flash-latest',
    'gemini-2.5-flash',
  ];

  constructor() {
    if (
      process.env.NODE_ENV !== 'test' &&
      ENV.GEMINI_API_KEY &&
      ENV.GEMINI_API_KEY !== 'dummy_key_for_dev_mode'
    ) {
      try {
        this.ai = new GoogleGenAI({ apiKey: ENV.GEMINI_API_KEY });
      } catch (err) {
        console.warn('[BeforeYouBuy Reasoning Init Warning]:', err);
      }
    }
  }

  public isAvailable(): boolean {
    return this.ai !== null;
  }

  public async generateGroundedReasoning(params: {
    prompt: string;
    temperature: number;
  }): Promise<RawLLMResponse> {
    if (!this.ai) {
      throw new Error('Gemini Reasoning client is not initialized.');
    }

    let lastError: any = null;
    for (const model of this.candidateModels) {
      try {
        const response = await this.ai.models.generateContent({
          model,
          contents: [{ text: params.prompt }],
          config: {
            temperature: params.temperature,
            responseMimeType: 'application/json',
          },
        });

        if (response && response.text) {
          const usageMeta = response.usageMetadata;
          return {
            text: response.text,
            model,
            usage: {
              prompt_tokens: usageMeta?.promptTokenCount || 0,
              completion_tokens: usageMeta?.candidatesTokenCount || 0,
              total_tokens: usageMeta?.totalTokenCount || 0,
            },
          };
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[ReasoningLLM Model ${model} Warning]:`, err?.message || err);
      }
    }

    throw lastError || new Error('All Gemini Reasoning models failed.');
  }
}

export interface EvaluateBeforeYouBuyInput {
  userId: string;
  productName?: string;
  description?: string;
  productUrl?: string;
  imageBase64?: string;
  imageUrl?: string;
  image?: string;
  category?: string;
  primaryColor?: string;
  price?: number | string;
}

export interface EvaluateBeforeYouBuyDependencies {
  visionClient?: VisionLLMClient;
  reasoningClient?: ReasoningLLMClient;
  wardrobeItemsOverride?: any[];
  persistLogToDb?: boolean;
  silentConsole?: boolean;
}

export interface EvaluateBeforeYouBuyResponse {
  requestId: string;
  productName: string;
  productUrl: string;
  imageUrl: string;
  category: string;
  primaryColor: string;
  estimatedPrice?: number;
  compatibilityScore: number;
  recommendationBadge: BeforeYouBuyOutcome;
  verdict: 'BUY' | 'CONSIDER_ALTERNATIVE' | 'SKIP_DUPLICATE' | 'NEED_MORE_INFO';
  newCombinationsCount: number;
  similarItemNames: string[];
  matchedItemIds: string[];
  hallucinatedIdsCaught: string[];
  aiValuableComment: string;
  stylingRationale: string;
  compatibleItemsSample: {
    id: string;
    name: string;
    category: string;
    imageUrl: string;
  }[];
  groundedOutfits: {
    title: string;
    occasion: string;
    item_ids: string[];
    rationale: string;
  }[];
  visionAttributes: VisionAttributes;
  telemetry: BeforeYouBuyObservabilityRecord;
}

export class BeforeYouBuyEngineService {
  private readonly defaultReasoningClient = new GeminiReasoningLLMClient();

  private buildReasoningPrompt(params: {
    candidateName: string;
    vision: VisionAttributes;
    retrieval: WardrobeRetrievalResult;
    isRetry?: boolean;
    previousError?: string;
  }): string {
    const retrievedCounterparts = params.retrieval.compatibleCounterparts.map((c) => ({
      item_id: c.item.item_id,
      name: c.item.name,
      category: c.item.category,
      subcategory: c.item.subcategory,
      color: c.item.primaryColor,
      pattern: c.item.pattern,
      formality: c.item.formality,
      seasonality: c.item.seasonality,
    }));

    const retrievedDuplicates = params.retrieval.duplicateCandidates.map((d) => ({
      item_id: d.item.item_id,
      name: d.item.name,
      category: d.item.category,
      color: d.item.primaryColor,
      embedding_similarity: d.similarityScore,
    }));

    const retryClause = params.isRetry
      ? `\nRETRY CORRECTION: Previous output failed Zod validation (${params.previousError}). Return STRICT JSON only.\n`
      : '';

    return `You are DHORA's Grounded Wardrobe Stylist RAG Engine.
${retryClause}
CRITICAL ANTI-HALLUCINATION RULE:
You may ONLY reference "item_id" values that appear verbatim in the RETRIEVED_WARDROBE_CONTEXT below. Never invent IDs.

CANDIDATE ITEM TO EVALUATE:
- label: ${JSON.stringify(params.candidateName)}
- vision_attributes: ${JSON.stringify(params.vision)}

RETRIEVED_WARDROBE_CONTEXT (from user's verified MongoDB closet):
- compatible_counterparts: ${JSON.stringify(retrievedCounterparts, null, 2)}
- potential_duplicates (cosine similarity): ${JSON.stringify(retrievedDuplicates, null, 2)}

TASK:
Return strict JSON with:
{
  "matched_item_ids": string[], // exact item_id values from compatible_counterparts that genuinely pair with this item
  "similar_item_ids": string[], // exact item_id values from potential_duplicates if highly similar
  "outfits": [
    {
      "title": string,
      "occasion": string,
      "item_ids": string[], // exact item_ids used in this outfit
      "rationale": string
    }
  ],
  "ai_valuable_comment": string, // 2 concise sentences in friendly Banglish/English referencing real item names
  "styling_rationale": string
}

Return JSON only.`;
  }

  private buildDeterministicReasoningFallback(params: {
    candidateName: string;
    vision: VisionAttributes;
    retrieval: WardrobeRetrievalResult;
  }): GroundedReasoningOutput {
    const counterparts = params.retrieval.compatibleCounterparts;
    const duplicates = params.retrieval.duplicateCandidates.filter(
      (d) => d.similarityScore >= DUPLICATE_SIMILARITY_THRESHOLD
    );

    const matchedIds = counterparts.slice(0, 6).map((c) => c.item.item_id);
    const similarIds = duplicates.map((d) => d.item.item_id);

    const outfits: GroundedReasoningOutput['outfits'] = [];
    const primaryMatches = counterparts.filter((c) =>
      ['BOTTOMS', 'TOPS', 'TRADITIONAL', 'DRESSES'].includes(c.item.category)
    );
    const secondaryMatches = counterparts.filter((c) =>
      ['OUTERWEAR', 'FOOTWEAR', 'ACCESSORIES'].includes(c.item.category)
    );

    // Build grounded outfit combinations strictly from retrieved item_ids
    for (let i = 0; i < Math.min(primaryMatches.length, 3); i++) {
      const base = primaryMatches[i].item;
      const accessory = secondaryMatches[i % Math.max(1, secondaryMatches.length)]?.item;
      const itemIds = accessory ? [base.item_id, accessory.item_id] : [base.item_id];

      outfits.push({
        title: `${params.candidateName} + ${base.name}`,
        occasion:
          params.vision.formality === 'FORMAL'
            ? 'Office & Formal'
            : params.vision.formality === 'FESTIVE'
            ? 'Festive & Gathering'
            : 'Smart Daily Casual',
        item_ids: itemIds,
        rationale: `Pairs cleanly with your ${base.name}${
          accessory ? ` and ${accessory.name}` : ''
        } (${primaryMatches[i].compatibilityReason}).`,
      });
    }

    if (outfits.length === 0 && counterparts.length > 0) {
      outfits.push({
        title: `${params.candidateName} + ${counterparts[0].item.name}`,
        occasion: 'Casual Styling',
        item_ids: [counterparts[0].item.item_id],
        rationale: `Matches your existing ${counterparts[0].item.name}.`,
      });
    }

    const aiComment =
      duplicates.length > 0
        ? `Apnar closet-e already "${duplicates[0].item.name}" ache! Notun kore duplicate na kine missing kono complementary piece kinle closet aro rich hobe.`
        : outfits.length >= 2
        ? `Darun choice! Eita apnar closet-er ${counterparts
            .slice(0, 2)
            .map((c) => c.item.name)
            .join(' ar ')}-er shathe khub shundor match korbe ebong ${outfits.length}+ notun outfit toiri korbe.`
        : `Item-ti valo, tobe apnar current closet-e eitar shathe match korar moto kapor kom ache.`;

    return {
      matched_item_ids: matchedIds,
      similar_item_ids: similarIds,
      outfits,
      ai_valuable_comment: aiComment,
      styling_rationale: `Grounded evaluation across ${params.retrieval.allUserItems.length} wardrobe items.`,
    };
  }

  private async runGroundedReasoning(
    params: {
      candidateName: string;
      vision: VisionAttributes;
      retrieval: WardrobeRetrievalResult;
    },
    customClient?: ReasoningLLMClient
  ): Promise<{ output: GroundedReasoningOutput; retries: number; fallbackUsed: boolean; tokens: TokenUsage }> {
    const client =
      customClient ||
      (this.defaultReasoningClient.isAvailable() ? this.defaultReasoningClient : null);

    const tokens: TokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

    if (!client) {
      return {
        output: this.buildDeterministicReasoningFallback(params),
        retries: 0,
        fallbackUsed: true,
        tokens,
      };
    }

    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const prompt = this.buildReasoningPrompt({
          ...params,
          isRetry: attempt > 0,
          previousError: lastError,
        });

        const raw = await client.generateGroundedReasoning({
          prompt,
          temperature: 0.15,
        });

        tokens.prompt_tokens += raw.usage.prompt_tokens;
        tokens.completion_tokens += raw.usage.completion_tokens;
        tokens.total_tokens += raw.usage.total_tokens;

        const cleaned = raw.text.replace(/```json/gi, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        const validated = GroundedReasoningOutputSchema.parse(parsed);

        return {
          output: validated,
          retries: attempt,
          fallbackUsed: false,
          tokens,
        };
      } catch (err: any) {
        lastError = err?.message || 'Malformed JSON or schema error';
      }
    }

    return {
      output: this.buildDeterministicReasoningFallback(params),
      retries: 1,
      fallbackUsed: true,
      tokens,
    };
  }

  public async evaluate(
    input: EvaluateBeforeYouBuyInput,
    deps: EvaluateBeforeYouBuyDependencies = {}
  ): Promise<EvaluateBeforeYouBuyResponse> {
    const startedAt = Date.now();
    const requestId = `req_byb_${crypto.randomUUID().slice(0, 12)}`;

    // Step 1: Prompt Injection Guard + Image Format/Size Validation
    const textFieldsToCheck = [
      input.productName,
      input.description,
      input.productUrl,
      input.category,
      input.primaryColor,
    ];

    for (const field of textFieldsToCheck) {
      const inj = detectPromptInjection(field);
      if (inj.detected) {
        const latencyMs = Date.now() - startedAt;
        await recordObservabilityLog(
          {
            request_id: requestId,
            user_id: input.userId,
            latency_ms: latencyMs,
            tokens_used: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            verdict: 'BLOCKED_PROMPT_INJECTION',
            hallucinated_ids_caught: [],
            similarity_max: 0,
            retrieved_items_count: 0,
            valid_matches_count: 0,
            llm_retries: 0,
            fallback_used: false,
            timestamp: new Date().toISOString(),
          },
          { persistToDb: deps.persistLogToDb, silentConsole: deps.silentConsole }
        );

        throw new PromptInjectionError(
          'Unsafe prompt-injection pattern detected in input and blocked by DHORA security guardrail.',
          inj.matchedPattern
        );
      }
    }

    const rawImage = input.imageBase64 || input.imageUrl || input.image;
    const imgCheck = validateImagePayload(rawImage);
    if (!imgCheck.valid || !imgCheck.normalizedSource) {
      throw new InputValidationError(
        imgCheck.error || 'Invalid image payload.',
        imgCheck.code || 'INVALID_IMAGE',
        imgCheck.code === 'FILE_TOO_LARGE' ? 413 : 400
      );
    }

    const cleanProductName = sanitizeTextField(input.productName);
    const cleanProductUrl = sanitizeTextField(input.productUrl);

    // Step 2: Vision Attribute Extraction (Temp 0.1 + Zod + 1 Retry)
    const visionResult = await visionExtractorService.extract(
      {
        imageSource: imgCheck.normalizedSource,
        mimeType: imgCheck.mimeType,
        productName: cleanProductName,
        category: input.category,
        primaryColor: input.primaryColor,
        description: input.description,
      },
      deps.visionClient
    );

    const vision = visionResult.attributes;
    const resolvedName = cleanProductName || vision.detected_label;

    // Short-circuit if non-clothing or blurry before spending retrieval/reasoning tokens
    if (!vision.is_clothing_item || vision.image_clarity === 'blurry') {
      const emptyRetrieval: WardrobeRetrievalResult = {
        allUserItems: [],
        validIdSet: new Set(),
        duplicateCandidates: [],
        compatibleCounterparts: [],
        highestSimilarity: 0,
      };
      const verified = guardrailVerifierService.verify({
        vision,
        retrieval: emptyRetrieval,
        llmOutput: {
          matched_item_ids: [],
          similar_item_ids: [],
          outfits: [],
          ai_valuable_comment:
            'Chobi-ti porishkar kapor hishebe detect hoyni. Dayakore ekta porishkar kapor-er chobi din.',
          styling_rationale: 'Image failed clothing/clarity gate.',
        },
      });

      const telemetry: BeforeYouBuyObservabilityRecord = {
        request_id: requestId,
        user_id: input.userId,
        latency_ms: Date.now() - startedAt,
        tokens_used: visionResult.tokensUsed,
        verdict: verified.recommendationBadge,
        hallucinated_ids_caught: [],
        similarity_max: 0,
        retrieved_items_count: 0,
        valid_matches_count: 0,
        llm_retries: visionResult.retriesUsed,
        fallback_used: visionResult.fallbackUsed,
        timestamp: new Date().toISOString(),
      };

      await recordObservabilityLog(telemetry, {
        persistToDb: deps.persistLogToDb,
        silentConsole: deps.silentConsole,
      });

      return {
        requestId,
        productName: resolvedName,
        productUrl: cleanProductUrl,
        imageUrl: imgCheck.normalizedSource,
        category: vision.category,
        primaryColor: vision.primary_color,
        estimatedPrice: input.price ? Number(input.price) : undefined,
        compatibilityScore: verified.compatibilityScore,
        recommendationBadge: verified.recommendationBadge,
        verdict: verified.verdictCode,
        newCombinationsCount: 0,
        similarItemNames: [],
        matchedItemIds: [],
        hallucinatedIdsCaught: [],
        aiValuableComment: verified.aiValuableComment,
        stylingRationale: verified.stylingRationale,
        compatibleItemsSample: [],
        groundedOutfits: [],
        visionAttributes: vision,
        telemetry,
      };
    }

    // Step 3: Mini-RAG Wardrobe Retrieval (MongoDB/Storage + Hybrid Filtering + Vector Cosine Similarity)
    const retrieval = await wardrobeRetrieverService.retrieveGroundedContext({
      userId: input.userId,
      candidate: vision,
      candidateTitle: resolvedName,
      injectedItems: deps.wardrobeItemsOverride,
    });

    // Short-circuit if user's wardrobe is empty
    if (retrieval.allUserItems.length === 0) {
      const verified = guardrailVerifierService.verify({
        vision,
        retrieval,
        llmOutput: {
          matched_item_ids: [],
          similar_item_ids: [],
          outfits: [],
          ai_valuable_comment:
            'Apnar digital wardrobe ekhono khali! Prothome Wardrobe-e ontoto ২-ti kapor add korun, tahole AI apnar closet-er shathe match check korte parbe.',
          styling_rationale: 'Empty wardrobe: cannot compute grounded wardrobe compatibility.',
        },
      });

      const telemetry: BeforeYouBuyObservabilityRecord = {
        request_id: requestId,
        user_id: input.userId,
        latency_ms: Date.now() - startedAt,
        tokens_used: visionResult.tokensUsed,
        verdict: verified.recommendationBadge,
        hallucinated_ids_caught: [],
        similarity_max: 0,
        retrieved_items_count: 0,
        valid_matches_count: 0,
        llm_retries: visionResult.retriesUsed,
        fallback_used: visionResult.fallbackUsed,
        timestamp: new Date().toISOString(),
      };

      await recordObservabilityLog(telemetry, {
        persistToDb: deps.persistLogToDb,
        silentConsole: deps.silentConsole,
      });

      return {
        requestId,
        productName: resolvedName,
        productUrl: cleanProductUrl,
        imageUrl: imgCheck.normalizedSource,
        category: vision.category,
        primaryColor: vision.primary_color,
        estimatedPrice: input.price ? Number(input.price) : undefined,
        compatibilityScore: verified.compatibilityScore,
        recommendationBadge: verified.recommendationBadge,
        verdict: verified.verdictCode,
        newCombinationsCount: 0,
        similarItemNames: [],
        matchedItemIds: [],
        hallucinatedIdsCaught: [],
        aiValuableComment: verified.aiValuableComment,
        stylingRationale: verified.stylingRationale,
        compatibleItemsSample: [],
        groundedOutfits: [],
        visionAttributes: vision,
        telemetry,
      };
    }

    // Step 4: Grounded Outfit Reasoning
    const reasoningResult = await this.runGroundedReasoning(
      {
        candidateName: resolvedName,
        vision,
        retrieval,
      },
      deps.reasoningClient
    );

    // Step 5: Anti-Hallucination Guardrail Verification + Deterministic Verdict Rules
    const verified = guardrailVerifierService.verify({
      vision,
      retrieval,
      llmOutput: reasoningResult.output,
    });

    const itemById = new Map(retrieval.allUserItems.map((i) => [i.item_id, i]));
    const similarItemNames = verified.verifiedSimilarIds
      .map((id) => itemById.get(id)?.name)
      .filter((name): name is string => Boolean(name));

    const compatibleItemsSample = verified.verifiedMatchedIds
      .slice(0, 4)
      .map((id) => itemById.get(id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .map((item) => ({
        id: item.item_id,
        name: item.name,
        category: item.category,
        imageUrl: item.imageUrl,
      }));

    const combinedTokens: TokenUsage = {
      prompt_tokens: visionResult.tokensUsed.prompt_tokens + reasoningResult.tokens.prompt_tokens,
      completion_tokens:
        visionResult.tokensUsed.completion_tokens + reasoningResult.tokens.completion_tokens,
      total_tokens: visionResult.tokensUsed.total_tokens + reasoningResult.tokens.total_tokens,
    };

    const telemetry: BeforeYouBuyObservabilityRecord = {
      request_id: requestId,
      user_id: input.userId,
      latency_ms: Date.now() - startedAt,
      tokens_used: combinedTokens,
      verdict: verified.recommendationBadge,
      hallucinated_ids_caught: verified.hallucinatedIdsCaught,
      similarity_max: retrieval.highestSimilarity,
      retrieved_items_count:
        retrieval.compatibleCounterparts.length + retrieval.duplicateCandidates.length,
      valid_matches_count: verified.verifiedMatchedIds.length,
      llm_retries: visionResult.retriesUsed + reasoningResult.retries,
      fallback_used: visionResult.fallbackUsed || reasoningResult.fallbackUsed,
      timestamp: new Date().toISOString(),
    };

    await recordObservabilityLog(telemetry, {
      persistToDb: deps.persistLogToDb,
      silentConsole: deps.silentConsole,
    });

    return {
      requestId,
      productName: resolvedName,
      productUrl: cleanProductUrl,
      imageUrl: imgCheck.normalizedSource,
      category: vision.category,
      primaryColor: vision.primary_color,
      estimatedPrice: input.price ? Number(input.price) : undefined,
      compatibilityScore: verified.compatibilityScore,
      recommendationBadge: verified.recommendationBadge,
      verdict: verified.verdictCode,
      newCombinationsCount: Math.max(
        verified.verifiedOutfits.length,
        verified.verifiedMatchedIds.length
      ),
      similarItemNames,
      matchedItemIds: verified.verifiedMatchedIds,
      hallucinatedIdsCaught: verified.hallucinatedIdsCaught,
      aiValuableComment: verified.aiValuableComment,
      stylingRationale: verified.stylingRationale,
      compatibleItemsSample,
      groundedOutfits: verified.verifiedOutfits,
      visionAttributes: vision,
      telemetry,
    };
  }
}

export const beforeYouBuyEngine = new BeforeYouBuyEngineService();
