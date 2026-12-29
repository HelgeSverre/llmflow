import { afterEach, expect, test } from 'bun:test'
import { config, readSetting, SETTINGS } from './config'

const touched = [
    'DASHBOARD_PORT',
    'MAX_SPANS',
    'MAX_TRACES',
    'MAX_LOGS',
    'MAX_METRICS',
    'PROXY_TIMEOUT_MS',
    'HELICONE_PORT',
    'DATA_DIR',
    'DB_PATH',
    'OTLP_EXPORT_ENABLED',
    'OTLP_EXPORT_ENDPOINT',
    'OTLP_EXPORT_LOGS_ENDPOINT',
    'OTLP_EXPORT_BATCH_SIZE',
    'OTLP_EXPORT_FLUSH_INTERVAL_MS',
    'VERBOSE',
    'AZURE_DEPLOYMENT_GPT_3_5_TURBO',
]
const saved = Object.fromEntries(touched.map((name) => [name, process.env[name]]))
afterEach(() => {
    for (const [name, value] of Object.entries(saved))
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
})

test('ports default, accept 0 and reject invalid values', () => {
    delete process.env.DASHBOARD_PORT
    expect(config.dashboardPort).toBe(1337)
    process.env.DASHBOARD_PORT = '0'
    expect(config.dashboardPort).toBe(0)
    for (const value of ['-1', '65536', '1.5', 'x']) {
        process.env.DASHBOARD_PORT = value
        expect(() => config.dashboardPort).toThrow('DASHBOARD_PORT must be a port')
    }
})

test('values are read on access, so later changes apply', () => {
    delete process.env.MAX_TRACES
    process.env.MAX_SPANS = '5'
    expect(config.maxSpans).toBe(5)
    process.env.MAX_SPANS = '0'
    expect(config.maxSpans).toBe(10000)
    process.env.MAX_SPANS = 'junk'
    expect(config.maxSpans).toBe(10000)
    // The former name still works when the new one is unset.
    delete process.env.MAX_SPANS
    process.env.MAX_TRACES = '7'
    expect(config.maxSpans).toBe(7)
})

test('DATA_DIR expands a leading ~ and DB_PATH defaults inside it', () => {
    process.env.DATA_DIR = '~/.llmflow-test'
    delete process.env.DB_PATH
    expect(config.dataDir).toBe(`${process.env.HOME}/.llmflow-test`)
    expect(config.dbPath).toBe(`${process.env.HOME}/.llmflow-test/data.db`)
})

test('OTLP_EXPORT_ENDPOINT is a traces alias and any endpoint enables export', () => {
    delete process.env.OTLP_EXPORT_ENABLED
    process.env.OTLP_EXPORT_ENDPOINT = 'http://collector/v1/traces'
    delete process.env.OTLP_EXPORT_LOGS_ENDPOINT
    expect(config.otlpExport.endpoints).toEqual({
        traces: 'http://collector/v1/traces',
        logs: undefined,
        metrics: undefined,
    })
    expect(config.otlpExport.enabled).toBe(true)
})

test('explicit OTLP_EXPORT_ENABLED=false disables export even when endpoints are set', () => {
    process.env.OTLP_EXPORT_ENABLED = 'false'
    process.env.OTLP_EXPORT_ENDPOINT = 'http://collector/v1/traces'
    expect(config.otlpExport.enabled).toBe(false)
})

test('positiveInt settings reject negative, zero and non-integer values', () => {
    for (const bad of ['-1', '0', '1.5', 'abc', 'Infinity']) {
        process.env.MAX_LOGS = bad
        process.env.MAX_METRICS = bad
        process.env.PROXY_TIMEOUT_MS = bad
        process.env.OTLP_EXPORT_BATCH_SIZE = bad
        process.env.OTLP_EXPORT_FLUSH_INTERVAL_MS = bad
        expect(config.maxLogs).toBe(100000)
        expect(config.maxMetrics).toBe(1000000)
        expect(config.proxyTimeoutMs).toBe(300000)
        expect(config.otlpExport.batchSize).toBe(100)
        expect(config.otlpExport.flushIntervalMs).toBe(5000)
    }
    process.env.MAX_LOGS = '250'
    process.env.PROXY_TIMEOUT_MS = '1500'
    expect(config.maxLogs).toBe(250)
    expect(config.proxyTimeoutMs).toBe(1500)
})

test('heliconePort returns a validated numeric port', () => {
    delete process.env.HELICONE_PORT
    expect(config.heliconePort).toBe(443)
    process.env.HELICONE_PORT = '8443'
    expect(config.heliconePort).toBe(8443)
    process.env.HELICONE_PORT = 'not-a-port'
    expect(() => config.heliconePort).toThrow('HELICONE_PORT must be a port')
})

test('empty strings count as unset', () => {
    process.env.DB_PATH = ''
    process.env.DATA_DIR = '/tmp/x'
    expect(config.dbPath).toBe('/tmp/x/data.db')
})

test('Azure deployments are looked up per model', () => {
    process.env.AZURE_DEPLOYMENT_GPT_3_5_TURBO = 'my-deployment'
    expect(config.azureDeployment('gpt-3.5-turbo')).toBe('my-deployment')
    expect(config.azureDeployment('gpt-4o')).toBeUndefined()
})

test('reading an undeclared variable is a programming error', () => {
    expect(() => readSetting('NOT_A_SETTING')).toThrow('NOT_A_SETTING is not declared in SETTINGS')
})

test('SETTINGS names are unique', () => {
    const names = SETTINGS.map((setting) => setting.name)
    expect(new Set(names).size).toBe(names.length)
})
