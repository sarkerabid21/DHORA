import { Router } from 'express';
import {
  evaluateProductBeforeBuy,
  analyzeProductBeforeBuy,
  getEvaluationLogs,
  saveToWishlist,
  getWishlist,
  removeFromWishlist,
} from '../controllers/beforeYouBuy.controller';
import { authenticate } from '../middleware/auth.middleware';
import { beforeYouBuyRateLimiter } from '../middleware/rateLimit.middleware';

const router = Router();

router.use(authenticate);

// v1 production microservice endpoint (5-step RAG + Anti-Hallucination pipeline)
router.post('/evaluate', beforeYouBuyRateLimiter.middleware, evaluateProductBeforeBuy);
router.get('/logs', getEvaluationLogs);

// Backwards-compatible alias for mobile app
router.post('/analyze', beforeYouBuyRateLimiter.middleware, analyzeProductBeforeBuy);

router.post('/wishlist', saveToWishlist);
router.get('/wishlist', getWishlist);
router.delete('/wishlist/:id', removeFromWishlist);

export default router;
