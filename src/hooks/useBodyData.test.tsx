// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useBodyData } from './useBodyData';
import { readImportFile } from '../lib/io';
import { emptyData } from '../lib/storage';
import type { AppData, Exercise } from '../types';

/*
 * 読み込んだあとの獲得日。**ファイルから読めていても、state へ流し込むときに落ちうる**ので、
 * `io.test.ts` の往復とは別に、流し込んだ結果で押さえる。
 * 落ちると、獲っている実績がすべて今日の日付で書き直される（いつ獲ったかは戻らない）。
 */
const withBadges = (badgesEarnedAt: AppData['badgesEarnedAt']): AppData => ({
  ...emptyData(),
  // 1 日記録してあるので 'streak-1' は獲っている
  entries: {
    '2026-03-10': {
      am: { weight: 70, bodyFat: 18, waist: null },
      pm: { weight: null, bodyFat: null, waist: null },
    },
  },
  badgesEarnedAt,
});

async function importInto(current: AppData, file: unknown, mode: 'merge' | 'replace') {
  const payload = await readImportFile(new File([JSON.stringify(file)], 'bodymake.json'));
  const { result } = renderHook(() => useBodyData(current));
  act(() => result.current.importData(payload, mode));
  return result.current.data.badgesEarnedAt;
}

describe('バックアップを読み込んだあとの実績の獲得日', () => {
  it('置き換えるときは、ファイルの日付になる', async () => {
    const after = await importInto(
      withBadges({ 'streak-1': '2026-05-01' }),
      withBadges({ 'streak-1': '2026-03-10' }),
      'replace',
    );
    expect(after['streak-1']).toBe('2026-03-10');
  });

  it('足すときは、両方にあれば早いほうを残し、片方だけのものも残す', async () => {
    const after = await importInto(
      withBadges({ 'streak-1': '2026-03-10', 'days-7': '2026-03-20', 'streak-3': '2026-04-01' }),
      withBadges({ 'streak-1': '2026-05-01', 'days-7': '2026-03-16', 'streak-7': '2026-04-02' }),
      'merge',
    );
    expect(after).toMatchObject({
      'streak-1': '2026-03-10',
      'days-7': '2026-03-16',
      'streak-3': '2026-04-01',
      'streak-7': '2026-04-02',
    });
  });

  it.each(['merge', 'replace'] as const)(
    '獲得日を持たないファイルなら、いまの日付を残す（%s）',
    async (mode) => {
      const { badgesEarnedAt: _, ...old } = withBadges({});
      const after = await importInto(withBadges({ 'streak-1': '2026-03-10' }), old, mode);
      expect(after['streak-1']).toBe('2026-03-10');
    },
  );
});

/*
 * 種目のレビュー用の 3 項目（軸荷重・1 セットの時間・繰り返すか）。
 * 古い版のデータはカタログから引き直す決まりなので、**流し込むときに古い版と名乗ると、
 * 自分で決めた値がカタログの値へ戻る。**カタログの既定と逆の値を入れて押さえる。
 */
describe('バックアップを読み込んだあとの種目の設定', () => {
  const squat = (over: Partial<Exercise>): Exercise => ({
    id: 'ex_squat',
    name: 'スクワット',
    group: 'legs',
    subGroups: [],
    loadMode: 'standard',
    repUnit: 'reps',
    bodyweightFactor: null,
    rmDivisor: 33.3,
    goal: null,
    order: 0,
    shelf: 'listed',
    axial: false,
    minutesPerSet: 7,
    repeated: false,
    ...over,
  });
  const mine = { axial: false, minutesPerSet: 7, repeated: false };

  async function exerciseAfter(current: AppData, file: unknown, mode: 'merge' | 'replace') {
    const payload = await readImportFile(new File([JSON.stringify(file)], 'bodymake.json'));
    const { result } = renderHook(() => useBodyData(current));
    act(() => result.current.importData(payload, mode));
    return result.current.data.exercises.find((e) => e.id === 'ex_squat');
  }

  it('置き換えるときは、ファイルで決めた値になる', async () => {
    const file = { ...emptyData(), exercises: [squat({})] };
    expect(await exerciseAfter(emptyData(), file, 'replace')).toMatchObject(mine);
  });

  it('足すときは、いま決めてある値を残す', async () => {
    const current = { ...emptyData(), exercises: [squat({})] };
    const file = { ...emptyData(), exercises: [squat({ axial: true, minutesPerSet: 3 })] };
    expect(await exerciseAfter(current, file, 'merge')).toMatchObject(mine);
  });

  it('古い版のファイルは、これまでどおりカタログから引き直す', async () => {
    const file = { ...emptyData(), version: 3, exercises: [squat({})] };
    expect(await exerciseAfter(emptyData(), file, 'replace')).toMatchObject({
      axial: true,
      repeated: true,
    });
  });
});
