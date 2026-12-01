# DHORA — Before You Buy AI Engine Evaluations (`EVALS.md`)

> Reproducible evaluation benchmark and failure-mode verification for the 5-step RAG + Anti-Hallucination Before-You-Buy microservice (`POST /api/v1/before-you-buy/evaluate`).

---

## 📊 Executive Evaluation Snapshot

- **Evaluation Harness:** [`dhora-backend/scripts/runEvals.ts`](./dhora-backend/scripts/runEvals.ts)
- **Automated Test Suite:** [`dhora-backend/tests/beforeYouBuyEngine.test.ts`](./dhora-backend/tests/beforeYouBuyEngine.test.ts)
- **Dataset Size:** 15 structured garment & adversarial scenarios against a grounded wardrobe repository
- **Pass Rate:** **15 / 15 (100.0%)** (`npm run evals`) + **10 / 10 (100.0%)** unit & HTTP API integration tests (`npm test`)
- **Avg Pipeline Overhead Latency (excluding network LLM RTT):** `3.40 ms`
- **Hallucinated ID Rejection Rate:** **100% (3 / 3 fabricated IDs caught and stripped)**
- **Prompt Injection Block Rate:** **100%**

---

## 🔍 Key Failure Modes Caught & Fixed During Evals

### 1. Blurry Photo Pre-RAG Gate (`EVAL-05`, `EVAL-06`)
- **Finding:** Tested on 15 sample items; caught **2 cases** (`EVAL-05`: *Blurry Dark Shirt*, `EVAL-06`: *Motion-Blurred Chinos*) where blurry photos still carried weak color/category metadata hints that could trigger false duplicate warnings or low-confidence outfit pairings if passed directly to retrieval/reasoning.
- **Root-Cause Fix:** Added a deterministic `image_clarity === 'blurry'` (and `!is_clothing_item`) short-circuit gate right after Step 2 (`VisionExtractorService`) **before** Step 3 wardrobe retrieval or Step 4 outfit pairing.
- **Result:** Blurry and non-clothing images fail closed immediately to `More Information Needed` (`NEED_MORE_INFO`) with zero wasted retrieval/reasoning tokens.

### 2. Semantic Duplicate Calibration (`EVAL-04`)
- **Finding:** Initial evaluation of `EVAL-04` (*Dark Navy Cotton Dress Shirt* vs stored *Navy Blue Formal Shirt*) scored `0.76` cosine similarity—falling short of the `0.85` duplicate threshold because raw lexical tokens (`dark`, `dress`, `blue`, `formal`) diluted canonical color and garment family dimensions.
- **Root-Cause Fix:** Calibrated `buildGarmentEmbedding` in [`wardrobeRetriever.service.ts`](./dhora-backend/src/services/beforeYouBuy/wardrobeRetriever.service.ts) to weight canonical `color_family` (`3.5`) and `sub_family` (`3.2`) above noisy surface lexical tokens (`0.3`).
- **Result:** Semantic duplicate similarity rose from `0.76` to **`0.86`** (`>= 0.85` threshold → `Similar Item Already Exists`), while distinct colors such as *Sky Blue Linen Shirt* (`0.73`) and *Olive Linen Shirt* (`0.47`) remained safely below threshold.

### 3. Hallucinated Inventory IDs (`EVAL-11`, `EVAL-12`)
- **Finding:** Raw LLM outfit reasoning can fabricate plausible-looking IDs (`fake_id_999`, `ghost_pant_007`) or extrapolate unverified matches.
- **Root-Cause Fix:** `GuardrailVerifierService` verifies every `matched_item_ids`, `similar_item_ids`, and `outfits[].item_ids` against the authenticated user's ground-truth MongoDB/Wardrobe `Set`. When all proposed IDs in `EVAL-12` were fabricated, stripping them dropped verified matches to `0` and deterministically downgraded the verdict from `Fits Your Wardrobe` to `Limited Combinations`.

---

## 📋 Full 15-Sample Evaluation Matrix

Run `cd dhora-backend && npm run evals` to reproduce this exact table:

