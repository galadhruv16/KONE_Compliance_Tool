import { NextFunction, Request, Response } from 'express';
import { MulterError } from 'multer';

export function createMulterUploadErrorHandler(maxFileSizeMb: number) {
  return (err: unknown, req: Request, res: Response, next: NextFunction): void => {
    if (err instanceof MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          success: false,
          error: {
            code: 'FILE_TOO_LARGE',
            message: `Uploaded file exceeds the ${maxFileSizeMb} MB limit.`,
            correlationId: req.correlationId,
          },
        });
        return;
      }

      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_UPLOAD_FIELDS',
          message: err.message,
          correlationId: req.correlationId,
        },
      });
      return;
    }

    next(err);
  };
}
