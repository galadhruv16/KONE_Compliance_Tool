import { Router } from 'express';
import { getDiagnostics, getHealth } from '../controllers/health.controller.js';

const router = Router();

router.get('/health', getHealth);
router.get('/diagnostics', getDiagnostics);

export default router;