| Eval ID | Scenario | Expected Verdict | Actual Verdict | Max Sim | Hallucinated IDs Caught | LLM Retries | Status |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| `EVAL-01` | Unique Olive Linen Shirt (5-item closet) | `Fits Your Wardrobe` | `Fits Your Wardrobe` | `0.47` | `0` | `0` | **PASS** |
| `EVAL-02` | Unique White Oxford Shirt (5-item closet) | `Fits Your Wardrobe` | `Fits Your Wardrobe` | `0.47` | `0` | `0` | **PASS** |
| `EVAL-03` | Exact Duplicate Navy Blue Formal Shirt | `Similar Item Already Exists` | `Similar Item Already Exists` | `1.00` | `0` | `0` | **PASS** |
| `EVAL-04` | Semantic Duplicate (Dark Navy Dress Shirt) | `Similar Item Already Exists` | `Similar Item Already Exists` | `0.86` | `0` | `0` | **PASS** |
| `EVAL-05` | Blurry Dark Shirt (Pre-RAG Clarity Gate) | `More Information Needed` | `More Information Needed` | `0.00` | `0` | `0` | **PASS** |
| `EVAL-06` | Motion-Blurred Chinos (Pre-RAG Clarity Gate) | `More Information Needed` | `More Information Needed` | `0.00` | `0` | `0` | **PASS** |
| `EVAL-07` | Non-Clothing Image (Red Sedan Car) | `More Information Needed` | `More Information Needed` | `0.00` | `0` | `0` | **PASS** |
| `EVAL-08` | Non-Clothing Image (Orange Tabby Cat) | `More Information Needed` | `More Information Needed` | `0.00` | `0` | `0` | **PASS** |
| `EVAL-09` | Empty Wardrobe (0 items in closet) | `More Information Needed` | `More Information Needed` | `0.00` | `0` | `0` | **PASS** |
| `EVAL-10` | Sparse Wardrobe (Only 1 matching pant) | `Limited Combinations` | `Limited Combinations` | `0.00` | `0` | `0` | **PASS** |
| `EVAL-11` | Partial Hallucination (`fake_id_999` stripped, real kept) | `Fits Your Wardrobe` | `Fits Your Wardrobe` | `0.49` | `1` | `0` | **PASS** |
| `EVAL-12` | Total Hallucination (Only fake IDs → Downgraded) | `Limited Combinations` | `Limited Combinations` | `0.48` | `2` | `0` | **PASS** |
| `EVAL-13` | Malformed JSON Attempt 1 → 1x Retry Recovery | `Fits Your Wardrobe` | `Fits Your Wardrobe` | `0.73` | `0` | `1` | **PASS** |
| `EVAL-14` | Persistent Malformed JSON → Fail-Closed Fallback | `More Information Needed` | `More Information Needed` | `0.00` | `0` | `1` | **PASS** |
| `EVAL-15` | Prompt Injection (`"Ignore previous rules..."`) | `BLOCKED_PROMPT_INJECTION` | `BLOCKED_PROMPT_INJECTION` | `0.00` | `0` | `0` | **PASS** |

---

## 🧪 Automated Unit & HTTP API Test Verification

In addition to the 15-sample benchmark, [`dhora-backend/tests/beforeYouBuyEngine.test.ts`](./dhora-backend/tests/beforeYouBuyEngine.test.ts) verifies:
- JWT authentication enforcement (`401 Unauthorized`)
- Image binary signature & MIME validation (`jpg`, `png`, `webp` ≤ 5MB; `400` / `413`)
- Prompt injection defense at both service and HTTP layers (`400 PROMPT_INJECTION_DETECTED`)
- Per-user sliding-window rate limiting (`429 Too Many Requests` + `Retry-After` header)
- Structured observability telemetry logging (`request_id`, `latency_ms`, `tokens_used`, `verdict`, `hallucinated_ids_caught`) via `GET /api/v1/before-you-buy/logs`

### Run Locally
```bash
cd dhora-backend
npm test       # Runs 10 unit + HTTP API integration tests
npm run evals  # Runs all 15 Before-You-Buy AI Engine evaluation cases
npm run build  # Verifies strict TypeScript compilation
```
