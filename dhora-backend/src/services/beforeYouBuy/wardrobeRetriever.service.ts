import mongoose from 'mongoose';
import { ClothingItem } from '../../models/clothingItem.model';
import { storageService } from '../storage.service';
import { VisionAttributes } from '../../validators/beforeYouBuy.validator';

export interface WardrobeItemRecord {
  item_id: string;
  name: string;
  category: string;
  subcategory: string;
  primaryColor: string;
  secondaryColors: string[];
  pattern: string;
  fabric: string;
  seasonality: string;
  formality: string;
  status: string;
  imageUrl: string;
}

export interface ScoredWardrobeMatch {
  item: WardrobeItemRecord;
  similarityScore: number; // 0..1 cosine similarity against candidate item
  compatibilityReason?: string;
}

export interface WardrobeRetrievalResult {
  allUserItems: WardrobeItemRecord[];
  validIdSet: Set<string>;
  duplicateCandidates: ScoredWardrobeMatch[];
  compatibleCounterparts: ScoredWardrobeMatch[];
  highestSimilarity: number;
}

const COMPLEMENTARY_CATEGORY_MAP: Record<string, string[]> = {
  TOPS: ['BOTTOMS', 'OUTERWEAR', 'FOOTWEAR', 'ACCESSORIES'],
  BOTTOMS: ['TOPS', 'TRADITIONAL', 'OUTERWEAR', 'FOOTWEAR', 'ACCESSORIES'],
  DRESSES: ['OUTERWEAR', 'FOOTWEAR', 'ACCESSORIES'],
  OUTERWEAR: ['TOPS', 'BOTTOMS', 'DRESSES', 'TRADITIONAL', 'FOOTWEAR'],
  FOOTWEAR: ['TOPS', 'BOTTOMS', 'TRADITIONAL', 'DRESSES', 'OUTERWEAR'],
  TRADITIONAL: ['BOTTOMS', 'FOOTWEAR', 'ACCESSORIES', 'OUTERWEAR'],
  ACCESSORIES: ['TOPS', 'BOTTOMS', 'DRESSES', 'TRADITIONAL', 'OUTERWEAR'],
};

const NEUTRAL_COLORS = new Set([
  'black',
  'white',
  'grey',
  'gray',
  'charcoal',
  'beige',
  'cream',
  'khaki',
  'tan',
  'brown',
  'espresso',
  'navy',
  'navy blue',
  'dark blue',
  'denim',
]);

const COLOR_SYNONYMS: Record<string, string[]> = {
  navy: ['navy', 'dark blue', 'midnight blue'],
  blue: ['blue', 'cobalt', 'indigo', 'sky'],
  black: ['black', 'charcoal', 'jet'],
  white: ['white', 'ivory', 'cream', 'off-white'],
  beige: ['beige', 'khaki', 'tan', 'sand', 'cream'],
  brown: ['brown', 'espresso', 'coffee', 'chocolate', 'tan'],
  green: ['green', 'olive', 'emerald', 'sage'],
  red: ['red', 'maroon', 'burgundy', 'crimson'],
};

const SUBCATEGORY_FAMILIES: Record<string, string[]> = {
  shirt: ['shirt', 'formal shirt', 'dress shirt', 'button-down', 'button down', 'popover'],
  tshirt: ['t-shirt', 'tshirt', 'tee', 'polo'],
  trousers: ['trouser', 'trousers', 'pant', 'pants', 'chino', 'chinos', 'slacks'],
  jeans: ['jeans', 'denim'],
  blazer: ['blazer', 'suit jacket', 'sport coat'],
  jacket: ['jacket', 'coat', 'hoodie', 'cardigan'],
  sneakers: ['sneaker', 'sneakers', 'trainer', 'trainers'],
  panjabi: ['panjabi', 'kurta', 'sherwani'],
};

function normalizeColorTokens(colorStr: string): string[] {
  const lower = (colorStr || '').toLowerCase().trim();
  if (!lower) return [];
  const words = lower.split(/[\s,/-]+/).filter(Boolean);
  const expanded = new Set<string>([lower, ...words]);

  for (const [family, syns] of Object.entries(COLOR_SYNONYMS)) {
    if (syns.some((s) => lower.includes(s))) {
      expanded.add(`color_family:${family}`);
    }
  }
  return Array.from(expanded);
}

function normalizeSubcategoryFamily(subStr: string, nameStr: string): string | null {
  const combined = `${subStr || ''} ${nameStr || ''}`.toLowerCase();
  for (const [family, syns] of Object.entries(SUBCATEGORY_FAMILIES)) {
    if (syns.some((s) => new RegExp(`\\b${s.replace('-', '[-\\s]?')}\\b`, 'i').test(combined))) {
      return family;
    }
  }
  return null;
}

/**
 * Deterministic weighted sparse feature vector embedding for garments.
 * Maps categorical, chromatic, material, formality, and lexical signals into L2-normalized vector space.
 */
