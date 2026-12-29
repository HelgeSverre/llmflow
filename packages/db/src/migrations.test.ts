import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import path from 'node:path'
import { migrate } from './migrations'

const dump = await Bun.file(path.join(import.meta.dir, 'fixtures/v0.4.1.sql')).text()

function loadV041() {
    const db = new Database(':memory:')
    db.exec(dump)
    return db
}

const tables = (db: Database) =>
    (
        db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
            name: string
        }[]
    ).map((row) => row.name)

const columns = (db: Database, table: string) =>
    (db.query(`PRAGMA table_info(${table})`).all() as { name: string; type: string }[])
        .map((column) => `${column.name} ${column.type}`)
        .sort()

const versions = (db: Database) =>
    (
        db.query('SELECT version FROM schema_migrations ORDER BY version').all() as {
            version: number
        }[]
    ).map((row) => row.version)

test('a v0.4.1 database upgrades cleanly and keeps its data', () => {
    const db = loadV041()
    expect(versions(db)).toEqual([1, 2, 3, 4])
    expect(tables(db)).toContain('stats_cache')

    migrate(db)

    expect(versions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(tables(db)).not.toContain('stats_cache')
    // The span table was renamed in place (step 7).
    expect(tables(db)).toContain('spans')
    expect(tables(db)).not.toContain('traces')
    expect(
        db
            .query(
                'SELECT id, trace_id, parent_id, service_name, session_id FROM spans ORDER BY id',
            )
            .all(),
    ).toEqual([
        {
            id: 'span-child',
            trace_id: 'trace-legacy',
            parent_id: 'span-root',
            service_name: 'legacy-app',
            session_id: null,
        },
        {
            id: 'span-root',
            trace_id: 'trace-legacy',
            parent_id: null,
            service_name: 'legacy-app',
            session_id: 'session-legacy',
        },
    ])
    expect(db.query('SELECT COUNT(*) AS n FROM logs').get()).toEqual({ n: 1 })
    expect(db.query('SELECT name, value_int FROM metrics').get()).toEqual({
        name: 'legacy.counter',
        value_int: 7,
    })
    // The retention bookkeeping matches existing rows and triggers keep spans, logs and metrics updated.
    expect(
        db.query('SELECT span_count, log_count, metric_count FROM retention_counts').get(),
    ).toEqual({
        span_count: 2,
        log_count: 1,
        metric_count: 1,
    })
    db.exec(
        "INSERT INTO spans(id, timestamp, trace_id) VALUES('span-new', 1750000000100, 'trace-new')",
    )
    db.exec("INSERT INTO logs(id, timestamp) VALUES('log-2', 1750000000200)")
    db.exec("INSERT INTO metrics(id, timestamp, name) VALUES('metric-2', 1750000000300, 'm')")
    expect(
        db.query('SELECT span_count, log_count, metric_count FROM retention_counts').get(),
    ).toEqual({
        span_count: 3,
        log_count: 2,
        metric_count: 2,
    })
    db.exec("DELETE FROM logs WHERE id = 'log-2'")
    db.exec("DELETE FROM metrics WHERE id = 'metric-2'")
    expect(db.query('SELECT log_count, metric_count FROM retention_counts').get()).toEqual({
        log_count: 1,
        metric_count: 1,
    })
    expect(
        db.query("SELECT span_count FROM trace_groups WHERE trace_id = 'trace-new'").get(),
    ).toEqual({ span_count: 1 })
    const spanIndexes = (
        db
            .query("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='spans'")
            .all() as { name: string }[]
    ).map((row) => row.name)
    expect(spanIndexes).toEqual(
        expect.arrayContaining([
            'idx_traces_timestamp',
            'idx_traces_session_id',
            'idx_trace_group',
            'idx_spans_service_name',
            'idx_spans_provider',
        ]),
    )
    const metricIndexes = (
        db
            .query("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='metrics'")
            .all() as { name: string }[]
    ).map((row) => row.name)
    expect(metricIndexes).toContain('idx_metrics_cumulative_sum')

    migrate(db)
    expect(versions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    db.close()
})

test('an upgraded v0.4.1 database has the same schema as a new one', () => {
    const upgraded = loadV041()
    migrate(upgraded)
    const fresh = new Database(':memory:')
    migrate(fresh)

    expect(tables(upgraded)).toEqual(tables(fresh))
    for (const table of tables(fresh))
        expect(columns(upgraded, table)).toEqual(columns(fresh, table))
    const indexes = (db: Database) =>
        db
            .query(
                "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .all()
    expect(indexes(upgraded)).toEqual(indexes(fresh))
    const triggers = (db: Database) =>
        db.query("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all()
    expect(triggers(upgraded)).toEqual(triggers(fresh))
    upgraded.close()
    fresh.close()
})
