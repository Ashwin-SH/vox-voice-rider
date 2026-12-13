// Central place to read runtime config. The app must boot even when nothing is set.
export interface VoiceConfig {
  hasGemini: boolean; // Gemini for natural-language understanding
  hasSarvam: boolean; // Sarvam for Indian-language speech (STT + TTS)
  hasGroq: boolean; // Groq (free Whisper) for speech-to-text
  provider: string;
}

export function getVoiceConfig(): VoiceConfig {
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasSarvam = Boolean(process.env.SARVAM_API_KEY?.trim());
  const hasGroq = Boolean(process.env.GROQ_API_KEY?.trim());
  const provider = hasSarvam
    ? hasGemini
      ? "Sarvam voice + Gemini understanding"
      : "Sarvam · Indian-language voice + understanding"
    : hasGemini
      ? "Web Speech + Gemini understanding"
      : hasGroq
      ? hasGemini
        ? "Groq Whisper voice + Gemini understanding"
        : "Groq Whisper (free speech-to-text)"
      : "Browser Web Speech (keyless)";
  return { hasGemini, hasSarvam, hasGroq, provider };
}