export function buildGarmentEmbedding(attrs: {
  category?: string;
  subcategory?: string;
  primaryColor?: string;
  pattern?: string;
  fabric?: string;
  formality?: string;
  seasonality?: string;
  name?: string;
}): Map<string, number> {
  const vec = new Map<string, number>();

  const add = (key: string, weight: number) => {
    if (!key) return;
    vec.set(key, (vec.get(key) || 0) + weight);
  };

  const cat = (attrs.category || 'UNKNOWN').toUpperCase().trim();
  add(`cat:${cat}`, 3.0);

  const subFamily = normalizeSubcategoryFamily(attrs.subcategory || '', attrs.name || '');
  if (subFamily) {
    add(`sub_family:${subFamily}`, 3.2);
  }

  const sub = (attrs.subcategory || '').toLowerCase().trim();
  if (sub && sub !== 'garment' && sub !== 'clothing' && sub !== 'item') {
    add(`sub:${sub}`, subFamily ? 0.4 : 1.8);
    sub.split(/\s+/).forEach((t) => add(`subtok:${t}`, subFamily ? 0.3 : 1.0));
  }

  const colorTokens = normalizeColorTokens(attrs.primaryColor || '');
  const hasColorFamily = colorTokens.some((t) => t.startsWith('color_family:'));
  for (const cTok of colorTokens) {
    if (cTok.startsWith('color_family:')) {
      add(cTok, 3.5);
    } else {
      add(`col:${cTok}`, hasColorFamily ? 0.45 : 1.6);
    }
  }

  const pattern = (attrs.pattern || 'solid').toLowerCase().trim();
  add(`pat:${pattern}`, 1.6);

  const fabric = (attrs.fabric || '').toLowerCase().trim();
  if (fabric && fabric !== 'unknown') {
    add(`fab:${fabric}`, 0.9);
  }

  const formality = (attrs.formality || '').toUpperCase().trim();
  if (formality && formality !== 'UNKNOWN') {
    add(`form:${formality}`, 2.2);
  }

  const season = (attrs.seasonality || 'ALL_SEASON').toUpperCase().trim();
  add(`season:${season}`, 0.6);

  const stopWords = new Set(['classic', 'stylish', 'modern', 'men', 'women', 'fit', 'wear', 'new']);
  const nameTokens = (attrs.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !stopWords.has(t));

  for (const tok of nameTokens) {
    add(`lex:${tok}`, 0.3);
  }

  return vec;
}

export function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (const [key, valA] of a.entries()) {
    normA += valA * valA;
    const valB = b.get(key);
    if (valB !== undefined) {
      dot += valA * valB;
    }
  }

  for (const valB of b.values()) {
    normB += valB * valB;
  }

  if (normA === 0 || normB === 0) return 0;
  return Number(Math.min(1, Math.max(0, dot / (Math.sqrt(normA) * Math.sqrt(normB)))).toFixed(4));
}

function inferFormalityFromName(item: any): string {
  if (item.aiAttributes?.formalness) return String(item.aiAttributes.formalness).toUpperCase();
  const txt = `${item.name || ''} ${item.subcategory || ''}`.toLowerCase();
  if (txt.includes('formal') || txt.includes('blazer') || txt.includes('tailored') || txt.includes('trouser')) {
    return 'FORMAL';
  }
  if (txt.includes('panjabi') || txt.includes('kurta') || txt.includes('saree')) {
    return 'FESTIVE';
  }
  if (txt.includes('chino') || txt.includes('polo') || txt.includes('popover')) {
    return 'SMART_CASUAL';
  }
  return 'CASUAL';
}

function normalizeRecord(raw: any): WardrobeItemRecord {
  const id = raw._id ? String(raw._id) : String(raw.id);
  return {
    item_id: id,
    name: raw.name || 'Wardrobe Item',
    category: (raw.category || 'TOPS').toUpperCase(),
    subcategory: raw.subcategory || 'Garment',
    primaryColor: raw.primaryColor || 'Neutral',
    secondaryColors: Array.isArray(raw.secondaryColors) ? raw.secondaryColors : [],
    pattern: raw.pattern || 'Solid',
    fabric: raw.fabric || 'Cotton',
    seasonality: (raw.seasonality || 'ALL_SEASON').toUpperCase(),
    formality: inferFormalityFromName(raw),
    status: (raw.status || 'AVAILABLE').toUpperCase(),
    imageUrl: raw.imageUrl || '',
  };
}

function areSeasonsCompatible(targetSeason: string, itemSeason: string): boolean {
  if (targetSeason === 'ALL_SEASON' || itemSeason === 'ALL_SEASON') return true;
  if (targetSeason === itemSeason) return true;
  // Monsoon and Summer share lightweight breathability
  if (
    (targetSeason === 'SUMMER' && itemSeason === 'MONSOON') ||
    (targetSeason === 'MONSOON' && itemSeason === 'SUMMER')
  ) {
    return true;
  }
  return false;
}

function isColorHarmonious(colorA: string, colorB: string): boolean {
  const a = (colorA || '').toLowerCase();
  const b = (colorB || '').toLowerCase();
  if (!a || !b) return true;
  if (
    Array.from(NEUTRAL_COLORS).some((n) => a.includes(n)) ||
    Array.from(NEUTRAL_COLORS).some((n) => b.includes(n))
  ) {
    return true;
  }
  return a !== b;
}

