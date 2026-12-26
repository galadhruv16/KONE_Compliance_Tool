import fs from 'node:fs';
import path from 'node:path';
import { Request, Response } from 'express';
import { ApiResponse, HealthResponse } from '../types/api.js';

function checkPythonReady(): boolean {
  if (process.env.GAD_PYTHON_PATH) {
    return fs.existsSync(process.env.GAD_PYTHON_PATH);
  }
  const backendRoot = path.resolve(__dirname, '../../');
  return (
    fs.existsSync(path.join(backendRoot, 'python', '.venv', 'Scripts', 'python.exe')) ||
    fs.existsSync(path.join(backendRoot, 'python', '.venv', 'bin', 'python'))
  );
}

function checkOdaReady(): boolean {
  const envOda = process.env.DWG_ODA_CONVERTER_PATH?.trim();
  if (envOda && fs.existsSync(envOda)) return true;
  if (process.platform === 'win32') {
    for (const root of ['C:\\Program Files\\ODA', 'C:\\Program Files (x86)\\ODA']) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          if (fs.existsSync(path.join(root, entry, 'ODAFileConverter.exe'))) {
            return true;
          }
        }
      } catch {
        // Ignore inaccessible dirs
      }
    }
  }
  return false;
}

export function getHealth(_req: Request, res: Response): void {
  const pythonReady = checkPythonReady();
  const odaReady = checkOdaReady();

  const response: ApiResponse<
    HealthResponse & { checks?: { pythonReady: boolean; rapidOcrReady: boolean; odaReady: boolean } }
  > = {
    success: true,
    data: {
      status: 'UP',
      service: 'kone-compliance-checker',
      checks: {
        pythonReady,
        rapidOcrReady: pythonReady,
        odaReady,
      },
    },
  };

  res.status(200).json(response);
}
