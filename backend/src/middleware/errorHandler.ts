import { Request, Response, NextFunction } from 'express';
import { logger } from '../logging/logger.js';
import { ApiResponse } from '../types/api.js';

export function errorHandler(
  err: Error & { type?: string; status?: number; statusCode?: number },
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    logger.warn('Malformed JSON request body', {
      correlationId: req.correlationId,
      path: req.path,
      method: req.method,
    });
    res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_JSON',
        message: 'Request body contains malformed JSON.',
      },
    } satisfies ApiResponse);
    return;
  }

  if (err.type === 'entity.too.large' || err.status === 413) {
    logger.warn('JSON payload too large', {
      correlationId: req.correlationId,
      path: req.path,
      method: req.method,
    });
    res.status(413).json({
      success: false,
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request JSON payload exceeds the 5 MB limit.',
      },
    } satisfies ApiResponse);
    return;
  }

  logger.error('Unhandled server error', {
    correlationId: req.correlationId,
    error: err.message,
    path: req.path,
    method: req.method,
  });

  const response: ApiResponse = {
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred.',
    },
  };

  res.status(500).json(response);
}
