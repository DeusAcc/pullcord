// Live data: initial read, Forge Realtime (subscribeGlobal + subscribe-only token), 10 s safety re-read
// (off with ?nopoll=1), 1 s clock tick for timers computed from server opened_at.
import { useCallback, useEffect, useRef, useState } from 'react';
import { realtime } from '@forge/bridge';
import { getRealtime, inForge, NotConfigured } from './api.js';
import { params } from './route.js';

export function useLive(load) {
  const [state, setState] = useState({ status: 'loading' });
  const [rt, setRt] = useState('connecting');
  const offset = useRef(0);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const data = await load();
      if (data && data.serverNow) offset.current = data.serverNow - Date.now();
      setState({ status: 'ready', data, at: Date.now() });
    } catch (e) {
      setState((s) => (e instanceof NotConfigured ? { status: 'unconfigured', reason: e.message }
        : s.status === 'ready' ? { ...s, stale: String(e.message || e) } : { status: 'error', error: String(e.message || e) }));
    } finally { busy.current = false; }
  }, [load]);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (params().get('nopoll') === '1') return undefined;
    const t = setInterval(refresh, 10000);
    return () => clearInterval(t);
  }, [refresh]);

  // Realtime: events are hints {type:'alarm', alarmId, seq} | {type:'reset'}; stale seq ignored, anything new re-reads.
  useEffect(() => {
    if (!inForge()) { setRt('offline'); return undefined; }
    let sub; let dead = false; let renew;
    const seen = new Map();
    const onEvent = (payload, err) => {
      if (err) { setRt('error'); return; }
      const ev = typeof payload === 'string' ? safeJson(payload) : payload;
      setRt('live');
      if (ev && ev.type === 'alarm' && ev.alarmId != null && ev.seq != null) {
        if (ev.seq <= (seen.get(ev.alarmId) ?? 0)) return;
        seen.set(ev.alarmId, ev.seq);
      }
      refresh();
    };
    const connect = async () => {
      try {
        const { channel, token, expiresAt } = await getRealtime();
        if (dead) return;
        if (!channel) { setRt('off'); return; }
        if (sub && sub.unsubscribe) sub.unsubscribe();
        sub = await realtime.subscribeGlobal(channel, onEvent, token ? { token } : undefined);
        if (dead) { sub.unsubscribe?.(); return; }
        setRt('live');
        const exp = expiresAt ? (typeof expiresAt === 'number' ? (expiresAt < 1e12 ? expiresAt * 1000 : expiresAt) : Date.parse(expiresAt)) : 0;
        if (exp) renew = setTimeout(connect, Math.max(30000, exp - Date.now() - 60000));
      } catch { if (!dead) { setRt('error'); renew = setTimeout(connect, 30000); } }
    };
    connect();
    return () => { dead = true; clearTimeout(renew); if (sub && sub.unsubscribe) sub.unsubscribe(); };
  }, [refresh]);

  return { ...state, rt, refresh, serverNow: () => Date.now() + offset.current };
}

export function useTick(ms = 1000) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
}

const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

export const toMs = (v) => (typeof v === 'number' ? v : Date.parse(v));
// The one duration of a stop on every screen: opened -> resolved (or -> now while it runs), from server instants.
export const stopMs = (a, now) => Math.max(0, toMs(a.resolvedAt ?? now) - toMs(a.openedAt));
// The one duration format on every screen: mm:ss, h:mm:ss past the hour.
export function fmtTimer(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
}
export const fmtClock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
