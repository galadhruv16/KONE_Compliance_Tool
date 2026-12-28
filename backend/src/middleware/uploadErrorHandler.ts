import fs from 'node:fs/promises';
import { NextFunction, Request, Response } from 'express';
import { MulterError } from 'multer';

function collectRequestFilePaths(req: Request): string[] {
  const paths: string[] = [];
  if (req.file?.path) {
    paths.push(req.file.path);
  }
  const files = req.files;
  if (Array.isArray(files)) {
    for (const file of files) {
      if (file?.path) paths.push(file.path);
    }
  } else if (files && typeof files === 'object') {
    for (const list of Object.values(files)) {
      if (!Array.isArray(list)) continue;
      for (const file of list) {
        if (file?.path) paths.push(file.path);
      }
    }
  }
  return paths;
}

export async function cleanupRequestTempFiles(req: Request): Promise<void> {
  const paths = collectRequestFilePaths(req);
  if (paths.length === 0) return;
  await Promise.all(paths.map((p) => fs.rm(p, { force: true }).catch(() => undefined)));
}

export function cleanupAbortedUploads(req: Request, res: Response, next: NextFunction): void {
  res.on('close', () => {
    if (!res.writableFinished) {
      void cleanupRequestTempFiles(req);
    }
  });
  next();
}

export function createMulterUploadErrorHandler(maxFileSizeMb: number) {
  return (err: unknown, req: Request, res: Response, next: NextFunction): void => {
    void cleanupRequestTempFiles(req);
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
