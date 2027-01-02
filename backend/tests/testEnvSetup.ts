// Keep automated test suites deterministic and strictly offline even when
// backend/.env configures live Vision API keys for local development (DEC-028).
if ((process.env.GAD_ALLOW_LIVE_VISION_IN_TESTS || '').trim().toLowerCase() !== 'true') {
  process.env.OFFLINE_STRICT = 'true';
}
