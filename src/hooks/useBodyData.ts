import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeBadges } from '../lib/badges';
import type { computeBadgeFacts } from '../lib/badgeFacts';
import { useToday } from './useToday';
import { emptyDay, isBlankDay } from '../lib/derive';
import { createDeriveCache, deriveAll } from '../lib/incremental';
import { isCardio } from '../lib/exerciseCatalog';
import {
  DATA_VERSION,
  PRESET_NAME_MAX,
  demoSeed,
  emptyData,
  flushSave,
  sanitizeData,
  saveData,
} from '../lib/storage';
import {
  buildSessions,
  buildWeeklySets,
  computeTrainingStats,
  exerciseGoals,
} from '../lib/training';
import { buildCheckHistory } from '../lib/check';
import { newId } from '../lib/id';
import { moveRecords as moveWorkoutRecords, planMove } from '../lib/move';
import { useT } from '../lib/i18n';
import type { OnConflict } from '../lib/move';
import type { ImportPayload } from '../lib/io';
import type {
  AppData,
  CardioSet,
  DailyPoint,
  Projection,
  Stats,
  WeekPoint,
  CheckSettings,
  Entries,
  Exercise,
  GroupTarget,
  Measurement,
  MuscleGroup,
  Preset,
  SessionExercise,
  SessionSet,
  Settings,
  SlotId,
  WorkSet,
  Workouts,
  Weekday,
} from '../types';

export type MeasurementField = keyof Measurement;
/** 筋トレは 重量 と 回/秒、有酸素は 距離(m) と 時間(秒)。どちらが来るかは種目が決める */
export type SetField = 'weight' | 'reps' | 'meters' | 'seconds';

const EMPTY_SET: WorkSet = { weight: null, reps: null };
const EMPTY_BOUT: CardioSet = { meters: null, seconds: null };

/** その種目の空行。器が違うので、種目を見てから作る */
function emptySetOf(exercises: readonly Exercise[], exerciseId: string): SessionSet {
  const exercise = exercises.find((e) => e.id === exerciseId);
  return exercise && isCardio(exercise.group) ? { ...EMPTY_BOUT } : { ...EMPTY_SET };
}

function mapDayExercise(
  workouts: Workouts,
  date: string,
  exerciseId: string,
  fn: (entry: SessionExercise) => SessionExercise,
): Workouts {
  const day = workouts[date] ?? [];
  const found = day.some((e) => e.exerciseId === exerciseId);
  const nextDay = found
    ? day.map((e) => (e.exerciseId === exerciseId ? fn(e) : e))
    : [...day, fn({ exerciseId, sets: [] })];
  return { ...workouts, [date]: nextDay };
}

export interface BodyData {
  data: AppData;
  /**
   * 直近の保存に失敗しているか。
   *
   * 書けない環境がある（容量超過・プライベートモード・IndexedDB を開けない端末）。
   * **打った値が画面には出るのに保存されていない**のがこの状態で、
   * 気づかせないまま進むと、次に開いたときにまとめて消えている。
   * 画面に出す責任は `components/StorageAlert.tsx` が持つ。
   */
  saveFailed: boolean;
  daily: DailyPoint[];
  weeks: WeekPoint[];
  stats: Stats;
  projection: Projection;
  sessions: ReturnType<typeof buildSessions>;
  /** 週ごとの部位別セット数。ホームのヒートマップと全体状況の指標で共有する */
  weeklySets: ReturnType<typeof buildWeeklySets>;
  trainingStats: ReturnType<typeof computeTrainingStats>;
  trainingGoals: ReturnType<typeof exerciseGoals>;
  /** 過去の日の資源消費。構成チェックが読む（lib/check.ts） */
  checkHistory: ReturnType<typeof buildCheckHistory>;
  /** 伏せてある実績が見る小ネタ（`lib/badgeFacts.ts`） */
  badgeFacts: ReturnType<typeof computeBadgeFacts>;

  setValue: (date: string, slot: SlotId, field: MeasurementField, value: number | null) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  importData: (payload: ImportPayload, mode: 'merge' | 'replace') => void;

  /** 実績のみ削除（マイ種目と設定は残す） */
  clearRecords: () => void;
  /** すべて削除（設定だけ残す） */
  clearAll: () => void;
  /** デモの初期データへ戻す。デモ向けビルド以外では何もしない */
  resetToSeed: () => void;

