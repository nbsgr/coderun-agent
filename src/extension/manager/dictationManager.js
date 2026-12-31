// dictationManager.js (compatibility barrel - re-exports from manager/dictation/)
export {
  createTranscriptState,
  applyTranscriptionResult
} from './dictation/transcriptState.js';

export {
  DICTATION_INSTALL_INIT_KEY,
  resolveDictationLocations
} from './dictation/foundryModelManager.js';

export { isDictationModelLoaded } from './dictation/speechEngine.js';

export {
  startDictationSession,
  stopDictationSession,
  isDictationActive,
  disposeDictationRuntime
} from './dictation/asrStreamSession.js';

export {
  requestDownloadPermissionAndFolder,
  prepareDictationModelInteractive,
  initializeDictationOnStartup
} from './dictation/dictationPreloadService.js';
