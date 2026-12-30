// ==========================================
// NORMALIZE ONLY EXPLICIT PROVIDER CACHE READS
// ==========================================
export function tokens(usage) {
  if (!usage || usage.cache_reported === false) return null;
  var values = [usage.input_tokens_details?.cached_tokens, usage.prompt_tokens_details?.cached_tokens,
    usage.cached_input_tokens, usage.cache_read_input_tokens, usage.prompt_cache_hit_tokens, usage.cached_tokens];
  for (var value of values) {
    if (Number.isSafeInteger(value) && value >= 0) return value;
  }
  return null;
}