  addDayExercise: (date: string, exerciseId: string) => void;
  removeDayExercise: (date: string, exerciseId: string) => void;
  /** その日の種目の並びを入れ替える。並びはやった順で、記録そのものは動かさない */
  reorderDayExercises: (date: string, exerciseIds: readonly string[]) => void;
  addSet: (date: string, exerciseId: string) => void;
  removeSet: (date: string, exerciseId: string, index: number) => void;
  setSetValue: (
    date: string,
    exerciseId: string,
    index: number,
    field: SetField,
    value: number | null,
  ) => void;
  copySets: (date: string, exerciseId: string, sets: readonly SessionSet[]) => void;
  /**
   * 過去の日やプリセットから種目だけをまとめて足す。すでにある種目は飛ばす。
   *
   * `rows` を渡すと、その本数ぶん**空の行**を用意する（プリセットの既定セット用）。
   * 入るのは行の数だけで、**重量もレップも空のまま**。
   */
  addDayExercises: (
    date: string,
    exerciseIds: readonly string[],
    rows?: Readonly<Record<string, number>>,
  ) => void;

  setGroupGoal: (group: MuscleGroup, target: GroupTarget | null) => void;
  /** いまの組み合わせに名前を付けて残す。同じ名前があれば中身を置き換える */
  savePreset: (name: string, exerciseIds: readonly string[], weekdays?: readonly Weekday[]) => void;
  /** 名前と中身を書き換える（設定側の編集） */
  updatePreset: (preset: Preset) => void;
  removePreset: (id: string) => void;
  updateChecks: (patch: Partial<CheckSettings>) => void;
  /** 警告を許容済みにする。同じキーの警告は次から出ない */
  suppressWarning: (key: string) => void;
  /** 許容を取り消す。一方通行にすると押し間違いが永久に残る */
  unsuppressWarning: (key: string) => void;

  upsertExercise: (exercise: Exercise) => void;
  /**
   * 記録を別の種目へ移す。**唯一「過去を書き換える」操作。**
   *
   * 「別の種目として記録してしまった」を、消して打ち直さずに直すために持つ。
   * セットの値は 1 つも書き換えない——動かすのは参照先（`exerciseId`）だけ。
   * 挙上量と推定1RM は移行先の数え方で計算し直される（数え方は種目側にある）。
   *
   * 移行先がマイ種目に無ければ、その実体を足してから移す
   * （カタログにしかない種目を選べるようにするため）。
   */
  moveRecords: (opts: {
    fromId: string;
    to: Exercise;
    /** 期間。含む。null なら切らない */
    from?: string | null;
    until?: string | null;
    onConflict: OnConflict;
  }) => void;
  addExercises: (exercises: readonly Exercise[]) => void;
  /** マイ種目から消す。その種目の記録も一緒に消える（参照だけ残すとログが黙って落ちるため） */
  removeExercise: (id: string) => void;
}

/** 2 つの獲得日を合わせる。両方にあるものは早いほう（'YYYY-MM-DD' なので文字列で比べられる） */
function earliestDates(
  a: AppData['badgesEarnedAt'],
  b: AppData['badgesEarnedAt'],
): AppData['badgesEarnedAt'] {
  const out = { ...a };
  for (const [id, date] of Object.entries(b)) {
    const mine = out[id];
    if (mine == null || date < mine) out[id] = date;
  }
  return out;
}

/**
 * 読み込み済みの記録を受け取って、そこから始める。
 *
 * **自分では読まない。** 保存先が IndexedDB になって読み出しが非同期になったので、
 * 読むのは `main.tsx` の 1 か所だけにして、読み終えてから React を載せている。
 * ここで読むと、どの画面にも「まだ読んでいない」状態が要るようになり、
 * 記録が無い状態と見分けがつかなくなる。
 */
