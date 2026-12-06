export * from './schema.js';
export { createDb } from './client.js';
export type { Db } from './client.js';
export { JobQueue, JobRunner, retryDelayMs } from './jobQueue.js';
export type { Job, JobHandler, JobStatus, EnqueueOptions } from './jobQueue.js';
export { listConversationMessages, listAllConversationMessages, lastActiveMessageId, listMessageVersions, deactivateFromMessage, activateMessageVersion } from './queries.js';
export type { MessageRow } from './queries.js';
export { SettingsStore, ModelStatsStore } from './stores.js';
export type { ModelStatsRow, CallMeasurement } from './stores.js';
export {
  BackupError,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  appSchemaLevel,
  applyPendingRestore,
  assertBackupDestination,
  assertSafeEntryPath,
  cancelPendingRestore,
  countData,
  createBackup,
  defaultBackupRoot,
  deleteBackup,
  lastRestore,
  listBackups,
  parseManifest,
  pendingRestore,
  previewRestore,
  pruneBackups,
  readManifest,
  removeInterruptedBackups,
  schemaLevelOf,
  stageRestore,
  verifyBackup,
} from './backup.js';
export type {
  BackupCounts,
  BackupFileEntry,
  BackupKind,
  BackupManifest,
  BackupSummary,
  PendingRestore,
  RestoreOutcome,
  RestorePreview,
  RestoreResult,
  RetentionPolicy,
  SqliteHandle,
  VerifyResult,
} from './backup.js';
export { DeviceStore } from './deviceStore.js';
export type { StoredDevice, StoredDeviceGrant, StoredAgentPermissions, StoredClientKind, AuditEvent } from './deviceStore.js';
