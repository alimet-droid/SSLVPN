import React, { useMemo, useState } from 'react';
import { Clock, Trash2 } from 'lucide-react';
import type { ConnectionAction, ConnectionLog } from '../types/vpn';
import { ACTION_LABELS } from '../types/vpn';

interface ConnectionHistoryViewProps {
  logs: ConnectionLog[];
  onDeleteLog: (logId: string) => Promise<void>;
}

type HistoryFilter = 'all' | 'sessions' | 'probes' | 'bypass';

function formatDateTime(ms: number): string {
  return new Intl.DateTimeFormat('tr-TR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

function formatSec(sec: number): string {
  if (sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m === 0) return `${s} sn`;
  return `${m} dk ${s} sn`;
}

function actionTone(action: ConnectionAction): string {
  switch (action) {
    case 'connected':
    case 'probe_ok':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'probe_fail':
      return 'text-red-700 dark:text-red-400';
    case 'bypassed_network':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-slate-700 dark:text-slate-300';
  }
}

export const ConnectionHistoryView: React.FC<ConnectionHistoryViewProps> = ({
  logs,
  onDeleteLog,
}) => {
  const [filter, setFilter] = useState<HistoryFilter>('all');

  const filteredLogs = useMemo(() => {
    return logs.filter((item) => {
      if (filter === 'all') return true;
      if (filter === 'sessions') {
        return item.action === 'connected' || item.action === 'disconnected' || item.action === 'launched_android';
      }
      if (filter === 'probes') {
        return item.action === 'probe_ok' || item.action === 'probe_fail';
      }
      return item.action === 'bypassed_network';
    });
  }, [logs, filter]);

  const totalSessionMinutes = useMemo(() => {
    const secs = logs.reduce((acc, item) => acc + (item.durationSec || 0), 0);
    return Math.round(secs / 60);
  }, [logs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            Bağlantı ve Test Geçmişi
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Son {logs.length} kayıt · Toplam oturum süresi{' '}
            <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
              {totalSessionMinutes} dk
            </span>
          </p>
        </div>

        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 w-fit">
          {[
            { id: 'all', label: 'Tümü' },
            { id: 'sessions', label: 'Oturumlar' },
            { id: 'probes', label: 'Sunucu Testi' },
            { id: 'bypass', label: 'Pas Geçilen' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id as HistoryFilter)}
              className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-white dark:bg-[#1F2937] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {filteredLogs.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-10 text-center">
          <Clock className="w-7 h-7 mx-auto text-slate-400" />
          <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-200">
            Bu filtrede henüz kayıt yok
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            VPN açıp kapattığınızda, sunucu testi yaptığınızda veya güvenilen ağda pas geçildiğinde burada listelenir.
          </p>
        </div>
      ) : (
        <div className="rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredLogs.map((log) => (
              <div
                key={log.id}
                className="px-5 py-4 flex items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className={`text-sm font-semibold ${actionTone(log.action)}`}>
                      {ACTION_LABELS[log.action]}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {log.profileName}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span>
                      {log.host}:{log.port}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDateTime(log.createdAtMs)}</span>
                    {log.durationSec > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Süre: {formatSec(log.durationSec)}</span>
                      </>
                    )}
                    {log.latencyMs > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{log.latencyMs} ms</span>
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onDeleteLog(log.id)}
                  aria-label="Kaydı sil"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
