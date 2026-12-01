import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { get } from './api';
import type { Tone } from '../ui/core';

export type MarketStatus = 'open' | 'pre' | 'post' | 'break' | 'closed' | 'holiday';
export type PhaseKind = 'regular' | 'pre' | 'post';
export interface MarketHoliday { day: string; kind: 'closed' | 'early'; close?: string; name: string; custom?: boolean }
export interface MarketBrief {
  id: string; name: string; status: MarketStatus; open: boolean; label: string;
  nextOpen: number | null; nextClose: number | null; holiday: { name: string; kind: string; close: string | null } | null;
}
export interface MarketInfo extends MarketBrief {
  short: string; country: string; timezone: string; type: 'exchange' | 'otc' | 'crypto' | 'reference'; note: string | null;
  today: { day: string; holiday: MarketHoliday | null; sessions: { kind: PhaseKind; from: number; to: number; local: string }[] };
  dayBar: { from: number; to: number; parts: { kind: PhaseKind; from: number; to: number }[] };
  symbols: number; holidayCoverage: 'rules' | 'table' | 'none'; upcoming: MarketHoliday[];
}
export interface MarketsResponse { time: number; items: MarketInfo[]; custom: number; warnings: { market: string; message: string }[] }

export function useMarkets() {
  return useQuery({ queryKey: ['markets'], queryFn: () => get<MarketsResponse>('/api/markets'), refetchInterval: 30_000, staleTime: 15_000 });
}

/** Her 30 sn yeniden çizim (geri sayımlar için) */
export function useNow(every = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t); }, [every]);
  return now;
}

export const statusTone = (s: MarketStatus): Tone => (s === 'open' ? 'good' : s === 'pre' || s === 'post' ? 'info' : s === 'break' ? 'warn' : s === 'holiday' ? 'warn' : 'muted');

/** "45 dk", "2 sa 15 dk", "3 gün" */
export function countdown(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return 'birkaç saniye';
  if (m < 60) return `${m} dk`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} sa ${m % 60} dk` : `${h} sa`;
  const d = Math.floor(h / 24);
  return h % 24 && d < 3 ? `${d} gün ${h % 24} sa` : `${d} gün`;
}

const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat('tr-TR', { weekday: 'long' });
const dayMonth = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short' });
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** "bugün 10:00", "yarın 09:40", "Pazartesi 17:00", "3 Ara 10:00" (tarayıcı saatiyle) */
export function when(ms: number, now = Date.now()) {
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / 86_400_000);
  const t = clock.format(ms);
  if (days === 0) return `bugün ${t}`;
  if (days === 1) return `yarın ${t}`;
  if (days > 1 && days < 7) return `${weekday.format(ms)} ${t}`;
  return `${dayMonth.format(ms)} ${t}`;
}
export const clockOf = (ms: number) => clock.format(ms);

/** Durumun altına yazılacak kısa açıklama: geri sayım ya da bir sonraki açılış */
export function marketHint(m: MarketBrief & { type?: string }, now = Date.now()): string {
  if (m.type === 'reference') return m.status === 'holiday' ? `Tatil · ${m.holiday?.name ?? ''}` : 'Her iş günü 15:30 civarında yayımlanır';
  if (m.status === 'open') {
    if (!m.nextClose) return '7 gün 24 saat açık';
    const left = m.nextClose - now;
    return left < 12 * 3_600_000 ? `Kapanışa ${countdown(left)}` : `Kapanış: ${when(m.nextClose, now)}`;
  }
  if (!m.nextOpen) return m.label;
  const left = m.nextOpen - now;
  const prefix = m.status === 'break' ? 'Devam' : 'Açılış';
  const tail = left < 6 * 3_600_000 ? `${m.status === 'break' ? 'Devama' : 'Açılışa'} ${countdown(left)}` : `${prefix}: ${when(m.nextOpen, now)}`;
  return m.status === 'holiday' && m.holiday ? `${m.holiday.name} · ${tail}` : tail;
}

export const KIND_LABEL: Record<PhaseKind, string> = { regular: 'Normal seans', pre: 'Seans öncesi / açılış', post: 'Seans sonrası / kapanış' };
