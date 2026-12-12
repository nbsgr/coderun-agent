// projectKnowledge.js (compatibility barrel - re-exports from manager/knowledge/)
export {
  isDbReady,
  isIndexReady,
  saveRegistry,
  saveProjectDb,
  saveProjectDbNow,
  save
} from '../../manager/knowledge/knowledgeDbState.js';

export {
  getStats,
  searchFiles,
  getFile,
  getProjectMetadata,
  setSetting,
  getSetting,
  getIndexStatus,
  searchByGlob,
  searchSymbols,
  searchChunks,
  getAllPaths,
  isIndexed,
  queryProjectDb
} from '../../manager/knowledge/knowledgeQueryService.js';

export {
  addCheckpoint,
  getCheckpointsByAgent,
  getCheckpoints,
  getCheckpointById,
  getRecentCheckpoints,
  deleteCheckpoint,
  deleteCheckpointsBySession,
  getCheckpointStats,
  trimOldestCheckpoints
} from '../../manager/knowledge/checkpointFacade.js';

export {
  initialize,
  touchFile,
  reindexWorkspace,
  dispose
} from '../../manager/knowledge/workspaceIndexer.js';