export class WardrobeRetrieverService {
  public async fetchUserWardrobe(
    userId: string,
    injectedItems?: any[]
  ): Promise<WardrobeItemRecord[]> {
    if (Array.isArray(injectedItems)) {
      return injectedItems
        .filter((i) => (i.status || 'AVAILABLE').toUpperCase() !== 'ARCHIVED')
        .map(normalizeRecord);
    }

    let rawItems: any[] = [];
    if (mongoose.connection.readyState === 1) {
      try {
        rawItems = await ClothingItem.find({
          userId,
          status: { $ne: 'ARCHIVED' },
        }).lean();
      } catch (err) {
        console.warn('[WardrobeRetriever DB Notice]:', err);
      }
    }

    if (rawItems.length === 0 && userId) {
      rawItems = storageService
        .getWardrobeItems(userId)
        .filter((i) => (i.status || 'AVAILABLE').toUpperCase() !== 'ARCHIVED');
    }

    return rawItems.map(normalizeRecord);
  }

  public async retrieveGroundedContext(params: {
    userId: string;
    candidate: VisionAttributes;
    candidateTitle?: string;
    injectedItems?: any[];
  }): Promise<WardrobeRetrievalResult> {
    const allUserItems = await this.fetchUserWardrobe(params.userId, params.injectedItems);
    const validIdSet = new Set(allUserItems.map((i) => i.item_id));

    if (allUserItems.length === 0) {
      return {
        allUserItems: [],
        validIdSet,
        duplicateCandidates: [],
        compatibleCounterparts: [],
        highestSimilarity: 0,
      };
    }

    const candidateVec = buildGarmentEmbedding({
      category: params.candidate.category,
      subcategory: params.candidate.subcategory,
      primaryColor: params.candidate.primary_color,
      pattern: params.candidate.pattern,
      fabric: params.candidate.fabric,
      formality: params.candidate.formality,
      seasonality: params.candidate.season,
      name: params.candidateTitle || params.candidate.detected_label,
    });

    // 1. Vector Similarity Search for Duplicate Detection (across same category or high overall match)
    const duplicateCandidates: ScoredWardrobeMatch[] = [];
    let highestSimilarity = 0;

    for (const item of allUserItems) {
      const itemVec = buildGarmentEmbedding({
        category: item.category,
        subcategory: item.subcategory,
        primaryColor: item.primaryColor,
        pattern: item.pattern,
        fabric: item.fabric,
        formality: item.formality,
        seasonality: item.seasonality,
        name: item.name,
      });

      const sim = cosineSimilarity(candidateVec, itemVec);
      if (item.category === params.candidate.category && sim > highestSimilarity) {
        highestSimilarity = sim;
      }

      if (item.category === params.candidate.category || sim >= 0.72) {
        duplicateCandidates.push({ item, similarityScore: sim });
      }
    }

    duplicateCandidates.sort((a, b) => b.similarityScore - a.similarityScore);

    // 2. Hybrid Filtering for Outfit Counterparts (Category Pairing + Season + Color Harmony)
    const targetCategories = new Set(
      COMPLEMENTARY_CATEGORY_MAP[params.candidate.category] || ['TOPS', 'BOTTOMS', 'FOOTWEAR']
    );

    const compatibleCounterparts: ScoredWardrobeMatch[] = [];

    for (const item of allUserItems) {
      if (item.status === 'UNAVAILABLE') continue;
      if (!targetCategories.has(item.category)) continue;

      const seasonMatch = areSeasonsCompatible(params.candidate.season, item.seasonality);
      if (!seasonMatch) continue;

      let compatScore = 0.5;
      const reasons: string[] = [];

      if (item.category === 'BOTTOMS' || item.category === 'TOPS' || item.category === 'TRADITIONAL') {
        compatScore += 0.2;
        reasons.push('core pairing role');
      }
      if (isColorHarmonious(params.candidate.primary_color, item.primaryColor)) {
        compatScore += 0.15;
        reasons.push(`${item.primaryColor} color harmony`);
      }
      if (
        params.candidate.formality === item.formality ||
        params.candidate.formality === 'SMART_CASUAL'
      ) {
        compatScore += 0.1;
        reasons.push(`${item.formality.toLowerCase()} formality match`);
      }
      if (item.status === 'AVAILABLE') {
        compatScore += 0.05;
      }

      compatibleCounterparts.push({
        item,
        similarityScore: Number(Math.min(0.99, compatScore).toFixed(2)),
        compatibilityReason: reasons.join(', ') || 'wardrobe staple pairing',
      });
    }

    compatibleCounterparts.sort((a, b) => b.similarityScore - a.similarityScore);

    return {
      allUserItems,
      validIdSet,
      duplicateCandidates: duplicateCandidates.slice(0, 6),
      compatibleCounterparts: compatibleCounterparts.slice(0, 12),
      highestSimilarity,
    };
  }
}

export const wardrobeRetrieverService = new WardrobeRetrieverService();
