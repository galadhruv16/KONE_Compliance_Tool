import { NextFunction, Request, Response } from 'express';
import { logger } from '../../logging/logger.js';
import { ApiResponse } from '../../types/api.js';
import { PdfValidationError } from '../../services/gads/pdfInventory.service.js';
import { RosterReconciliationError } from '../../services/gads/rosterReconciliation.js';
import {
  InvalidWorkspaceIdError,
  ProjectNotFoundError,
} from '../../services/gads/workspace.store.js';

export function handleKnownWorkspaceError(
  err: unknown,
  req: Request,
  res: Response
): boolean {
  if (err instanceof InvalidWorkspaceIdError) {
    logger.warn('Rejected invalid GAD workspace identifier', {
      event: 'gad.workspace.invalid_id',
      correlationId: req.correlationId,
    });
    const payload: ApiResponse = {
      success: false,
      error: {
        code: err.code,
        message: err.message,
        correlationId: req.correlationId,
      },
    };
    res.status(400).json(payload);
    return true;
  }

  if (err instanceof ProjectNotFoundError) {
    logger.warn('Target GAD project workspace not found', {
      event: 'gad.workspace.not_found',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
    });
    const payload: ApiResponse = {
      success: false,
      error: {
        code: err.code,
        message: err.message,
        correlationId: req.correlationId,
      },
    };
    res.status(404).json(payload);
    return true;
  }

  if (err instanceof PdfValidationError) {
    logger.warn('GAD workspace domain or PDF error', {
      event: 'gad.workspace.pdf_validation_failed',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
      code: err.code,
    });
    const payload: ApiResponse = {
      success: false,
      error: {
        code: err.code,
        message: err.message,
        correlationId: req.correlationId,
      },
    };
    res.status(err.httpStatus).json(payload);
    return true;
  }

  if (err instanceof RosterReconciliationError) {
    logger.warn('GAD roster reconciliation rejected invalid or incomplete decisions', {
      event: 'gad.workspace.roster_error',
      correlationId: req.correlationId,
      projectId: req.params.projectId,
      code: err.code,
    });
    const payload: ApiResponse = {
      success: false,
      error: {
        code: err.code,
        message: err.message,
        correlationId: req.correlationId,
      },
    };
    res.status(err.httpStatus).json(payload);
    return true;
  }

  return false;
}

export function sendPngFile(
  res: Response,
  next: NextFunction,
  filePath: string,
  cacheControl: string
): void {
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', cacheControl);
  res.sendFile(filePath, (err) => {
    if (err && !res.headersSent) {
      next(err);
    }
  });
}
