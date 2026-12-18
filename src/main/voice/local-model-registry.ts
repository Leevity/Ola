import type {
  LocalVoiceModelCatalogItem,
  LocalVoiceModelId,
  VoiceModelMirrorId
} from '../../shared/voice'

export type LocalVoiceModelArchiveType = 'tar.bz2' | 'zip' | 'file'

export interface LocalVoiceModelDefinition {
  catalog: LocalVoiceModelCatalogItem
  version: string
  archiveFileName: string
  archiveType: LocalVoiceModelArchiveType
  /**
   * Expected lowercase hex SHA-256 digest of the downloaded archive/file.
   * When non-empty, VoiceModelManager strictly verifies the digest and deletes
   * the `.part` file on mismatch.
   */
  sha256: string
  requiredFiles: string[]
  mirrors: {
    official: string
    'cn-mirror': string
  }
}

export const LOCAL_VOICE_MODEL_REGISTRY: Record<LocalVoiceModelId, LocalVoiceModelDefinition> = {
  'sense-voice-small-int8': {
    catalog: {
      id: 'sense-voice-small-int8',
      kind: 'asr',
      name: 'SenseVoiceSmall (int8)',
      description:
        'Fast offline multilingual ASR supporting Chinese, English, Cantonese, Japanese, and Korean with automatic punctuation.',
      languages: ['zh', 'en', 'yue', 'ja', 'ko'],
      sizeBytes: 228 * 1024 * 1024,
      recommended: true
    },
    version: '2024-07-17',
    archiveFileName: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2',
    archiveType: 'tar.bz2',
    sha256: '',
    requiredFiles: ['model.int8.onnx', 'tokens.txt'],
    mirrors: {
      official:
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2',
      'cn-mirror':
        'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2'
    }
  },
  'kokoro-multi-lang-v1-int8': {
    catalog: {
      id: 'kokoro-multi-lang-v1-int8',
      kind: 'tts',
      name: 'Kokoro-82M Multi-Lang (int8)',
      description:
        'Natural offline Chinese & English text-to-speech engine with multiple expressive voices.',
      languages: ['zh', 'en'],
      sizeBytes: 120 * 1024 * 1024,
      recommended: true,
      speakers: [
        { id: 0, label: 'Heart (EN Female)', lang: 'en' },
        { id: 3, label: 'Bella (EN Female)', lang: 'en' },
        { id: 11, label: 'Adam (EN Male)', lang: 'en' },
        { id: 45, label: 'Xiaobei (ZH Female)', lang: 'zh' },
        { id: 46, label: 'Xiaoni (ZH Female)', lang: 'zh' },
        { id: 47, label: 'Xiaoxiao (ZH Female)', lang: 'zh' },
        { id: 50, label: 'Yunjian (ZH Male)', lang: 'zh' }
      ]
    },
    version: 'v1.0',
    archiveFileName: 'kokoro-multi-lang-v1_0.tar.bz2',
    archiveType: 'tar.bz2',
    sha256: '',
    requiredFiles: ['model.int8.onnx', 'voices.bin', 'tokens.txt'],
    mirrors: {
      official:
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2',
      'cn-mirror':
        'https://hf-mirror.com/csukuangfj/kokoro-multi-lang-v1_0/resolve/main/kokoro-multi-lang-v1_0.tar.bz2'
    }
  },
  'vits-melo-tts-zh-en': {
    catalog: {
      id: 'vits-melo-tts-zh-en',
      kind: 'tts',
      name: 'VITS-MeloTTS (ZH + EN)',
      description: 'Lightweight bilingual Chinese and English offline TTS model.',
      languages: ['zh', 'en'],
      sizeBytes: 160 * 1024 * 1024,
      recommended: false,
      speakers: [{ id: 0, label: 'Default (ZH-EN Mixed)', lang: 'zh-en' }]
    },
    version: '1.0',
    archiveFileName: 'vits-melo-tts-zh_en.tar.bz2',
    archiveType: 'tar.bz2',
    sha256: '',
    requiredFiles: ['model.onnx', 'tokens.txt'],
    mirrors: {
      official:
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2',
      'cn-mirror':
        'https://hf-mirror.com/csukuangfj/vits-melo-tts-zh_en/resolve/main/vits-melo-tts-zh_en.tar.bz2'
    }
  },
  'silero-vad': {
    catalog: {
      id: 'silero-vad',
      kind: 'vad',
      name: 'Silero VAD',
      description: 'Ultra-lightweight voice activity detection model for hands-free listening.',
      languages: ['auto'],
      sizeBytes: 2 * 1024 * 1024,
      recommended: false
    },
    version: 'v5',
    archiveFileName: 'silero_vad.onnx',
    archiveType: 'file',
    sha256: '',
    requiredFiles: ['silero_vad.onnx'],
    mirrors: {
      official:
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
      'cn-mirror':
        'https://hf-mirror.com/csukuangfj/sherpa-onnx-vad-models/resolve/main/silero_vad.onnx'
    }
  }
}

export function listLocalVoiceModelCatalog(): LocalVoiceModelCatalogItem[] {
  return Object.values(LOCAL_VOICE_MODEL_REGISTRY).map((entry) => entry.catalog)
}

export function getLocalVoiceModelDefinition(id: string): LocalVoiceModelDefinition | null {
  if (!Object.prototype.hasOwnProperty.call(LOCAL_VOICE_MODEL_REGISTRY, id)) {
    return null
  }
  return LOCAL_VOICE_MODEL_REGISTRY[id as LocalVoiceModelId]
}

export function resolveMirrorUrls(
  def: LocalVoiceModelDefinition,
  mirror: VoiceModelMirrorId
): string[] {
  if (mirror === 'official') {
    return [def.mirrors.official]
  }
  // Both 'cn-mirror' and 'auto' prefer the CN mirror with automatic fallback to official.
  return [def.mirrors['cn-mirror'], def.mirrors.official]
}
