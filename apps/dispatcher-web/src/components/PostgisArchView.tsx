// TypeScript | PostgisArchView.tsx | archived SQL and measured results
import { useState } from 'react'
import { Copy, Database, Terminal, Activity, FileCode2, Layers, TriangleAlert } from 'lucide-react'
import evidence from '../data/evidence.json'
const files = Object.entries(evidence.sql_files)
const stress = evidence.telemetry_stress
const keywords =
  /\b(SELECT|TABLE|INSERT|INTO|SET|BEGIN|COMMIT|ROLLBACK|END|FROM|WHERE|CREATE|VIEW|CASE|THEN|ELSE|NOT|NULL|AND|OR|AS|INDEX|PRIMARY|KEY|ON|JOIN|BY|ORDER|CHECK|FUNCTION|GROUP|WITH|UNIQUE|REFERENCES|WHEN|RETURN|ST_\w+)\b/g
function SqlReader() {
  const [idx, choose] = useState(0),
    [message, setMessage] = useState('Копировать')
  const [name, sql] = files[idx]
  async function copy() {
    try {
      await navigator.clipboard.writeText(sql)
      setMessage('Скопировано')
    } catch {
      const area = document.createElement('textarea')
      area.value = sql
      area.style.position = 'fixed'
      area.style.top = '0'
      document.body.append(area)
      area.select()
      try {
        if (!document.execCommand('copy')) throw Error()
        setMessage('Скопировано')
      } catch {
        setMessage('Выдели код вручную')
      } finally {
        area.remove()
      }
    }
  }
  return (
    <section className="panel block">
      <div className="row">
        <h2>
          <FileCode2 />
          SQL-скрипты
        </h2>
        <button className="outline" onClick={copy}>
          <Copy />
          {message}
        </button>
      </div>
      <div className="tabs">
        {files.map(([file], i) => (
          <button
            key={file}
            aria-pressed={idx === i}
            onClick={() => {
              choose(i)
              setMessage('Копировать')
            }}
          >
            {file}
          </button>
        ))}
      </div>
      <pre aria-label={name} tabIndex={0}>
        {sql.split('\n').map((line, i) => (
          <span className="line" key={i} data-no={i + 1}>
            {line.trimStart().startsWith('--') ? (
              <span className="comment">{line}</span>
            ) : (
              line.split(keywords).map((t, j) =>
                j % 2 ? (
                  <span className="cyan" key={j}>
                    {t}
                  </span>
                ) : (
                  t
                ),
              )
            )}
            {'\n'}
          </span>
        ))}
      </pre>
    </section>
  )
}
export function PostgisArchView() {
  const latency = stress.latency_ms
  return (
    <main className="page">
      <div>
        <h1>PostGIS и архитектура</h1>
        <p>Контрольный запуск Docker · PostgreSQL 16.3 + PostGIS 3.4.2 + TimescaleDB 2.15.2</p>
      </div>
      <div className="archGrid">
        <section className="panel block">
          <h2>
            <Layers />
            Что проверено в БД
          </h2>
          <ul>
            <li>
              <b>Импорт.</b> 8 строк, 7 ключей, 3 точки в двух суточных партициях и 4 причины карантина.
              Повтор не добавил строк.
            </li>
            <li>
              <b>TimescaleDB.</b> Зарегистрированы политики compression и retention. Ручное обновление
              continuous aggregate дало два часовых интервала и три пакета.
            </li>
            <li>
              <b>Геометрия.</b> ST_Covers включил границу. ST_ClosestPoint и ST_LineLocatePoint вычислили
              проекцию на маршрут в EPSG:32639.
            </li>
            <li>
              <b>Сверка.</b> После изменения широты у row_id 3 хеш SHA-256 батча изменился. Последняя
              строка данных 3|12 указывает на смещение в метрах.
            </li>
          </ul>
        </section>
        <section className="panel block">
          <div className="row">
            <h2>
              <Terminal />
              Вывод smoke.psql
            </h2>
            <span className="tag ok">Снимок</span>
          </div>
          <pre className="terminal" tabIndex={0}>
            {evidence.postgres_smoke}
          </pre>
        </section>
      </div>
      <SqlReader />
      <section className="panel block">
        <h2>
          <Activity />
          Приём телеметрии · Python
        </h2>
        <div className="perf">
          {Object.entries({
            Машин: stress.vehicles,
            Пакетов: stress.packets,
            'Пакетов/с': Math.round(stress['packets/sec']),
            'p50, мс': latency.p50,
            'p95, мс': latency.p95,
            'p99, мс': latency.p99,
          }).map(([label, n]) => (
            <div key={label}>
              <small>{label}</small>
              <b className="mono">{n.toLocaleString('ru-RU', { maximumFractionDigits: 6 })}</b>
            </div>
          ))}
        </div>
        <p>
          Один поток Ingestor.ingest с проверкой маршрута. Принято{' '}
          {stress.counts.ACCEPTED.toLocaleString('ru-RU')} пакетов за {stress.seconds} с. Пакеты
          подготовлены заранее. HTTP и запись в БД в замер не входят.
        </p>
      </section>
      <section className="panel block">
        <h2>
          <TriangleAlert />
          Ограничения стенда
        </h2>
        <ul>
          <li>
            Дороги схематичны, зоны и пакеты модельные. Локальный снимок GeoJSON не обновляется по WFS.
            Карта не предназначена для навигации.
          </li>
          <li>
            Симуляция хранит до 160 принятых пакетов на ТС. Статус карантина отмечает машину с
            отклонённым пакетом, движение продолжается по валидным точкам.
          </li>
          <li>
            Чекпоинт браузерного импорта живёт до перезагрузки страницы. Дисковое восстановление
            проверено отдельно в SQLite.
          </li>
          <li>
            Вывод БД сохранён в файле. Регистрация политик не подтверждает их исполнение по расписанию.
            Тест не измеряет пропускную способность PostgreSQL.
          </li>
        </ul>
        <small>
          <Database /> Источники · evidence/postgres_smoke.txt · evidence/telemetry_stress.json
        </small>
      </section>
    </main>
  )
}
