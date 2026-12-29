// TypeScript | MigrationLabView.tsx | interactive ETL and stored benchmarks
import { useEffect, useRef, useState } from 'react'
import {
  Play,
  RotateCcw,
  Download,
  OctagonX,
  ScanSearch,
  ShieldCheck,
  FileWarning,
  Database,
  ArrowRight,
  ChevronsRight,
} from 'lucide-react'
import type { Progress, Command } from '../core/migration.worker'
import MigrationWorker from '../core/migration.worker?worker&inline'
import type { Report } from '../core/migrationLab'
import evidence from '../data/evidence.json'
const fmt = (n: number) => n.toLocaleString('ru-RU')
const empty: Progress = {
  action: 'start',
  phase: 'idle',
  checkpoint: 0,
  batch: 0,
  inserted: 0,
  quarantined: 0,
  ignored: 0,
  dirty: false,
}
const names = ['Количество строк', 'Ключи и реестр', 'SHA-256 по батчам', 'Бизнес-метрики', 'Геометрия']
const keys = ['1_counts', '2_keys', '3_sha256', '4_business', '5_geometry'] as const
function Reconciliation({ report }: { report?: Report }) {
  const levels = report?.levels
  const counts = levels?.['1_counts'],
    ids = levels?.['2_keys'],
    sha = levels?.['3_sha256'],
    biz = levels?.['4_business'],
    geo = levels?.['5_geometry']
  const rows = [
    counts &&
      fmt(counts.source_total) +
        ' - ' +
        fmt(counts.deduped) +
        ' дубл. = ' +
        fmt(counts.target_valid) +
        ' валидных + ' +
        fmt(counts.target_quarantine) +
        ' в карантине',
    ids &&
      'Потеряно ' +
        ids.missing_in_target.length +
        ' · лишних ' +
        ids.extra_in_target.length +
        ' · ошибок реестра ' +
        ids.registry_mismatches.length,
    sha &&
      (sha.ok
        ? sha.digests.length + ' из ' + sha.digests.length + ' пар хешей совпали'
        : 'Батч №' + sha.mismatched_batches.join(', ') + ' · row_id ' + sha.changed_row_ids.join(', ')),
    biz &&
      biz.target.vehicles +
        ' ТС · ' +
        biz.target.mean_speed_kmh.toFixed(3) +
        ' км/ч · ' +
        biz.source.distance_km.toFixed(6) +
        ' → ' +
        biz.target.distance_km.toFixed(6) +
        ' км',
    geo &&
      'row_id ' +
        (geo.row_id ?? 'нет') +
        ' · delta_m ' +
        geo.delta_m.toFixed(3) +
        ' м · допуск ' +
        geo.tolerance_m +
        ' м',
  ]
  return (
    <section className="panel block">
      <div className="row">
        <h2>
          <ShieldCheck />
          Независимая сверка
        </h2>
        <span className={'tag ' + (report ? (report.status === 'PASS' ? 'ok' : 'err') : '')}>
          {report?.status ?? '5 уровней'}
        </span>
      </div>
      <table className="checks">
        <thead>
          <tr>
            <th>Уровень</th>
            <th>Результат</th>
            <th>Статус</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key, i) => (
            <tr key={key}>
              <td>
                <b>{names[i]}</b>
                <small className="mono">{key}</small>
              </td>
              <td>{rows[i] ?? 'Нет данных'}</td>
              <td>
                {levels ? (
                  <b className={levels[key].ok ? 'ok' : 'err'}>{levels[key].ok ? 'PASS' : 'FAIL'}</b>
                ) : (
                  '-'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {sha && (
        <details open={!sha.ok}>
          <summary>Хеши исходных и целевых батчей</summary>
          {sha.digests.map((d) => (
            <div className="digest" key={d.batch}>
              <b className={d.source === d.target ? 'ok' : 'err'}>№{d.batch}</b>
              <div>
                <code>Источник {d.source}</code>
                <code>Приёмник {d.target}</code>
              </div>
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
function Benchmarks() {
  return (
    <section className="panel block">
      <h2>
        <Database />
        Подтверждённые замеры Python + SQLite CLI (250 000 и 1 000 000 строк)
      </h2>
      <div className="benchmarks">
        {[evidence.migration_250k, evidence.migration_1m].map((e) => {
          const c = e.clean.levels['1_counts'],
            g = e.corrupted.levels['5_geometry']
          return (
            <article key={e.rows}>
              <div className="row">
                <h3>{fmt(e.rows)} строк</h3>
                <span className="mono ok">{e.clean.status}</span>
              </div>
              <dl>
                {Object.entries({
                  'Миграция с восстановлением': e.seconds.crash_reopen_resume.toFixed(3) + ' с',
                  'Скорость миграции': fmt(Math.round(e.migration_rows_per_second)) + ' строк/с',
                  'Полное время': e.total_seconds.toFixed(3) + ' с',
                  'Принято / карантин': fmt(c.target_valid) + ' / ' + fmt(c.target_quarantine),
                  'Дубли / вставлено при повторе': fmt(c.deduped) + ' / ' + e.replay.inserted,
                  Чекпоинт: fmt(e.checkpoint),
                  ['Сдвиг · row_id ' + g.row_id]:
                    e.corrupted.status + ' · ' + g.delta_m.toFixed(1) + ' м',
                }).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <small>
                Python {e.run.python} · SQLite {e.run.sqlite} · {e.run.os} {e.run.machine}
              </small>
            </article>
          )
        })}
      </div>
      <p>
        Результаты из evidence.json. Полное время включает генерацию, миграцию с закрытием и открытием
        БД, повторную загрузку и две сверки. Время браузерного сценария сюда не входит.
      </p>
    </section>
  )
}
function download(p: Progress) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify({ ...p, ...p.report, report: undefined }, null, 2)], {
      type: 'application/json',
    }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'fleetscope-100k-' + p.report!.status + '.json'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function MigrationLabView() {
  const [p, set] = useState(empty),
    worker = useRef<Worker | null>(null)
  useEffect(() => () => worker.current?.terminate(), [])
  function run(cmd: Command) {
    if (!worker.current) {
      const w = new MigrationWorker()
      worker.current = w
      w.onmessage = (e: MessageEvent<Progress>) => set(e.data)
      w.onerror = (e) => {
        set({ ...empty, phase: 'error', error: e.message || 'Не удалось запустить Worker' })
        w.terminate()
        worker.current = null
      }
    }
    set((old) => ({
      ...((cmd === 'start' || cmd === 'crash') && !busy ? empty : old),
      action: cmd,
      phase: 'running',
      report: undefined,
    }))
    worker.current.postMessage(cmd)
  }
  const busy = p.phase === 'running' || p.phase === 'verifying',
    done = p.phase === 'done',
    rollback = p.phase === 'rollback'
  const message = {
    idle: 'Готово к запуску',
    running:
      p.action === 'crash'
        ? 'Сбой назначен на батч 5/10'
        : p.action === 'replay'
          ? 'Повторный запуск'
          : 'Миграция',
    rollback: 'Батч 5/10 отменён после 5 000 строк',
    verifying: 'Идёт независимая сверка',
    done: p.dirty
      ? 'Сверка после сдвига'
      : p.action === 'replay'
        ? 'Повторный запуск завершён'
        : 'Сверка завершена',
    error: p.error,
  }[p.phase]
  return (
    <main className="page">
      <div>
        <h1>Лаборатория миграции</h1>
        <p>
          100 000 исходных строк · 10 батчей по 10 000 · локальное время UTC+3, дубли и некорректные поля
        </p>
      </div>
      <div className="labGrid">
        <section className="panel block control">
          <div className="row">
            <h2>
              <ChevronsRight />
              Импорт телеметрии
            </h2>
            <b className="mono cyan">{p.batch} / 10</b>
          </div>
          <div className="batches">
            {Array.from({ length: 10 }, (_, i) => (
              <i key={i} className={i < p.batch ? 'filled' : i === 4 && rollback ? 'broken' : ''} />
            ))}
          </div>
          <strong role="status" className={rollback ? 'warn' : p.phase === 'error' ? 'err' : 'cyan'}>
            {message}
          </strong>
          <dl>
            {Object.entries({
              Чекпоинт: p.checkpoint,
              'Новых записей': p.inserted,
              'Новых в карантине': p.quarantined,
              'Пропущено при загрузке': p.ignored,
            }).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{fmt(v)}</dd>
              </div>
            ))}
          </dl>
          <button className="primary" disabled={busy} onClick={() => run(rollback ? 'resume' : 'start')}>
            {rollback ? <ArrowRight /> : <Play />}
            {rollback ? 'Возобновить с чекпоинта' : 'Запустить миграцию'}
          </button>
          <button
            disabled={
              rollback || (busy && !(p.action === 'start' && p.phase === 'running' && p.batch <= 4))
            }
            onClick={() => run('crash')}
          >
            <OctagonX className="warn" />
            Прервать на батче 5/10
          </button>
          <small>
            До старта кнопка сбоя запускает отдельный прогон. Первые четыре батча сохранятся в памяти
            вкладки.
          </small>
          <button disabled={!done} onClick={() => run('replay')}>
            <RotateCcw />
            Повторный запуск
          </button>
          <button disabled={!done || p.dirty} onClick={() => run('corrupt')}>
            <FileWarning className="err" />
            Повредить 1 запись (+12 м)
          </button>
          <button disabled={!done} onClick={() => run('verify')}>
            <ScanSearch />
            Сверить заново
          </button>
          <button disabled={!p.report} onClick={() => download(p)}>
            <Download />
            Скачать JSON-отчёт сверки
          </button>
        </section>
        <Reconciliation report={p.report} />
      </div>
      <Benchmarks />
    </main>
  )
}
