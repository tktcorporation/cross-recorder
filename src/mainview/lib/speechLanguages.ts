// Keep the short codes shared by the API and NativeTranscription.toBcp47.
// Existing region-specific tags are user choices and must round-trip verbatim.
export const languages = [
  ["ja", "Japanese 日本語"],
  ["en", "English"],
  ["zh", "Chinese 中文"],
  ["ko", "Korean 한국어"],
  ["fr", "French Français"],
  ["de", "German Deutsch"],
  ["es", "Spanish Español"],
  ["it", "Italian Italiano"],
  ["pt", "Portuguese Português"],
  ["ru", "Russian Русский"],
] as const;