export function useBodyData(initial: AppData): BodyData {
  const t = useT();
  /*
   * いまの日付。前面に戻るたびに読み直す（`useToday`）。
   * ここで受け取るのは、日が変わったときに導出を作り直すため。
   */
  const today = useToday();
  const [data, setData] = useState<AppData>(initial);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    void saveData(data).then((ok) => {
      if (alive) setSaveFailed(!ok);
    });
    return () => {
      alive = false;
    };
  }, [data]);

  /*
   * 画面が閉じられる前に、書き込み中のものを片付ける。
   * 書き込みにタイマーを持たせていないので窓は 1 トランザクションぶんしかないが、
   * それでも「打った直後にホーム画面へ戻る」は普通に起きる。
   */
  useEffect(() => {
    const onHide = () => void flushSave();
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  /*
   * 導出の途中結果を週ごとに持つ。**保存はしない**（`docs/design-storage.md` §1）。
   * 起動のたびに空から始まるので、ずれた状態が残ることが起こらない。
   *
   * 中身は内容で引き当てるので、React が memo を捨てて計算し直しても答えは変わらない。
   */
  const cache = useRef(createDeriveCache());
  /*
   * 導出は「今日」も見る（連続記録・記録率・回復・今週のセット数）。
   * **日が変わったら作り直す。**変わっていない週を使い回す仕組みなので、
   * データが同じままだと前日の答えが残る（前面に戻ったときに 1 日ぶんずれる）。
   * 捨てるのは 1 日 1 回なので、作り直す費用は問題にならない。
   */
  const derivedFor = useRef(today);
  const derived = useMemo(() => {
    if (derivedFor.current !== today) {
      cache.current = createDeriveCache();
      derivedFor.current = today;
    }
    return deriveAll(t, data, cache.current);
  }, [data, today]);
  const {
    daily,
    weeks,
    stats,
    projection,
    sessions,
    weeklySets,
    trainingStats,
    checkHistory,
    trainingGoals,
    badgeFacts,
  } = derived;

  /*
   * **獲った日を書き留める。**ほかの数字と違い、いつ取ったかは記録の合計からは
   * 戻らない（導出値を保存しない作法の、ここだけの例外／`AppData.badgesEarnedAt`）。
   *
   * 見るのは「獲っているのに日付が無いもの」だけ。書くのは今日の日付で、
   * 一度書いたら触らない——あとで記録を直して条件を割っても、獲った事実は消さない。
   *
   * **この仕組みより前に獲っていたぶんも、ここで今日として記録される。**
   * 初回だけは獲得順が本当の順にならないが、閾値の小さい順に並べれば
   * 「達成しやすい順」になり、実際の順とおおむね一致する（`BadgeGrid`）。
   */
  useEffect(() => {
    const earned = computeBadges(stats, trainingStats, data.badgesEarnedAt, badgeFacts)
      .filter((b) => b.earned && b.earnedAt == null)
      .map((b) => b.id);
    if (earned.length === 0) return;
    setData((prev) => ({
      ...prev,
      badgesEarnedAt: {
        ...prev.badgesEarnedAt,
        ...Object.fromEntries(earned.map((id) => [id, today])),
      },
    }));
  }, [stats, trainingStats, badgeFacts, data.badgesEarnedAt, today]);
  const setValue = useCallback(
    (date: string, slot: SlotId, field: MeasurementField, value: number | null) => {
      setData((prev) => {
        const current = prev.entries[date] ?? emptyDay();
        const next: AppData = {
          ...prev,
          entries: {
            ...prev.entries,
            [date]: { ...current, [slot]: { ...current[slot], [field]: value } },
          },
        };
        /*
         * すべて空になった日はキーごと落とす（欠測日と未記録日を同じ扱いにする）。
         * 項目の並びは `MEASUREMENT_FIELDS` が持つ——ここと `sanitizeEntries` の
         * 両方で手書きしていたので、項目を足すたびに片方に入れ忘れていた。
         */
        const day = next.entries[date]!;
        if (isBlankDay(day)) {
          const { [date]: _removed, ...rest } = next.entries;
          next.entries = rest;
        }
        return next;
      });
    },
    [],
  );

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setData((prev) => ({ ...prev, settings: { ...prev.settings, ...patch } }));
  }, []);

  /**
   * インポートは最後に sanitizeData を通す。
   * 種目とログを別々にマージすると、片方だけ入って参照先のない workouts が残りうるため。
   */
  const importData = useCallback((payload: ImportPayload, mode: 'merge' | 'replace') => {
    setData((prev) => {
      const entries: Entries =
        mode === 'replace' ? payload.entries : { ...prev.entries, ...payload.entries };

      const exercises =
        payload.exercises == null
          ? prev.exercises
          : mode === 'replace'
            ? payload.exercises
            : [
                ...prev.exercises,
                ...payload.exercises.filter((e) => !prev.exercises.some((p) => p.id === e.id)),
              ];

      const workouts =
        payload.workouts == null
          ? prev.workouts
          : mode === 'replace'
            ? payload.workouts
            : { ...prev.workouts, ...payload.workouts };

      /*
       * 組み合わせは種目と同じ扱い。id が無いものだけ足す。
       * ここに書き忘れると、取り込んだ瞬間にプリセットと部位別の目標が消える
       * （sanitizeData は渡したキーしか見ないため）。
       */
      const presets =
        payload.presets == null
          ? prev.presets
          : mode === 'replace'
            ? payload.presets
            : [
                ...prev.presets,
                ...payload.presets.filter((p) => !prev.presets.some((x) => x.id === p.id)),
              ];

      // 部位別の目標は 6 つの値の組。ファイルにある部位だけを上書きする（entries と同じ考え方）
      const groupGoals =
        payload.groupGoals == null
          ? prev.groupGoals
          : mode === 'replace'
            ? payload.groupGoals
            : (Object.fromEntries(
                Object.entries(prev.groupGoals).map(([g, v]) => [
                  g,
                  payload.groupGoals?.[g as MuscleGroup] ?? v,
                ]),
              ) as typeof prev.groupGoals);

      /*
       * 獲得日。**渡し忘れると、読み込んだ瞬間に全部が今日の日付になる**
       * （空になったところへ、上の effect が今日を書き込むため）。
       * 足すときに両方が持っていれば、先に獲ったほうの日を残す。
       */
      const badgesEarnedAt =
        payload.badgesEarnedAt == null
          ? prev.badgesEarnedAt
          : mode === 'replace'
            ? payload.badgesEarnedAt
            : earliestDates(prev.badgesEarnedAt, payload.badgesEarnedAt);

      return sanitizeData({
        /*
         * **いまの版で渡す。**どちらの側も読み込みの時点で今の形に直してある。
         * 古い版を名乗ると、種目のレビューの値がカタログから引き直され、
         * 自分で決めた値が読み込みのたびに戻る（`checkFieldsOf`）。
         */
        version: DATA_VERSION,
        settings: payload.settings ?? prev.settings,
        entries,
        exercises,
        workouts,
        presets,
        groupGoals,
        /*
         * 閾値と許容済みも必ず渡す。ここに書き忘れると、取り込んだ瞬間に
         * sanitizeData が渡されなかったキーを既定値へ戻し、その場で設定が消える。
         * 閾値は 1 組の設定なのでファイルにあれば丸ごと置き換え、
         * 許容済みはマージ側では足すだけにする（消したものを取り込みで復活させない）。
         */
        checks: payload.checks ?? prev.checks,
        suppressed:
          payload.suppressed == null
            ? prev.suppressed
            : mode === 'replace'
              ? payload.suppressed
              : [...new Set([...prev.suppressed, ...payload.suppressed])],
        badgesEarnedAt,
      });
    });
  }, []);

  const clearRecords = useCallback(() => {
    setData((prev) => ({ ...prev, entries: {}, workouts: {} }));
  }, []);

  const clearAll = useCallback(() => {
    setData((prev) => ({ ...emptyData(), settings: prev.settings }));
  }, []);

  /*
   * デモを初期データへ戻す。
   *
   * テーマだけは引き継ぐ。見た目は端末の好みで、デモの中身とは別のもの。
   * 戻す対象は記録・種目・目標・設定のほうで、配色まで巻き戻す理由がない。
   */
  const resetToSeed = useCallback(() => {
    const seed = demoSeed();
    if (!seed) return;
    setData((prev) => ({ ...seed, settings: { ...seed.settings, theme: prev.settings.theme } }));
  }, []);

  /* ---- 筋トレのログ ---- */

  const addDayExercise = useCallback((date: string, exerciseId: string) => {
    setData((prev) => {
      // 同一種目は 1 日 1 エントリ。すでにあれば何もしない（画面側で既存カードへ移動する）
      if ((prev.workouts[date] ?? []).some((e) => e.exerciseId === exerciseId)) return prev;
      const day = prev.workouts[date] ?? [];
      return {
        ...prev,
        workouts: {
          ...prev.workouts,
          [date]: [...day, { exerciseId, sets: [emptySetOf(prev.exercises, exerciseId)] }],
        },
      };
    });
  }, []);

  const removeDayExercise = useCallback((date: string, exerciseId: string) => {
    setData((prev) => {
      const day = prev.workouts[date];
      if (!day) return prev;
      const kept = day.filter((e) => e.exerciseId !== exerciseId);
      const workouts = { ...prev.workouts };
      if (kept.length === 0) delete workouts[date];
      else workouts[date] = kept;
      return { ...prev, workouts };
    });
  }, []);

  /**
   * その日の種目の並びを入れ替える。**動くのは並びだけ**で、セットには触らない。
   * 渡された並びに無い種目は後ろに残す（取りこぼしで記録を落とさないため）。
   */
  const reorderDayExercises = useCallback((date: string, exerciseIds: readonly string[]) => {
    setData((prev) => {
      const day = prev.workouts[date];
      if (!day) return prev;
      const wanted = new Set(exerciseIds);
      const byId = new Map(day.map((e) => [e.exerciseId, e]));
      const moved = exerciseIds
        .map((id) => byId.get(id))
        .filter((e): e is SessionExercise => e != null);
      const rest = day.filter((e) => !wanted.has(e.exerciseId));
      return { ...prev, workouts: { ...prev.workouts, [date]: [...moved, ...rest] } };
    });
  }, []);

  const addSet = useCallback((date: string, exerciseId: string) => {
    setData((prev) => ({
      ...prev,
      workouts: mapDayExercise(prev.workouts, date, exerciseId, (e) => ({
        ...e,
        // 直前のセットを複製する。同じ重量で続けるのが普通なので、入力は差分だけで済む
        sets: [
          ...e.sets,
          e.sets.length > 0
            ? { ...e.sets[e.sets.length - 1]! }
            : emptySetOf(prev.exercises, exerciseId),
        ],
      })),
    }));
  }, []);

  /**
   * セット行を 1 本消す。**種目そのものには手を出さない。**
   *
   * 以前は最後の 1 行を消した時点で種目ごと落としていた。
   * だが「セットを消す」と「種目をこの日から外す」は別の操作で、
   * 行の × を押しただけで種目が消えるのは、頼んでいない削除になる。
   * 外すのはカード右上の × だけの仕事（設計 §2.2）。
   */
  const removeSet = useCallback((date: string, exerciseId: string, index: number) => {
    setData((prev) => ({
      ...prev,
      workouts: mapDayExercise(prev.workouts, date, exerciseId, (e) => ({
        ...e,
        sets: e.sets.filter((_, i) => i !== index),
      })),
    }));
  }, []);

  const setSetValue = useCallback(
    (date: string, exerciseId: string, index: number, field: SetField, value: number | null) => {
      setData((prev) => ({
        ...prev,
        workouts: mapDayExercise(prev.workouts, date, exerciseId, (e) => ({
          ...e,
          sets: e.sets.map((s, i) => (i === index ? { ...s, [field]: value } : s)),
        })),
      }));
    },
    [],
  );

  const copySets = useCallback((date: string, exerciseId: string, sets: readonly SessionSet[]) => {
    setData((prev) => ({
      ...prev,
      workouts: mapDayExercise(prev.workouts, date, exerciseId, (e) => ({
        ...e,
        sets: sets.map((s) => ({ ...s })),
      })),
    }));
  }, []);

  /**
   * 過去の日の献立を、その日に写す。
   *
   * 入るのは **種目だけ** で、重量とレップは空のまま。
   * 値まで写すと、打っていない数字が記録になる（設計 §1.3）。
   * 値の複製は種目カードの「前回の構成で始める」が持っていて、そちらは 1 種目ぶんなので
   * 見比べてから入れられる。
   *
   * すでにその日にある種目は飛ばす。同一種目は 1 日 1 エントリ。
   */
  const addDayExercises = useCallback(
    (date: string, exerciseIds: readonly string[], rows?: Readonly<Record<string, number>>) => {
      setData((prev) => {
        const day = prev.workouts[date] ?? [];
        const known = new Set(day.map((e) => e.exerciseId));
        const added = exerciseIds
          .filter((id) => !known.has(id))
          .map((exerciseId) => ({
            exerciseId,
            /*
             * **行数は写すが、値は写さない。**
             * プリセットが既定のセットを持っているなら、その本数ぶんの空行を出す
             * ——何本やる組み立てなのかは構造で、打った数字ではない。
             * 値のほうは薄く出すだけ（`Preset.defaults`）。
             */
            sets: Array.from({ length: Math.max(1, rows?.[exerciseId] ?? 1) }, () =>
              emptySetOf(prev.exercises, exerciseId),
            ),
          }));
        if (added.length === 0) return prev;
        return { ...prev, workouts: { ...prev.workouts, [date]: [...day, ...added] } };
      });
    },
    [],
  );

  /* ---- マイ種目・プリセット ---- */

  /**
   * 組み合わせに名前を付けて残す。持つのは種目だけで、重量もレップも持たない（types.ts の Preset）。
   *
   * **同じ名前があれば、その中身を置き換える。** 同名を 2 つ並べると、
   * どちらを呼び出すのか名前から決められない（一覧で見分ける手がかりが部位と件数しかない）。
   * 上書きしてよいかを聞くのは画面側の仕事で、ここは聞かれた結果を書くだけ。
   */
  const savePreset = useCallback(
    (name: string, exerciseIds: readonly string[], weekdays: readonly Weekday[] = []) => {
      const trimmed = name.trim().slice(0, PRESET_NAME_MAX);
      const ids = [...new Set(exerciseIds)];
      if (!trimmed || ids.length === 0) return;
      setData((prev) => {
        const found = prev.presets.find((p) => p.name === trimmed);
        return {
          ...prev,
          presets: found
            ? prev.presets.map((p) => (p.id === found.id ? { ...p, exerciseIds: ids } : p))
            : // 曜日は持たないのが既定。週の曜日から作ったときだけ、その日を持って生まれる
              [
                ...prev.presets,
                {
                  id: newId(),
                  name: trimmed,
                  exerciseIds: ids,
                  weekdays: [...weekdays].sort((a, b) => a - b),
                  defaults: {},
                  // 作ったばかりのものを伏せる理由がない
                  hidden: false,
                },
              ],
        };
      });
    },
    [],
  );

  /**
   * 名前と中身の編集（設定側のプリセット画面から使う）。
   * 名前が他のプリセットとぶつかる場合は変えない（同名を作らないのが savePreset の前提）。
   * 種目が 0 件になる編集も受け付けない。空の組み合わせは読み込み時に落ちる（storage.ts）。
   */
  const updatePreset = useCallback((preset: Preset) => {
    const name = preset.name.trim().slice(0, PRESET_NAME_MAX);
    const ids = [...new Set(preset.exerciseIds)];
    if (!name || ids.length === 0) return;
    setData((prev) => {
      if (prev.presets.some((p) => p.id !== preset.id && p.name === name)) return prev;
      return {
        ...prev,
        presets: prev.presets.map((p) =>
          // 曜日は渡されたものをそのまま通す（外すときは null が来る）
          p.id === preset.id
            ? {
                ...p,
                name,
                exerciseIds: ids,
                weekdays: preset.weekdays,
                // 伏せてあるかも渡されたものを通す（曜日は持ったまま、週から降りる）
                hidden: preset.hidden,
                // 種目から外したぶんの既定は連れて行かない（参照先のない値を残さない）
                defaults: Object.fromEntries(
                  Object.entries(preset.defaults).filter(([exerciseId]) =>
                    ids.includes(exerciseId),
                  ),
                ),
              }
            : p,
        ),
      };
    });
  }, []);

  const removePreset = useCallback((id: string) => {
    setData((prev) => ({ ...prev, presets: prev.presets.filter((p) => p.id !== id) }));
  }, []);

  const setGroupGoal = useCallback((group: MuscleGroup, target: GroupTarget | null) => {
    setData((prev) => ({ ...prev, groupGoals: { ...prev.groupGoals, [group]: target } }));
  }, []);

  const updateChecks = useCallback((patch: Partial<CheckSettings>) => {
    setData((prev) => ({ ...prev, checks: { ...prev.checks, ...patch } }));
  }, []);

  const suppressWarning = useCallback((key: string) => {
    setData((prev) =>
      prev.suppressed.includes(key) ? prev : { ...prev, suppressed: [...prev.suppressed, key] },
    );
  }, []);

  const unsuppressWarning = useCallback((key: string) => {
    setData((prev) => ({ ...prev, suppressed: prev.suppressed.filter((k) => k !== key) }));
  }, []);

  const upsertExercise = useCallback((exercise: Exercise) => {
    setData((prev) => {
      const exists = prev.exercises.some((e) => e.id === exercise.id);
      return {
        ...prev,
        exercises: exists
          ? prev.exercises.map((e) => (e.id === exercise.id ? exercise : e))
          : [...prev.exercises, { ...exercise, order: prev.exercises.length }],
      };
    });
  }, []);

  /**
   * カタログからマイ種目へ足す。
   *
   * **非表示にしてあった種目を選んだら、表示に戻す。**
   * ID は同じなので新しく足すことはできず、何も起きないボタンになってしまう。
   * 「もう一度これを使う」と言われたのだから、記録も設定も目標も付いたまま戻す。
   *
   * ただし **`shelf` を `listed` 以外で渡されたときは、そのまま持つ。**
   * 記録画面から「マイ種目には入れない」と言われて足す種目のための道で、
   * 種目そのものは実体が要る（その日の記録が種目を参照している）。
   */
  const addExercises = useCallback((exercises: readonly Exercise[]) => {
    setData((prev) => {
      const incoming = new Map(exercises.map((e) => [e.id, e]));
      const known = new Set(prev.exercises.map((e) => e.id));
      const added = exercises
        .filter((e) => !known.has(e.id))
        .map((e, i) => ({ ...e, order: prev.exercises.length + i }));
      const shown = prev.exercises.map((e) => {
        const arrived = incoming.get(e.id);
        // 伏せてあった種目も、マイ種目に入れていなかった種目も、選ばれたら候補に戻す
        return e.shelf !== 'listed' && arrived?.shelf === 'listed'
          ? { ...e, shelf: 'listed' as const }
          : e;
      });
      if (added.length === 0 && shown.every((e, i) => e === prev.exercises[i])) return prev;
      return { ...prev, exercises: [...shown, ...added] };
    });
  }, []);

  const moveRecords = useCallback(
    ({
      fromId,
      to,
      from = null,
      until = null,
      onConflict,
    }: {
      fromId: string;
      to: Exercise;
      from?: string | null;
      until?: string | null;
      onConflict: OnConflict;
    }) => {
      setData((prev) => {
        // 移行先がまだ無ければ足す（カタログから選ばれた場合）
        const exercises = prev.exercises.some((e) => e.id === to.id)
          ? prev.exercises.map((e) =>
              // 伏せてあった・入れていなかった種目へ移すなら、候補に戻す
              e.id === to.id && e.shelf !== 'listed' ? { ...e, shelf: 'listed' as const } : e,
            )
          : [...prev.exercises, { ...to, order: prev.exercises.length }];

        const plan = planMove(prev.workouts, fromId, to.id, from, until);
        if (plan.dates.length === 0 && (plan.conflicts.length === 0 || onConflict === 'keep')) {
          return exercises === prev.exercises ? prev : { ...prev, exercises };
        }
        return {
          ...prev,
          exercises,
          workouts: moveWorkoutRecords(prev.workouts, fromId, to.id, plan, onConflict),
        };
      });
    },
    [],
  );

  const removeExercise = useCallback((id: string) => {
    setData((prev) => {
      // 種目を消してログを残すと、sanitize が参照先のないログとして黙って落とす。
      // 消えるものが見えるように、ここで明示的に一緒に消す
      const workouts: Workouts = {};
      for (const [date, day] of Object.entries(prev.workouts)) {
        const kept = day.filter((e) => e.exerciseId !== id);
        if (kept.length > 0) workouts[date] = kept;
      }
      return {
        ...prev,
        exercises: prev.exercises.filter((e) => e.id !== id).map((e, i) => ({ ...e, order: i })),
        workouts,
      };
    });
  }, []);

  return {
    data,
    saveFailed,
    daily,
    weeks,
    stats,
    projection,
    sessions,
    weeklySets,
    trainingStats,
    trainingGoals,
    checkHistory,
    badgeFacts,
    setValue,
    updateSettings,
    importData,
    clearRecords,
    clearAll,
    resetToSeed,
    addDayExercise,
    removeDayExercise,
    reorderDayExercises,
    addSet,
    removeSet,
    setSetValue,
    copySets,
    addDayExercises,
    setGroupGoal,
    updateChecks,
    suppressWarning,
    unsuppressWarning,
    savePreset,
    updatePreset,
    removePreset,
    upsertExercise,
    moveRecords,
    addExercises,
    removeExercise,
  };
}
