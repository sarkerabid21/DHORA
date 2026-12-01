import { GroundedReasoningOutput, VisionAttributes } from '../../validators/beforeYouBuy.validator';
import { BeforeYouBuyOutcome } from '../../models/beforeYouBuyLog.model';
import { WardrobeRetrievalResult } from './wardrobeRetriever.service';

export interface VerifiedOutfitProposal {
  title: string;
  occasion: string;
  item_ids: string[];
  rationale: string;
}

export interface GuardrailVerificationResult {
  recommendationBadge: BeforeYouBuyOutcome;
  verdictCode: 'BUY' | 'CONSIDER_ALTERNATIVE' | 'SKIP_DUPLICATE' | 'NEED_MORE_INFO';
  compatibilityScore: number;
  verifiedMatchedIds: string[];
  verifiedSimilarIds: string[];
  verifiedOutfits: VerifiedOutfitProposal[];
  hallucinatedIdsCaught: string[];
  aiValuableComment: string;
  stylingRationale: string;
}

export const DUPLICATE_SIMILARITY_THRESHOLD = 0.85;

export class GuardrailVerifierService {
  /**
   * Step 5 Anti-Hallucination Guardrail:
   * Strips any item ID returned by the LLM that does not exist in the user's ground-truth MongoDB/Wardrobe Set,
   * and applies strict deterministic verdict rules after sanitization.
   */
  public verify(params: {
    vision: VisionAttributes;
    retrieval: WardrobeRetrievalResult;
    llmOutput: GroundedReasoningOutput;
  }): GuardrailVerificationResult {
    const { vision, retrieval, llmOutput } = params;
    const validIds = retrieval.validIdSet;
    const caughtSet = new Set<string>();

    const filterIds = (ids: string[] | undefined): string[] => {
      if (!Array.isArray(ids)) return [];
      const kept: string[] = [];
      for (const rawId of ids) {
        const cleanId = String(rawId || '').trim();
        if (!cleanId) continue;
        if (validIds.has(cleanId)) {
          if (!kept.includes(cleanId)) kept.push(cleanId);
        } else {
          caughtSet.add(cleanId);
        }
      }
      return kept;
    };

    const verifiedMatchedIds = filterIds(llmOutput.matched_item_ids);
    const verifiedSimilarIds = filterIds(llmOutput.similar_item_ids);

    const verifiedOutfits: VerifiedOutfitProposal[] = [];
    for (const outfit of llmOutput.outfits || []) {
      const safeItemIds = filterIds(outfit.item_ids);
      if (safeItemIds.length > 0) {
        verifiedOutfits.push({
          title: outfit.title,
          occasion: outfit.occasion || 'Daily Styling',
          item_ids: safeItemIds,
          rationale: outfit.rationale,
        });
        // Ensure outfit-referenced valid IDs are also reflected in verifiedMatchedIds
        for (const id of safeItemIds) {
          if (!verifiedMatchedIds.includes(id)) {
            verifiedMatchedIds.push(id);
          }
        }
      }
    }

    // Also include deterministic duplicates above threshold in verifiedSimilarIds
    const deterministicDuplicates = retrieval.duplicateCandidates.filter(
      (d) => d.similarityScore >= DUPLICATE_SIMILARITY_THRESHOLD
    );
    for (const dup of deterministicDuplicates) {
      if (!verifiedSimilarIds.includes(dup.item.item_id)) {
        verifiedSimilarIds.push(dup.item.item_id);
      }
    }

    const hallucinatedIdsCaught = Array.from(caughtSet);
    const verifiedCombinationsCount = Math.max(
      verifiedOutfits.length,
      verifiedMatchedIds.length
    );

    // Step 4 Deterministic Verdict Rules
    // Rule 1: Blurry / non-clothing / empty wardrobe -> More Information Needed
    if (
      !vision.is_clothing_item ||
      vision.image_clarity === 'blurry' ||
      retrieval.allUserItems.length === 0
    ) {
      const reason = !vision.is_clothing_item
        ? 'Uploaded image does not appear to be a clear clothing or wearable fashion item.'
        : vision.image_clarity === 'blurry'
        ? 'Image clarity is too blurry to verify fabric, color, and category accurately.'
        : 'Your wardrobe is currently empty. Add at least 2 clothing items to unlock compatibility matching.';

      return {
        recommendationBadge: 'More Information Needed',
        verdictCode: 'NEED_MORE_INFO',
        compatibilityScore: 0,
        verifiedMatchedIds: [],
        verifiedSimilarIds: [],
        verifiedOutfits: [],
        hallucinatedIdsCaught,
        aiValuableComment: reason,
        stylingRationale: reason,
      };
    }

    // Rule 2: Vector/Attribute Similarity >= 85% -> Similar Item Already Exists
    if (retrieval.highestSimilarity >= DUPLICATE_SIMILARITY_THRESHOLD) {
      const topDup = deterministicDuplicates[0] || retrieval.duplicateCandidates[0];
      const dupName = topDup?.item.name || 'an existing wardrobe item';
      const simPct = Math.round(retrieval.highestSimilarity * 100);

      return {
        recommendationBadge: 'Similar Item Already Exists',
        verdictCode: 'SKIP_DUPLICATE',
        compatibilityScore: Math.max(35, Math.min(62, 100 - Math.round(simPct * 0.45))),
        verifiedMatchedIds,
        verifiedSimilarIds,
        verifiedOutfits,
        hallucinatedIdsCaught,
        aiValuableComment:
          llmOutput.ai_valuable_comment &&
          !llmOutput.ai_valuable_comment.toLowerCase().includes('great buy')
            ? llmOutput.ai_valuable_comment
            : `Apnar wardrobe-e already "${dupName}" (${simPct}% similar) ache! Duplicate na kine onno missing color ba category try korle closet aro versatile hobe.`,
        stylingRationale: `High similarity (${simPct}%) detected against "${dupName}" in your wardrobe. Skipping prevents redundant spending.`,
      };
    }

    // Rule 3: Fewer than 2 real verified outfit matches -> Limited Combinations
    if (verifiedOutfits.length < 2 && verifiedMatchedIds.length < 2) {
      return {
        recommendationBadge: 'Limited Combinations',
        verdictCode: 'CONSIDER_ALTERNATIVE',
        compatibilityScore: Math.min(68, 40 + verifiedMatchedIds.length * 15),
        verifiedMatchedIds,
        verifiedSimilarIds,
        verifiedOutfits,
        hallucinatedIdsCaught,
        aiValuableComment:
          llmOutput.ai_valuable_comment ||
          `Ei kapor-ta bhalo, kintu apnar current wardrobe-e eitar shathe match korar moto matro ${verifiedCombinationsCount} ti item pawa geche. Aro versatile pieces kinte paren.`,
        stylingRationale: `Only ${verifiedCombinationsCount} grounded pairing(s) found in your active wardrobe. Consider items that pair with more staples.`,
      };
    }

    // Rule 4: Unique item with 3+ valid matches (or 2+ distinct verified outfits) -> Fits Your Wardrobe
    const scoreBoost = Math.min(20, verifiedMatchedIds.length * 4 + verifiedOutfits.length * 3);
    return {
      recommendationBadge: 'Fits Your Wardrobe',
      verdictCode: 'BUY',
      compatibilityScore: Math.min(97, 75 + scoreBoost),
      verifiedMatchedIds,
      verifiedSimilarIds,
      verifiedOutfits,
      hallucinatedIdsCaught,
      aiValuableComment: llmOutput.ai_valuable_comment,
      stylingRationale: llmOutput.styling_rationale,
    };
  }
}

export const guardrailVerifierService = new GuardrailVerifierService();
