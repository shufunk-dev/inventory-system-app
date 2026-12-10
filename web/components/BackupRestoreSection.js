'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  HardDriveDownload,
  UploadCloud,
  Database,
  Image as ImageIcon,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Trash2
} from 'lucide-react';
import { CHUNK_THRESHOLD_BYTES, uploadFileInChunks } from '@/lib/chunkedUpload';

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

export default function BackupRestoreSection() {
  const router = useRouter();
  const fileInputRef = useRef(null);

  const [stats, setStats] = useState(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [isDownloading, setIsDownloading] = useState(false);

  const [selectedFile, setSelectedFile] = useState(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [restoreStatus, setRestoreStatus] = useState(''); // '' | 'uploading' | 'processing'
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');
  const [isClearing, setIsClearing] = useState(false);

  const fetchStats = async () => {
    setLoadingStats(true);
    try {
      const res = await fetch('/api/admin/backup/info');
      if (res.ok) {
        const data = await res.json();
        setStats(data);
      }
    } catch (e) {
      console.error('Failed to load backup stats:', e);
    } finally {
      setLoadingStats(false);
    }
  };

  useEffect(() => {
    fetchStats();
  }, []);

  const handleDownloadBackup = (scope = 'full') => {
    setIsDownloading(true);
    setError('');
    setSuccessMsg('');
    // Native browser download streams directly to disk
    window.location.href = scope === 'settings'
      ? '/api/admin/backup/export?scope=settings'
      : '/api/admin/backup/export';
    setTimeout(() => setIsDownloading(false), 3000);
  };

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0];
    setError('');
    setSuccessMsg('');
    if (file) {
      setSelectedFile(file);
    }
  };

  const handleRestore = async () => {
    if (!selectedFile || isRestoring) return;

    const confirmed = window.confirm(
      `Are you sure you want to restore from "${selectedFile.name}"?\n\nThis will replace your current database(s) and settings with the contents of this backup.`
    );
    if (!confirmed) return;

    setIsRestoring(true);
    setUploadProgress(0);
    setRestoreStatus('uploading');
    setError('');
    setSuccessMsg('');

    const applySuccess = (data) => {
      if (data.restoreType === 'settings') {
        setSuccessMsg(
          `Settings restored! Applied ${data.restoredSettingsCount || 0} setting(s), ${data.restoredStoresCount || 0} store(s), ${data.restoredCategoriesCount || 0} category(s), and ${data.restoredPhotos || 0} logo file(s).`
        );
      } else {
        setSuccessMsg(
          `Restore complete! Restored ${data.restoredDatabases?.length || 0} database(s) and ${data.restoredPhotos || 0} photo(s).`
        );
      }
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      fetchStats();
      router.refresh();
      setTimeout(() => {
        window.location.reload();
      }, 1200);
    };

    if (selectedFile.size > CHUNK_THRESHOLD_BYTES) {
      try {
        const chunkUploadId = await uploadFileInChunks(selectedFile, (pct) => {
          setUploadProgress(pct);
          if (pct >= 100) setRestoreStatus('processing');
        });
        setRestoreStatus('processing');
        const res = await fetch('/api/admin/backup/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chunkUploadId })
        });
        const data = await res.json();
        setIsRestoring(false);
        setRestoreStatus('');
        if (res.ok && data.success) {
          applySuccess(data);
        } else {
          setError(data.error || 'Failed to restore backup archive.');
        }
      } catch (err) {
        setIsRestoring(false);
        setRestoreStatus('');
        setError(err.message || 'Network error while uploading backup archive.');
      }
      return;
    }

    const formData = new FormData();
    formData.append('file', selectedFile);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/backup/restore', true);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const pct = Math.round((event.loaded / event.total) * 100);
        setUploadProgress(pct);
        if (pct >= 100) {
          setRestoreStatus('processing');
        }
      }
    };

    xhr.onload = () => {
      setIsRestoring(false);
      setRestoreStatus('');
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && data.success) {
          applySuccess(data);
        } else {
          setError(data.error || 'Failed to restore backup archive.');
        }
      } catch (e) {
        setError('Server returned an unexpected response during restore.');
      }
    };

    xhr.onerror = () => {
      setIsRestoring(false);
      setRestoreStatus('');
      setError('Network error while uploading backup archive.');
    };

    xhr.send(formData);
  };

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-2xl p-6 mb-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h2 className="text-xl font-bold text-white flex items-center gap-2.5">
            <HardDriveDownload className="w-5 h-5 text-cyan-400" />
            Full System Backup &amp; Server Migration
          </h2>
          <p className="text-sm text-gray-400 mt-1">
            Export every database, booth inventory, setting, and uploaded photo into one portable <code className="text-cyan-300">.zip</code> to migrate between Raspberry Pi, desktop, or cloud servers.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchStats}
          disabled={loadingStats}
          className="self-start sm:self-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
          Refresh Size
        </button>
      </div>

      {/* Live Storage Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <div className="bg-gray-950/70 border border-gray-800 rounded-xl p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-blue-500/10 text-blue-400">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs text-gray-400 uppercase font-bold">Databases</p>
            <p className="text-lg font-bold text-white">
              {loadingStats ? '...' : `${stats?.databaseCount || 0} file(s)`}
            </p>
            <p className="text-xs text-gray-500 font-mono">
              {loadingStats ? '...' : formatBytes(stats?.databaseBytes)}
            </p>
          </div>
        </div>

        <div className="bg-gray-950/70 border border-gray-800 rounded-xl p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-emerald-500/10 text-emerald-400">
            <ImageIcon className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs text-gray-400 uppercase font-bold">Uploaded Photos</p>
            <p className="text-lg font-bold text-white">
              {loadingStats ? '...' : `${stats?.photoCount || 0} file(s)`}
            </p>
            <p className="text-xs text-gray-500 font-mono">
              {loadingStats ? '...' : formatBytes(stats?.photoBytes)}
            </p>
          </div>
        </div>

        <div className="bg-gray-950/70 border border-gray-800 rounded-xl p-4 flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-cyan-500/10 text-cyan-400">
            <HardDriveDownload className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs text-gray-400 uppercase font-bold">Est. Archive Size</p>
            <p className="text-lg font-bold text-cyan-400 font-mono">
              {loadingStats ? '...' : formatBytes(stats?.totalBytes)}
            </p>
            <p className="text-xs text-gray-500">Streamed directly to disk</p>
          </div>
        </div>
      </div>

      {/* Alerts */}
      {error && (
        <div className="mb-5 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="mb-5 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Export + Restore Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Export Card */}
        <div className="bg-gray-950/60 border border-gray-800 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <h3 className="font-bold text-white mb-1">1. Export Backup</h3>
            <p className="text-xs text-gray-400 mb-4 leading-relaxed">
              Download a full backup (all items, databases, and photos) or a lightweight Settings &amp; Stores backup (API keys, store profiles, logos, and categories only—ideal if you&apos;re re-uploading photo ZIPs separately).
            </p>
          </div>
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => handleDownloadBackup('settings')}
              disabled={isDownloading}
              className="w-full flex items-center justify-center gap-2 bg-gray-800 hover:bg-gray-700 text-cyan-300 font-bold py-2.5 px-5 rounded-xl border border-cyan-500/30 transition-all disabled:opacity-60 text-sm"
            >
              <HardDriveDownload className="w-4 h-4" />
              <span>Download Settings &amp; Stores Only (.zip)</span>
            </button>
            <button
              type="button"
              onClick={() => handleDownloadBackup('full')}
              disabled={isDownloading}
              className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white font-bold py-3 px-5 rounded-xl transition-all shadow-lg disabled:opacity-60"
            >
              {isDownloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <HardDriveDownload className="w-4 h-4" />}
              <span>{isDownloading ? 'Starting Download...' : 'Download Full Backup (.zip)'}</span>
            </button>
          </div>
        </div>

        {/* Restore Card */}
        <div className="bg-gray-950/60 border border-gray-800 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <h3 className="font-bold text-white mb-1">2. Restore / Migrate from Backup</h3>
            <p className="text-xs text-gray-400 mb-3 leading-relaxed">
              Upload a backup <code className="text-gray-300">.zip</code> from another server to restore all items, categories, settings, booths, and photos.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip"
              onChange={handleFileSelect}
              disabled={isRestoring}
              className="block w-full text-xs text-gray-400 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-gray-800 file:text-gray-200 hover:file:bg-gray-700 mb-3 cursor-pointer"
            />
          </div>

          {isRestoring && (
            <div className="mb-3">
              <div className="flex justify-between text-xs text-gray-400 mb-1">
                <span>{restoreStatus === 'processing' ? 'Restoring databases & photos...' : 'Uploading backup...'}</span>
                <span className="font-mono">{uploadProgress}%</span>
              </div>
              <div className="w-full h-2 bg-gray-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-200"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleRestore}
            disabled={!selectedFile || isRestoring}
            className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-800 disabled:text-gray-500 text-white font-bold py-3 px-5 rounded-xl transition-all"
          >
            {isRestoring ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
            <span>{isRestoring ? 'Restoring...' : 'Restore Full Backup'}</span>
          </button>
        </div>
      </div>

      {/* Clear All Items (Keep Settings) */}
      <div className="mt-6 bg-red-950/20 border border-red-900/50 rounded-xl p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h3 className="font-bold text-red-300 flex items-center gap-2 mb-1">
              <Trash2 className="w-4 h-4 text-red-400" />
              3. Clear All Inventory Items (Keep Settings)
            </h3>
            <p className="text-xs text-gray-400 leading-relaxed">
              Removes all items and their uploaded photos from the active store while keeping your store name, API keys, license key, categories, users, and sales history intact.
            </p>
          </div>
          {!showClearConfirm && (
            <button
              type="button"
              onClick={() => {
                setError('');
                setSuccessMsg('');
                setClearConfirmText('');
                setShowClearConfirm(true);
              }}
              className="shrink-0 flex items-center justify-center gap-2 bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-300 font-bold py-2.5 px-4 rounded-xl text-xs transition-all cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Clear All Items...</span>
            </button>
          )}
        </div>

        {showClearConfirm && (
          <div className="mt-4 pt-4 border-t border-red-900/40 flex flex-col sm:flex-row sm:items-center gap-3">
            <input
              type="text"
              value={clearConfirmText}
              onChange={(e) => setClearConfirmText(e.target.value)}
              placeholder='Type DELETE ALL to confirm'
              disabled={isClearing}
              className="flex-1 bg-gray-950 border border-red-800/60 text-white rounded-xl px-3.5 py-2 text-xs focus:outline-none focus:border-red-500"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  setIsClearing(true);
                  setError('');
                  setSuccessMsg('');
                  try {
                    const res = await fetch('/api/item/clear-all', {
                      method: 'DELETE',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ confirm: clearConfirmText.trim() })
                    });
                    const data = await res.json();
                    if (!res.ok) {
                      throw new Error(data.error || 'Failed to clear items');
                    }
                    setSuccessMsg(
                      `Deleted ${data.deletedCount} item(s) and ${data.deletedImages} photo(s). All settings, API keys, and categories were preserved.`
                    );
                    setShowClearConfirm(false);
                    setClearConfirmText('');
                    await fetchStats();
                    router.refresh();
                  } catch (e) {
                    setError(e.message || 'Failed to clear items.');
                  } finally {
                    setIsClearing(false);
                  }
                }}
                disabled={clearConfirmText.trim() !== 'DELETE ALL' || isClearing}
                className="flex items-center justify-center gap-2 bg-red-600 hover:bg-red-500 disabled:bg-gray-800 disabled:text-gray-500 text-white font-bold py-2 px-4 rounded-xl text-xs transition-all cursor-pointer"
              >
                {isClearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{isClearing ? 'Deleting...' : 'Permanently Delete All Items'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowClearConfirm(false);
                  setClearConfirmText('');
                }}
                disabled={isClearing}
                className="py-2 px-3 rounded-xl text-xs font-semibold text-gray-400 hover:text-white bg-gray-800 hover:bg-gray-700 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
