'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';

interface BackupItem {
  id: string;
  createdAt: string;
  status: string;
  totalSizeBytes: number;
  databaseSizeBytes: number;
  documentsCount: number;
  documentsSizeBytes: number;
  isVerified?: boolean;
}

export default function BackupRestorePage() {
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verificationResult, setVerificationResult] = useState<{
    id: string;
    isValid: boolean;
    errors?: string[];
  } | null>(null);

  // Restore Modal State
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [selectedBackupId, setSelectedBackupId] = useState<string | null>(null);
  const [confirmInput, setConfirmInput] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [downloadModalBackupId, setDownloadModalBackupId] = useState<string | null>(null);
  const [downloadTotpCode, setDownloadTotpCode] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const fetchBackups = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/v1/admin/backup');
      if (res.ok) {
        const data = await res.json();
        setBackups(data.backups || []);
      } else if (res.status === 403) {
        setRestoreMessage({
          type: 'error',
          text: 'Access Denied: Administrator privileges (admin or super_admin) are required to access Backup and Restore.',
        });
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBackups();
  }, []);

  const handleCreateBackup = async () => {
    try {
      setCreating(true);
      setRestoreMessage(null);
      const res = await fetch('/api/v1/admin/backup', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || 'Failed to create backup');
      }
      setRestoreMessage({
        type: 'success',
        text: `Coordinated backup '${data.backup?.id}' created successfully.`,
      });
      fetchBackups();
    } catch (err: unknown) {
      setRestoreMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error creating backup',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleVerify = async (backupId: string) => {
    try {
      setVerifyingId(backupId);
      const res = await fetch(`/api/v1/admin/backup/${backupId}/verify`, { method: 'POST' });
      const data = await res.json();
      setVerificationResult({
        id: backupId,
        isValid: data.isValid,
        errors: data.errors,
      });
    } catch (err) {
      setVerificationResult({
        id: backupId,
        isValid: false,
        errors: ['Verification request failed.'],
      });
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDownload = (backupId: string) => {
    setDownloadModalBackupId(backupId);
    setDownloadTotpCode('');
  };

  const handleConfirmDownload = async () => {
    if (!downloadModalBackupId) return;
    try {
      setDownloading(true);
      setRestoreMessage(null);
      const res = await fetch(`/api/v1/admin/backup/${encodeURIComponent(downloadModalBackupId)}/download`, {
        headers: downloadTotpCode.trim() ? { 'x-totp-code': downloadTotpCode.trim() } : {},
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || 'Failed to download backup archive.');
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const fileName = match ? match[1] : `${downloadModalBackupId}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setDownloadModalBackupId(null);
      setDownloadTotpCode('');
    } catch (err: unknown) {
      setRestoreMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Download failed',
      });
    } finally {
      setDownloading(false);
    }
  };

  const openRestoreModal = (backupId: string) => {
    setSelectedBackupId(backupId);
    setConfirmInput('');
    setTotpCode('');
    setRestoreMessage(null);
    setRestoreModalOpen(true);
  };

  const handleExecuteRestore = async () => {
    if (!selectedBackupId) return;
    try {
      setRestoring(true);
      setRestoreMessage(null);
      const res = await fetch(`/api/v1/admin/backup/${encodeURIComponent(selectedBackupId)}/restore`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(totpCode.trim() ? { 'x-totp-code': totpCode.trim() } : {}),
        },
        body: JSON.stringify({
          confirmRestore: confirmInput.trim(),
          createRecoveryPoint: true,
          ...(totpCode.trim() ? { totpCode: totpCode.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || 'Restore failed');
      }
      setRestoreMessage({
        type: 'success',
        text: `System restored successfully from '${selectedBackupId}'. Pre-restore safety recovery point: '${data.recoveryPointId || 'saved'}'.`,
      });
      setRestoreModalOpen(false);
      fetchBackups();
    } catch (err: unknown) {
      setRestoreMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Restore execution error',
      });
    } finally {
      setRestoring(false);
    }
  };

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
  };

  return (
    <div className="space-y-6">
      {/* System Administration Announcement Banner */}
      <div className="bg-gradient-to-r from-blue-900 to-indigo-950 border border-blue-700/50 rounded-xl p-4 text-white shadow-md flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3.5">
          <div className="w-10 h-10 rounded-lg bg-blue-600/40 border border-blue-400/30 flex items-center justify-center text-xl shrink-0">
            ⚙️
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="font-semibold text-sm text-blue-100">Looking for Complete ZIP Portability & Application Reset?</span>
              <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-blue-500/30 text-blue-300 border border-blue-400/30">
                Recommended
              </span>
            </div>
            <p className="text-xs text-blue-200/80 mt-0.5">
              Access the new System Administration & Data Portability Center with multi-stage ZIP restore, validation preview, selective import, and verified reset safety controls.
            </p>
          </div>
        </div>
        <Link
          href="/admin/system"
          className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 bg-blue-500 hover:bg-blue-400 text-white text-xs font-semibold rounded-lg shadow transition shrink-0"
        >
          <span>Open System Administration</span>
          <span>→</span>
        </Link>
      </div>

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Backup & Restore Management</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Administer coordinated backups for PostgreSQL database tables and MinIO document storage
          </p>
        </div>
        <button
          onClick={handleCreateBackup}
          disabled={creating}
          className="flex items-center space-x-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white text-sm font-medium rounded-lg shadow-sm transition"
        >
          {creating ? (
            <>
              <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
              <span>Creating Backup...</span>
            </>
          ) : (
            <>
              <span>💾</span>
              <span>Create Coordinated Backup</span>
            </>
          )}
        </button>
      </div>

      {/* Alert Notifications */}
      {restoreMessage && (
        <div
          className={`p-4 rounded-xl text-sm border ${
            restoreMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {restoreMessage.text}
        </div>
      )}

      {/* Metrics Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
          <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Total Backups
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{backups.length}</div>
          <div className="text-xs text-slate-400 mt-1">Coordinated database & documents</div>
        </div>
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
          <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Latest Snapshot
          </div>
          <div className="text-sm font-medium text-slate-900 mt-1 truncate">
            {backups.length > 0 ? new Date(backups[0].createdAt).toLocaleString() : 'None'}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            {backups.length > 0 ? backups[0].id : 'No backups on record'}
          </div>
        </div>
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
          <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Total Backed Up Size
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1">
            {formatBytes(backups.reduce((acc, b) => acc + (b.totalSizeBytes || 0), 0))}
          </div>
          <div className="text-xs text-slate-400 mt-1">Stored securely in ./backups/</div>
        </div>
      </div>

      {/* Backups Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900 text-sm">Backup Archive History</h2>
          <button
            onClick={fetchBackups}
            className="text-xs text-blue-600 hover:text-blue-800 font-medium"
          >
            ↻ Refresh List
          </button>
        </div>

        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wider font-semibold">
            <tr>
              <th className="py-3 px-4 text-left">Backup ID / Timestamp</th>
              <th className="py-3 px-4 text-left">Database</th>
              <th className="py-3 px-4 text-left">Documents</th>
              <th className="py-3 px-4 text-left">Total Size</th>
              <th className="py-3 px-4 text-left">Integrity</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-400">
                  Loading backup snapshots...
                </td>
              </tr>
            ) : backups.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-400">
                  No backups found. Click &quot;Create Coordinated Backup&quot; to create your first snapshot.
                </td>
              </tr>
            ) : (
              backups.map((b) => {
                const isCurrentVerifying = verifyingId === b.id;
                const vResult = verificationResult?.id === b.id ? verificationResult : null;

                return (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4">
                      <div className="font-mono text-xs font-semibold text-slate-900">{b.id}</div>
                      <div className="text-xs text-slate-400">
                        {new Date(b.createdAt).toLocaleString()}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs font-mono">
                      {formatBytes(b.databaseSizeBytes)}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <div>{b.documentsCount} objects</div>
                      <div className="text-slate-400 font-mono text-[11px]">
                        {formatBytes(b.documentsSizeBytes)}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-slate-900">
                      {formatBytes(b.totalSizeBytes)}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {vResult ? (
                        vResult.isValid ? (
                          <span className="inline-flex items-center text-emerald-600 font-medium">
                            ✓ Verified Valid
                          </span>
                        ) : (
                          <span className="inline-flex items-center text-red-600 font-medium">
                            ✗ Checksum Mismatch
                          </span>
                        )
                      ) : (
                        <button
                          onClick={() => handleVerify(b.id)}
                          disabled={isCurrentVerifying}
                          className="text-xs text-blue-600 hover:text-blue-800 hover:underline"
                        >
                          {isCurrentVerifying ? 'Verifying...' : 'Verify Integrity'}
                        </button>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right space-x-2">
                      <button
                        onClick={() => handleDownload(b.id)}
                        className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded border border-slate-300"
                        title="Download archive bundle"
                      >
                        Download
                      </button>
                      <button
                        onClick={() => openRestoreModal(b.id)}
                        className="px-2.5 py-1 text-xs font-medium text-amber-700 bg-amber-50 hover:bg-amber-100 rounded border border-amber-300"
                        title="Restore system state from this backup"
                      >
                        Restore
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Restore Confirmation Modal */}
      {restoreModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full p-6 border border-slate-200 space-y-4">
            <div className="flex items-center space-x-3 text-amber-600">
              <span className="text-2xl">⚠️</span>
              <h2 className="text-lg font-bold text-slate-900">Confirm System Restore</h2>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 space-y-1.5">
              <p className="font-semibold">Destructive Action Warning:</p>
              <p>
                Restoring will overwrite current database records and document storage with the contents
                of backup <code className="font-bold">{selectedBackupId}</code>.
              </p>
              <p>
                An automatic <strong>pre-restore safety recovery point</strong> will be created before any
                modifications occur.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                To confirm, type <span className="font-mono font-bold text-red-600">RESTORE_CONFIRM</span> in
                the box below:
              </label>
              <input
                type="text"
                value={confirmInput}
                onChange={(e) => setConfirmInput(e.target.value)}
                placeholder="RESTORE_CONFIRM"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                Fresh 6-digit Authenticator Code (TOTP):
              </label>
              <input
                type="text"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="123456"
                maxLength={6}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tracking-widest"
              />
            </div>

            <div className="flex justify-end space-x-3 pt-2">
              <button
                type="button"
                onClick={() => setRestoreModalOpen(false)}
                disabled={restoring}
                className="px-4 py-2 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteRestore}
                disabled={confirmInput !== 'RESTORE_CONFIRM' || restoring}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white text-xs font-medium rounded-lg shadow-sm"
              >
                {restoring ? 'Restoring System...' : 'Proceed with Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Download Backup TOTP Modal */}
      {downloadModalBackupId && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 border border-slate-200 space-y-4">
            <h2 className="text-lg font-bold text-slate-900">Verify Identity to Download Backup</h2>
            <p className="text-xs text-slate-600">
              Enter a fresh 6-digit authenticator code to download <code className="font-mono font-semibold">{downloadModalBackupId}</code>.
            </p>
            <input
              type="text"
              value={downloadTotpCode}
              onChange={(e) => setDownloadTotpCode(e.target.value)}
              placeholder="123456"
              maxLength={6}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tracking-widest text-center"
            />
            <div className="flex justify-end space-x-2">
              <button
                type="button"
                onClick={() => setDownloadModalBackupId(null)}
                disabled={downloading}
                className="px-4 py-2 border border-slate-300 text-slate-700 text-xs rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDownload}
                disabled={downloading}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-xs font-medium rounded-lg"
              >
                {downloading ? 'Downloading...' : 'Verify & Download'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
