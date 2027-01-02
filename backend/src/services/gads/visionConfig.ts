export interface VisionRuntimeStatus {
  mode: 'hybrid' | 'offline_only';
  primaryProvider: string;
  fallbackProvider: string | null;
}

/**
 * Redacted summary of configured pluggable Vision extraction providers (DEC-028).
 * Never exposes API keys or secrets.
 */
export function resolveVisionRuntimeStatus(
  env: NodeJS.ProcessEnv = process.env
): VisionRuntimeStatus {
  const offlineStrict = (env.OFFLINE_STRICT || '').trim().toLowerCase() !== 'false';
  const modeRaw = (env.GAD_VISION_MODE || 'auto').trim().toLowerCase();
  if (offlineStrict || ['off', 'offline', 'offline_only', 'disabled'].includes(modeRaw)) {
    return { mode: 'offline_only', primaryProvider: 'none', fallbackProvider: null };
  }

  const maxCallsRaw = (env.GAD_VISION_MAX_CALLS_PER_RUN || '').trim();
  if (maxCallsRaw !== '') {
    const parsedMaxCalls = Number.parseInt(maxCallsRaw, 10);
    if (Number.isFinite(parsedMaxCalls) && parsedMaxCalls <= 0) {
      return { mode: 'offline_only', primaryProvider: 'none', fallbackProvider: null };
    }
  }

  const primaryPref = (env.GAD_VISION_PRIMARY || 'gemini').trim().toLowerCase();
  const fallbackRaw = (env.GAD_VISION_FALLBACK || '').trim().toLowerCase();
  const fallbackDisabled = fallbackRaw === 'none';
  const fallbackPref = fallbackDisabled ? '' : (fallbackRaw || 'groq');

  const available = new Map<string, string>();
  if ((env.GEMINI_API_KEY || '').trim()) available.set('gemini', 'gemini');
  if ((env.GROQ_API_KEY || '').trim()) available.set('groq', 'groq');
  const customEndpoint = (env.GAD_VISION_ENDPOINT || '').trim();
  if (customEndpoint) {
    const isOllama = customEndpoint.includes('11434') || customEndpoint.toLowerCase().includes('ollama');
    const epName = isOllama ? 'ollama' : 'openai_compatible';
    available.set('ollama', epName);
    available.set('openai_compatible', epName);
  }

  const ordered: string[] = [];
  const pushProvider = (cand: string) => {
    if (!cand || cand === 'none') return;
    const resolved = available.get(cand);
    if (resolved && !ordered.includes(resolved)) {
      ordered.push(resolved);
    }
  };
  if (primaryPref && primaryPref !== 'none') {
    pushProvider(primaryPref);
  }
  if (!fallbackDisabled) {
    for (const cand of [fallbackPref, 'gemini', 'groq', 'ollama', 'openai_compatible']) {
      pushProvider(cand);
    }
  } else if (ordered.length === 0 && primaryPref === 'auto') {
    for (const cand of ['gemini', 'groq', 'ollama', 'openai_compatible']) {
      if (available.has(cand)) {
        pushProvider(cand);
        break;
      }
    }
  }

  if (ordered.length === 0) {
    return { mode: 'offline_only', primaryProvider: 'none', fallbackProvider: null };
  }

  return {
    mode: 'hybrid',
    primaryProvider: ordered[0]!,
    fallbackProvider: ordered[1] ?? null,
  };
}
