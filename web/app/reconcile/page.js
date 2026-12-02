'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  ScanBarcode,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Store,
  RotateCcw,
  Volume2,
  VolumeX,
  ArrowRight,
  PackageCheck,
  DollarSign,
  Tag,
  Loader2
} from 'lucide-react';

export default function ReconcilePage() {
  const [barcodeInput, setBarcodeInput] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [soldItems, setSoldItems] = useState([]);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [lastFeedback, setLastFeedback] = useState(null); // { type: 'success' | 'warning' | 'error', message, item? }
  const [alreadySoldPrompt, setAlreadySoldPrompt] = useState(null); // { barcode, item }

  const inputRef = useRef(null);

  const loadTodaySold = async () => {
    try {
      const res = await fetch('/api/reconcile');
      if (res.ok) {
        const data = await res.json();
        setSoldItems(data.soldItems || []);
      }
    } catch (e) {
      console.error('Failed to load today reconciliation:', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadTodaySold();
    inputRef.current?.focus();
  }, []);

  // Re-focus scanner input after actions so rapid-fire scanning never loses focus
  const focusScanner = () => {
    setTimeout(() => {
      inputRef.current?.focus();
    }, 50);
  };

  const playTone = (type) => {
    if (!soundEnabled || typeof window === 'undefined') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (type === 'success') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.08);
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.2);
      } else if (type === 'warning') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(440, ctx.currentTime);
        osc.frequency.setValueAtTime(349.23, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.28);
      } else {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(220, ctx.currentTime);
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.25);
      }
    } catch (e) {
      // Ignore audio restrictions
    }
  };

  const submitBarcode = async (codeToScan, allowAlreadySold = false) => {
    const cleanCode = String(codeToScan || '').trim();
    if (!cleanCode || isScanning) return;

    setIsScanning(true);
    setAlreadySoldPrompt(null);

    try {
      const res = await fetch('/api/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ barcode: cleanCode, allowAlreadySold })
      });

      const data = await res.json();

      if (!res.ok) {
        playTone('error');
        setLastFeedback({
          type: 'error',
          message: data.error || `Barcode "${cleanCode}" not found.`
        });
        return;
      }

      if (data.status === 'already_sold') {
        playTone('warning');
        setAlreadySoldPrompt({ barcode: cleanCode, item: data.item });
        setLastFeedback({
          type: 'warning',
          message: `"${data.item.name}" (${data.item.storeName}) is already marked as SOLD.`,
          item: data.item
        });
        return;
      }

      if (data.status === 'marked_sold') {
        playTone('success');
        setSoldItems(prev => [data.item, ...prev]);
        setLastFeedback({
          type: 'success',
          message: `Marked Sold: ${data.item.name}`,
          item: data.item
        });
      }
    } catch (e) {
      playTone('error');
      setLastFeedback({
        type: 'error',
        message: 'Network error while processing barcode.'
      });
    } finally {
      setIsScanning(false);
      setBarcodeInput('');
      focusScanner();
    }
  };

  const handleFormSubmit = (e) => {
    e.preventDefault();
    submitBarcode(barcodeInput, false);
  };

  const handleUndo = async (item, index) => {
    try {
      const res = await fetch('/api/reconcile', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: item.id,
          storeId: item.storeId,
          price: item.finalPrice
        })
      });

      if (res.ok) {
        setSoldItems(prev => prev.filter((_, i) => i !== index));
        setLastFeedback({
          type: 'warning',
          message: `Undid sale for "${item.name}". Item restored to active inventory.`
        });
      }
    } catch (e) {
      console.error('Undo failed:', e);
    } finally {
      focusScanner();
    }
  };

  // Compute live per-booth summary from soldItems
  const storeSummaryMap = new Map();
  let grandTotalRevenue = 0;

  for (const item of soldItems) {
    const price = parseFloat(item.finalPrice || 0) || 0;
    grandTotalRevenue += price;
    if (!storeSummaryMap.has(item.storeId)) {
      storeSummaryMap.set(item.storeId, {
        storeId: item.storeId,
        storeName: item.storeName,
        boothNumber: item.boothNumber,
        count: 0,
        totalAmount: 0
      });
    }
    const entry = storeSummaryMap.get(item.storeId);
    entry.count += 1;
    entry.totalAmount += price;
  }

  const storeSummaries = Array.from(storeSummaryMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);

  return (
    <main className="min-h-screen bg-[#0a0a0a] text-white py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <div className="p-2.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                <ScanBarcode className="w-7 h-7" />
              </div>
              <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-emerald-400 to-cyan-400">
                End-of-Day Barcode Reconciliation
              </h1>
            </div>
            <p className="text-gray-400 text-sm sm:text-base max-w-2xl">
              Scan an unsorted pile of sold item tags from any booth. The system automatically routes each barcode to the right vendor, marks the item sold, and updates their sales report.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSoundEnabled(prev => !prev);
                focusScanner();
              }}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border transition-all ${
                soundEnabled
                  ? 'bg-gray-900 border-gray-700 text-emerald-400 hover:bg-gray-800'
                  : 'bg-gray-900 border-gray-800 text-gray-500 hover:text-gray-300'
              }`}
              title={soundEnabled ? 'Mute scanner beeps' : 'Enable scanner beeps'}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              <span>{soundEnabled ? 'Sound On' : 'Muted'}</span>
            </button>

            <Link
              href="/admin"
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-gray-900 hover:bg-gray-800 border border-gray-700 text-gray-200 transition-all"
            >
              <span>Sales Reports</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>

        {/* Rapid-Fire Scanner Input Card */}
        <div className="bg-gradient-to-br from-gray-900/90 to-gray-950 border border-gray-800 rounded-3xl p-6 shadow-2xl">
          <form onSubmit={handleFormSubmit} className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <ScanBarcode className="absolute left-4 top-1/2 -translate-y-1/2 w-6 h-6 text-emerald-400 pointer-events-none" />
              <input
                ref={inputRef}
                type="text"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                placeholder="Scan barcode tag or type Item ID and press Enter..."
                autoFocus
                className="w-full bg-black/60 border-2 border-gray-700 focus:border-emerald-500 rounded-2xl pl-14 pr-4 py-4 text-lg font-mono text-white placeholder-gray-500 focus:outline-none transition-colors shadow-inner"
              />
            </div>
            <button
              type="submit"
              disabled={isScanning || !barcodeInput.trim()}
              className="px-8 py-4 rounded-2xl font-bold text-white bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg flex items-center justify-center gap-2 shrink-0"
            >
              {isScanning ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Scanning...</span>
                </>
              ) : (
                <>
                  <PackageCheck className="w-5 h-5" />
                  <span>Mark Sold</span>
                </>
              )}
            </button>
          </form>

          {/* Live Scan Feedback Banner */}
          {lastFeedback && (
            <div
              className={`mt-4 p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in duration-150 ${
                lastFeedback.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : lastFeedback.type === 'warning'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              }`}
            >
              <div className="flex items-center gap-3">
                {lastFeedback.type === 'success' && <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />}
                {lastFeedback.type === 'warning' && <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />}
                {lastFeedback.type === 'error' && <XCircle className="w-5 h-5 text-rose-400 shrink-0" />}

                <div>
                  <p className="font-semibold text-sm sm:text-base">{lastFeedback.message}</p>
                  {lastFeedback.item && (
                    <p className="text-xs opacity-80 mt-0.5 flex flex-wrap items-center gap-2">
                      <span className="font-bold">
                        {lastFeedback.item.boothNumber ? `Booth #${lastFeedback.item.boothNumber} · ` : ''}
                        {lastFeedback.item.storeName}
                      </span>
                      <span>•</span>
                      <span className="font-mono">${parseFloat(lastFeedback.item.finalPrice || 0).toFixed(2)}</span>
                      {lastFeedback.item.hasSale && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[11px] font-bold">
                          Sale: {lastFeedback.item.promotionName}
                        </span>
                      )}
                    </p>
                  )}
                </div>
              </div>

              {alreadySoldPrompt && (
                <button
                  type="button"
                  onClick={() => submitBarcode(alreadySoldPrompt.barcode, true)}
                  className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-gray-950 font-bold text-xs shrink-0 transition-colors"
                >
                  Count +1 Anyway
                </button>
              )}
            </div>
          )}
        </div>

        {/* Booth Breakdown Summary */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-gray-200 flex items-center gap-2">
              <Store className="w-5 h-5 text-cyan-400" />
              Today&apos;s Breakdown by Booth
            </h2>
            <div className="flex items-center gap-4 text-sm">
              <span className="text-gray-400">
                Total Scanned: <strong className="text-white">{soldItems.length}</strong>
              </span>
              <span className="text-gray-400">
                Total Sales: <strong className="text-emerald-400 font-mono">${grandTotalRevenue.toFixed(2)}</strong>
              </span>
            </div>
          </div>

          {storeSummaries.length === 0 ? (
            <div className="bg-gray-900/40 border border-gray-800/80 rounded-2xl p-6 text-center text-gray-500 text-sm">
              No barcodes scanned yet today. Scan your first tag above to see booth totals appear here automatically.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {storeSummaries.map((store) => (
                <div
                  key={store.storeId}
                  className="bg-gray-900/70 border border-gray-800 rounded-2xl p-4 flex items-center justify-between hover:border-cyan-500/40 transition-colors"
                >
                  <div className="min-w-0 pr-3">
                    <div className="flex items-center gap-2">
                      {store.boothNumber && (
                        <span className="px-2 py-0.5 text-[11px] font-bold rounded-md bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                          Booth #{store.boothNumber}
                        </span>
                      )}
                      <h3 className="font-bold text-white truncate">{store.storeName}</h3>
                    </div>
                    <p className="text-xs text-gray-400 mt-1">
                      {store.count} {store.count === 1 ? 'item' : 'items'} sold today
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xl font-black font-mono text-emerald-400">
                      ${store.totalAmount.toFixed(2)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Scanned Items Log */}
        <div className="bg-gray-900/50 border border-gray-800 rounded-3xl overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-800 flex items-center justify-between bg-gray-900/80">
            <h2 className="font-bold text-gray-200 flex items-center gap-2">
              <Tag className="w-4 h-4 text-emerald-400" />
              Scanned Sold Items ({soldItems.length})
            </h2>
            <span className="text-xs text-gray-500">Most recent first</span>
          </div>

          {isLoading ? (
            <div className="p-12 flex items-center justify-center text-gray-400 gap-2">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>Loading today&apos;s scans...</span>
            </div>
          ) : soldItems.length === 0 ? (
            <div className="p-12 text-center text-gray-500 text-sm">
              Ready to scan! Point your barcode scanner at the first sold tag.
            </div>
          ) : (
            <div className="divide-y divide-gray-800/70">
              {soldItems.map((item, idx) => (
                <div
                  key={`${item.id}-${item.soldAt}-${idx}`}
                  className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-gray-900/60 transition-colors"
                >
                  <div className="flex items-center gap-4 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-gray-800 border border-gray-700 overflow-hidden shrink-0 flex items-center justify-center">
                      {item.imagePath ? (
                        <img src={item.imagePath} alt={item.name} className="w-full h-full object-cover" />
                      ) : (
                        <PackageCheck className="w-5 h-5 text-emerald-400" />
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-white truncate">{item.name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-cyan-500/10 text-cyan-300 border border-cyan-500/20">
                          {item.boothNumber ? `Booth #${item.boothNumber} · ` : ''}
                          {item.storeName}
                        </span>
                        {item.hasSale && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/10 text-amber-300 border border-amber-500/20">
                            {item.promotionName}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 text-xs text-gray-400 mt-1 font-mono">
                        <span>{item.barcode}</span>
                        {item.soldAt && (
                          <span>
                            • {new Date(item.soldAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                    <div className="text-right">
                      <div className="font-mono font-bold text-emerald-400 flex items-center gap-1">
                        <DollarSign className="w-3.5 h-3.5" />
                        {parseFloat(item.finalPrice || 0).toFixed(2)}
                      </div>
                      {item.hasSale && item.originalPrice > item.finalPrice && (
                        <div className="text-[11px] text-gray-500 line-through font-mono">
                          ${parseFloat(item.originalPrice).toFixed(2)}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleUndo(item, idx)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-gray-400 hover:text-amber-300 bg-gray-800/80 hover:bg-amber-500/10 border border-gray-700 hover:border-amber-500/30 transition-all"
                      title="Undo this scan and restore item to inventory"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Undo</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
