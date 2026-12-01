import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middleware/auth.middleware';
import { Wishlist } from '../models/wishlist.model';
import { getRecentObservabilityLogs } from '../models/beforeYouBuyLog.model';
import { EvaluateRequestSchema } from '../validators/beforeYouBuy.validator';
import {
  beforeYouBuyEngine,
  InputValidationError,
  PromptInjectionError,
} from '../services/beforeYouBuy/beforeYouBuyEngine.service';

const isDbConnected = (): boolean => mongoose.connection.readyState === 1;

/**
 * Step 1 -> 5 Production Endpoint:
 * POST /api/v1/before-you-buy/evaluate
 */
export const evaluateProductBeforeBuy = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.userId || 'user_demo';

    const parsedBody = EvaluateRequestSchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        message: parsedBody.error.errors[0]?.message || 'Invalid evaluation payload.',
        errors: parsedBody.error.errors.map((e) => ({
          field: e.path.join('.'),
          message: e.message,
        })),
      });
      return;
    }

    const body = parsedBody.data;
    const evaluation = await beforeYouBuyEngine.evaluate({
      userId,
      productName: body.productName || body.title,
      description: body.description,
      productUrl: body.productUrl,
      imageBase64: body.imageBase64,
      imageUrl: body.imageUrl,
      image: body.image,
      category: body.category,
      primaryColor: body.primaryColor || body.color,
      price: body.price,
    });

    res.status(200).json({
      success: true,
      data: evaluation,
    });
  } catch (error: any) {
    if (error instanceof PromptInjectionError) {
      res.status(400).json({
        success: false,
        code: error.code,
        message: error.message,
      });
      return;
    }

    if (error instanceof InputValidationError) {
      res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
      return;
    }

    res.status(500).json({
      success: false,
      code: 'INTERNAL_ENGINE_ERROR',
      message: error.message || 'Error running Before-You-Buy evaluation pipeline.',
    });
  }
};

// Backwards-compatible alias for legacy /api/before-you-buy/analyze callers
export const analyzeProductBeforeBuy = evaluateProductBeforeBuy;

export const getEvaluationLogs = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.userId;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const logs = await getRecentObservabilityLogs(userId, limit);

    res.status(200).json({
      success: true,
      count: logs.length,
      data: logs,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Error retrieving observability logs.',
    });
  }
};

export const saveToWishlist = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.userId;
    const {
      productName,
      productUrl,
      imageUrl,
      category,
      primaryColor,
      estimatedPrice,
      compatibilityScore,
      recommendationBadge,
      newCombinationsCount,
      similarItemNames,
      stylingRationale,
      notes,
    } = req.body;

    const memWishlist = (global as any)._dhora_wishlist = (global as any)._dhora_wishlist || [];

    if (isDbConnected()) {
      try {
        const saved = await Wishlist.create({
          userId,
          productName,
          productUrl,
          imageUrl,
          category: category || 'TOPS',
          primaryColor,
          estimatedPrice,
          compatibilityScore: compatibilityScore || 85,
          recommendationBadge: recommendationBadge || 'Fits Your Wardrobe',
          newCombinationsCount: newCombinationsCount || 3,
          similarItemNames: similarItemNames || [],
          stylingRationale: stylingRationale || 'Compatible staple piece.',
          notes,
        });

        res.status(201).json({
          success: true,
          message: 'Product saved to your Before-You-Buy wishlist.',
          data: saved,
        });
        return;
      } catch (err) {}
    }

    const saved = {
      _id: `wish_${Date.now()}`,
      userId,
      productName,
      productUrl,
      imageUrl,
      category: category || 'TOPS',
      primaryColor,
      estimatedPrice,
      compatibilityScore: compatibilityScore || 85,
      recommendationBadge: recommendationBadge || 'Fits Your Wardrobe',
      newCombinationsCount: newCombinationsCount || 3,
      similarItemNames: similarItemNames || [],
      stylingRationale: stylingRationale || 'Compatible staple piece.',
      notes,
      createdAt: new Date(),
    };
    memWishlist.unshift(saved);

    res.status(201).json({
      success: true,
      message: 'Product saved to your Before-You-Buy wishlist.',
      data: saved,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Error saving to wishlist.',
    });
  }
};

export const getWishlist = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.userId;

    if (isDbConnected()) {
      try {
        const items = await Wishlist.find({ userId }).sort({ createdAt: -1 });
        res.status(200).json({
          success: true,
          data: items,
        });
        return;
      } catch (err) {}
    }

    const memWishlist = ((global as any)._dhora_wishlist || []).filter(
      (w: any) => w.userId === userId
    );

    res.status(200).json({
      success: true,
      data: memWishlist,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Error fetching wishlist.',
    });
  }
};

export const removeFromWishlist = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    if (isDbConnected()) {
      try {
        await Wishlist.findOneAndDelete({ _id: id, userId });
      } catch (err) {}
    }

    if ((global as any)._dhora_wishlist) {
      (global as any)._dhora_wishlist = (global as any)._dhora_wishlist.filter(
        (w: any) => !(w._id === id && w.userId === userId)
      );
    }

    res.status(200).json({
      success: true,
      message: 'Item removed from wishlist.',
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Error removing from wishlist.',
    });
  }
};
